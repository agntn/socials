import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { request, requestJSON } from "../src/core/client.ts";
import { sanitizeUrl } from "../src/core/errors.ts";
import { builtins } from "../src/providers/index.ts";
import {
  AuthError,
  candidates,
  capabilities,
  create,
  getAccountPosts,
  getPost,
  getThread,
  HTTPError,
  InvalidReferenceError,
  listProviders,
  NotFoundError,
  OPERATIONS,
  platforms,
  Provider,
  providers,
  ProvidersFailedError,
  RateLimitError,
  register,
  ResponseError,
  run,
  searchPosts,
  UnknownProviderError,
  UnsupportedOperationError,
  type Post,
} from "../src/index.ts";
import { serve } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the registry", () => {
  it("lists the built-ins in registration order", () => {
    expect(providers()).toEqual([
      "fxtwitter",
      "vxtwitter",
      "syndication",
      "redditrss",
      "arcticshift",
      "pullpush",
      "bitcointalk",
      "ninjastic",
      "stackernews",
      "hackernews",
      "hnalgolia",
      "telegram",
      "ica",
      "discourse",
      "stackexchange",
      "nostr",
    ]);
  });

  it.each(builtins.map((entry) => [entry.key, entry] as const))(
    "%s implements exactly the operations it declares",
    async (key, entry) => {
      const provider = await create(key);

      expect(provider.name).toBe(key);
      for (const capability of capabilities) {
        const declared = entry.capabilities.includes(capability);
        expect(provider.capabilities[capability], capability).toBe(declared);
        expect(typeof provider[OPERATIONS[capability]] === "function", capability).toBe(declared);
      }
    },
  );

  it("covers every platform with posts and timelines, and discussions outside Telegram", () => {
    for (const platform of platforms) {
      for (const capability of ["post", "thread", "account", "accountPosts"] as const) {
        const supported =
          platform !== "telegram" || capability === "post" || capability === "accountPosts";
        expect(
          candidates({ platform, capability }).length > 0,
          `${capability} on ${platform}`,
        ).toBe(supported);
      }
    }
  });

  it("names the known providers when asked for an unknown one", async () => {
    await expect(create("nitter")).rejects.toThrow(UnknownProviderError);
    await expect(create("nitter")).rejects.toThrow(/Known: fxtwitter, vxtwitter/u);
  });

  it("points a provider at another endpoint", async () => {
    const seen = serve({ "fx.example": "fxtwitter/status.json" });

    await getPost("1585341984679469056", {
      platform: "x",
      provider: "fxtwitter",
      config: { baseURL: "https://fx.example/" },
    });

    expect(seen[0]?.url).toBe("https://fx.example/2/status/1585341984679469056");
  });
});

describe("Reddit archive routing", () => {
  const platform = "reddit";
  const author = "example";
  const since = "1970-01-01T00:00:20Z";
  const rows = [
    { author, id: "a", created_utc: 40, title: "Test A" },
    { author, id: "b", created_utc: 30, title: "Test B" },
  ];
  const pages = [rows, rows.slice(1)].map((data) => ({
    status: 200,
    body: JSON.stringify({ data }),
  }));

  it.each(["account", "search"])(
    "resumes a dated %s on the archive that answered",
    async (read) => {
      const seen = serve({
        "/api/posts/search": { status: 500 },
        "/reddit/search/submission": pages,
      });
      const page = (cursor?: string) => {
        const options = { platform, since, limit: 1, cursor } as const;
        return read === "account"
          ? getAccountPosts(author, options)
          : searchPosts("Test", { ...options, author });
      };
      const first = await page();
      expect(first.posts[0]).toMatchObject({ provider: "pullpush", id: "t3_a" });
      expect(first.nextCursor).toMatch(/^pp:/u);
      const next = await page(first.nextCursor);
      expect(next.posts.map(({ id }) => id)).toEqual(["t3_b"]);
      expect(Object.fromEntries(new URL(seen[2]!.url).searchParams)).toMatchObject({
        before: "30",
        after: "20",
      });
      expect(seen.map(({ url }) => new URL(url).hostname)).toEqual([
        "arctic-shift.photon-reddit.com",
        "api.pullpush.io",
        "api.pullpush.io",
      ]);
    },
  );

  it("never sends a PullPush cursor to the live feed after filters are removed", async () => {
    const seen = serve({ "/reddit/search/submission": pages });
    const first = await getAccountPosts(author, {
      platform,
      provider: "pullpush",
      since,
      limit: 1,
    });
    const cursor = first.nextCursor;
    expect(cursor).toMatch(/^pp:/u);
    await expect(getAccountPosts(author, { platform, cursor })).rejects.toThrow(
      InvalidReferenceError,
    );
    await expect(
      getAccountPosts(author, { platform, cursor, provider: "redditrss" }),
    ).rejects.toThrow(InvalidReferenceError);
    expect(seen).toHaveLength(1);
  });

  it("doesn't broaden a field search or retry a pinned archive", async () => {
    const seen = serve({ "/api/posts/search": { status: 503 } });
    const options = { platform, author } as const;
    await expect(searchPosts("test", { ...options, field: "title" })).rejects.toThrow(HTTPError);
    await expect(searchPosts("test", { ...options, provider: "arcticshift" })).rejects.toThrow(
      HTTPError,
    );
    await expect(
      searchPosts("test", { ...options, provider: "pullpush", field: "title" }),
    ).rejects.toThrow(InvalidReferenceError);
    expect(seen.map(({ url }) => new URL(url).pathname)).toEqual([
      "/api/posts/search",
      "/api/posts/search",
    ]);
  });

  it("doesn't retry an empty Arctic Shift page", async () => {
    const seen = serve({ "/api/posts/search": { status: 200, body: '{"data":[]}' } });
    expect((await getAccountPosts(author, { platform, since })).posts).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("keeps a timestamp continuation off the unpaged Reddit thread feed", async () => {
    const seen = serve({
      "/api/posts/ids": { status: 200, body: '{"data":[{"id":"a"}]}' },
      "/api/comments/search": { status: 200, body: '{"data":[]}' },
    });
    const thread = await getThread("t3_a", { platform, cursor: "123" });
    expect(thread.provider).toBe("arcticshift");
    expect(seen).toHaveLength(2);
    expect(seen.some(({ url }) => url.includes("after=123"))).toBe(true);
  });
});

describe("routing", () => {
  it("refuses a pinned provider that doesn't serve the call", () => {
    expect(() =>
      candidates({ platform: "x", capability: "search", provider: "vxtwitter" }),
    ).toThrow(UnsupportedOperationError);
    expect(() =>
      candidates({ platform: "reddit", capability: "post", provider: "fxtwitter" }),
    ).toThrow("fxtwitter doesn't serve post on reddit");
    expect(() => candidates({ platform: "x", capability: "post", provider: "nope" })).toThrow(
      UnknownProviderError,
    );
  });

  it("leaves a keyed provider out until its key is set, unless it is named", () => {
    class Keyed extends Provider {}
    register(
      {
        key: "keyed",
        platforms: ["x"],
        capabilities: ["search"],
        defaultURL: "https://k.example",
        envKey: "SOCIALS_TEST_KEY",
      },
      Keyed,
    );

    expect(candidates({ platform: "x", capability: "search" })).toEqual(["fxtwitter"]);
    expect(candidates({ platform: "x", capability: "search", provider: "keyed" })).toEqual([
      "keyed",
    ]);
    vi.stubEnv("SOCIALS_TEST_KEY", "k");
    expect(candidates({ platform: "x", capability: "search" })).toEqual(["fxtwitter", "keyed"]);
    vi.unstubAllEnvs();
    expect(listProviders().at(-1)).toMatchObject({ key: "keyed", envKey: "SOCIALS_TEST_KEY" });
  });

  it("leaves a registered Reddit provider in the walk and respects its cursor", async () => {
    const cursor = "as:example";
    class Alternative extends Provider {
      override async searchPosts() {
        return { posts: [], nextCursor: cursor };
      }

      override async getAccountPosts() {
        return { posts: [], nextCursor: cursor };
      }
    }
    const provider = "alternative";
    register(
      {
        key: provider,
        platforms: ["reddit"],
        capabilities: ["accountPosts", "search"],
        defaultURL: "https://example.org",
      },
      Alternative,
    );
    serve({ "/search.rss": { status: 503 } });
    const page = await searchPosts("test", { platform: "reddit" });
    expect(page.nextCursor).toBe(cursor);
    const options = { platform: "reddit", provider, cursor } as const;
    expect(await searchPosts("test", options)).toEqual(page);
    expect(await getAccountPosts("example", options)).toEqual({ ...page, provider });
  });

  it("reports mixed failures together, each under its provider", async () => {
    serve({
      "api.fxtwitter.com": { status: 503 },
      "api.vxtwitter.com": { status: 429, headers: { "retry-after": "7" } },
      "tweet-result": { status: 200, body: "{}" },
    });

    const failure = await getPost("https://x.com/jack/status/20").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProvidersFailedError);
    expect(
      (failure as ProvidersFailedError).attempts.map(({ provider, error }) => [
        provider,
        (error as Error).name,
      ]),
    ).toEqual([
      ["fxtwitter", "HTTPError"],
      ["vxtwitter", "RateLimitError"],
      ["syndication", "NotFoundError"],
    ]);
    expect((failure as Error).message).toContain(
      "vxtwitter: vxtwitter is rate limiting, retry in 7s",
    );
  });

  it("doesn't count a source that can't use the reference among the failures", async () => {
    // The forum needs the topic; the archive finds the message and says it isn't there.
    serve({ "api.ninjastic.space": { status: 200, body: '{"result":"success","data":[]}' } });

    await expect(getPost("1", { platform: "bitcointalk" })).rejects.toThrow(NotFoundError);
  });

  it("stops walking when the caller aborts", async () => {
    const controller = new AbortController();
    const calls: string[] = [];

    const walk = run({ platform: "x", capability: "post" }, (provider): Promise<Post> => {
      calls.push(provider.name);
      controller.abort();
      return Promise.reject(controller.signal.reason as Error);
    });

    await expect(walk).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toEqual(["fxtwitter"]);
  });

  it("throws a single provider's own error, not a wrapper", async () => {
    serve({ "stacker.news": { status: 500 } });

    await expect(getPost("1", { platform: "stackernews" })).rejects.toThrow(HTTPError);
  });

  it("refuses an id that isn't a number at the forum itself, whoever built the reference", async () => {
    const seen = serve({});
    const forum = await create("bitcointalk");

    await expect(forum.getThread?.({ platform: "bitcointalk", id: '1"|(a+)+$' })).rejects.toThrow(
      InvalidReferenceError,
    );
    await expect(
      forum.getPost?.({ platform: "bitcointalk", id: "5", threadId: "1&action=logout" }),
    ).rejects.toThrow(InvalidReferenceError);
    expect(seen).toEqual([]);
  });

  it("refuses a reference before any request leaves", async () => {
    const seen = serve({});

    await expect(getPost("not a post")).rejects.toThrow(InvalidReferenceError);
    expect(seen).toEqual([]);
  });
});

describe("the client", () => {
  it.each([
    [401, AuthError],
    [403, AuthError],
    [404, NotFoundError],
    [410, NotFoundError],
    [429, RateLimitError],
    [500, HTTPError],
  ])("maps HTTP %i", async (status, kind) => {
    serve({ "a.example": { status } });

    await expect(request("https://a.example/x", { provider: "test" })).rejects.toThrow(kind);
  });

  it.each([404, 410])("keeps the status of a %i on the not found error", async (status) => {
    serve({ "a.example": { status } });

    await expect(request("https://a.example/x", { provider: "test" })).rejects.toMatchObject({
      statusCode: status,
    });
  });

  it.each([
    ['{"data":null,"error":"\'limit\' must be a number"}', "'limit' must be a number"],
    ['{"error":{"message":"No such tweet"}}', "No such tweet"],
    ['{"message":"Slow\\n\\u001b[31mdown"}', "Slow down"],
    ['{"error":"a\\u2028b\\u202ec\\u0085d"}', "a b c d"],
    ['{"detail":"see https://a.example/?token=abc"}', "see https://a.example/?token=REDACTED"],
  ])("quotes the reason from %s", async (body, reason) => {
    serve({ "a.example": { status: 400, body } });

    const failure = await request("https://a.example/x", { provider: "test" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({
      message: `test answered HTTP 400 for https://a.example/x: ${reason}`,
      reason,
    });
  });

  it.each([["<html><body>502 Bad Gateway</body></html>"], [""], ['{"error":{"code":7}}'], ["[]"]])(
    "quotes nothing from a body without a reason: %s",
    async (body) => {
      serve({ "a.example": { status: 502, body } });

      await expect(request("https://a.example/x", { provider: "test" })).rejects.toThrow(
        /^test answered HTTP 502 for https:\/\/a\.example\/x$/u,
      );
    },
  );

  it("cuts a reason that goes on and on", async () => {
    serve({ "a.example": { status: 400, body: JSON.stringify({ error: "é".repeat(900) }) } });

    const failure = await request("https://a.example/x").catch((error: unknown) => error);

    expect(failure).toMatchObject({ reason: "é".repeat(200) });
  });

  it("keeps a key in the query out of the error", async () => {
    serve({ "a.example": { status: 500 } });

    const failure = await request("https://a.example/x?api_key=SECRET&q=1").catch(
      (error: unknown) => error,
    );

    expect((failure as Error).message).toBe(
      "request answered HTTP 500 for https://a.example/x?api_key=REDACTED&q=1",
    );
    expect(sanitizeUrl("https://a.example/?token=abc;key=def#frag")).toBe(
      "https://a.example/?token=REDACTED;key=REDACTED#frag",
    );
  });

  it("turns a network failure into a response error with its cause", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));

    const failure = await request("https://a.example/x", { provider: "test" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ResponseError);
    expect(failure).toMatchObject({
      message: "test failed for https://a.example/x",
      provider: "test",
    });
  });

  it("says a body isn't JSON instead of throwing a syntax error", async () => {
    serve({ "a.example": { status: 200, body: "<html>" } });

    await expect(requestJSON("https://a.example/x", { provider: "test" })).rejects.toThrow(
      "test answered https://a.example/x with something that isn't JSON",
    );
  });

  it("hands back integers past 2^53 as their digits and leaves other numbers alone", async () => {
    serve({
      "a.example": {
        status: 200,
        body: '{"safe":12,"big":9007199254740993,"low":-9007199254740993,"half":1.5,"huge":1e300}',
      },
    });

    expect(await requestJSON("https://a.example/x")).toStrictEqual({
      safe: 12,
      big: "9007199254740993",
      low: "-9007199254740993",
      half: 1.5,
      huge: 1e300,
    });
  });

  it("refuses a body past the size limit by its declared length", async () => {
    serve({
      "a.example": {
        status: 200,
        headers: { "content-length": String(64 * 1024 * 1024) },
        body: "x",
      },
    });

    await expect(request("https://a.example/x")).rejects.toThrow(/over the size limit/u);
  });

  it("stops reading a body that streams past the size limit without declaring a length", async () => {
    const megabyte = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(megabyte);
      },
    });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(endless)));

    await expect(request("https://a.example/x")).rejects.toThrow(/over the size limit/u);
    expect(sent).toBeLessThan(32);
  });

  it.each([
    { status: 301, location: "https://a.example/x" },
    { status: 302, location: "http://127.0.0.1:8080/admin" },
  ])(
    "reports HTTP $status without following or printing Location",
    async ({ status, location }) => {
      const url = "https://a.example/x";
      const fetch = vi
        .fn()
        .mockResolvedValue(new Response(null, { status, headers: { location } }));
      vi.stubGlobal("fetch", fetch);

      await expect(request(url, { provider: "test" })).rejects.toMatchObject({
        message: `test answered HTTP ${status} for ${url}`,
        provider: "test",
      });
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        url,
        expect.objectContaining({ redirect: "manual" }),
      );
    },
  );

  it("identifies itself and sends JSON as a POST", async () => {
    const seen = serve({ "a.example": { status: 200, body: "{}" } });

    await requestJSON("https://a.example/x", { json: { a: 1 } });

    expect(seen[0]).toMatchObject({ method: "POST", body: { a: 1 } });
    expect(seen[0]?.headers["user-agent"]).toMatch(/^agntn-socials\/\d+\.\d+\.\d+/u);
    expect(seen[0]?.headers["content-type"]).toBe("application/json");
  });
});
