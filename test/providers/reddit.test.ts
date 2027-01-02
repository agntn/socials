import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  create,
  getAccount,
  getAccountPosts,
  getPost,
  getThread,
  HTTPError,
  InvalidReferenceError,
  NotFoundError,
  RateLimitError,
  ResponseError,
  searchPosts,
} from "../../src/index.ts";
import { serve } from "../helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** What Arctic Shift sends for a query it gave up on (seen 2026-11-18, with these headers). */
const GAVE_UP = {
  status: 422,
  headers: { "x-ratelimit-reset": "8" },
  body: '{"data":null,"error":"Timeout. Maybe slow down a bit"}',
} as const;

describe("redditrss", () => {
  it("maps a submission and the comments its feed lists", async () => {
    const seen = serve({ "/comments/1xs0coa.rss": "redditrss/thread.xml" });

    const thread = await getThread(
      "https://www.reddit.com/r/Bitcoin/comments/1xs0coa/long_term_holders/",
      {
        provider: "redditrss",
        limit: 5,
      },
    );

    expect(seen[0]?.url).toBe("https://www.reddit.com/comments/1xs0coa.rss?limit=6");
    expect(thread.root).toMatchObject({
      id: "t3_1xs0coa",
      author: { handle: "JuxtaposeLife", url: "https://www.reddit.com/user/JuxtaposeLife" },
      community: "Bitcoin",
      threadId: "t3_1xs0coa",
      link: "https://v.redd.it/wy4wgtsawm0i1",
    });
    expect(thread.title).toMatch(/^Long Term Holders Just Set a Multi-Year Record Low/u);
    expect(thread.root?.text).toMatch(/^Following up on yesterday’s post/u);
    expect(thread.root?.text).not.toMatch(/submitted by|\[link\]/u);
    expect(thread.posts.map((post) => post.id)).toEqual([
      "t1_19se1bzn600sg",
      "t1_19se2rm4gc8hw",
      "t1_19se1ahcagqv4",
    ]);
    expect(thread.posts[0]).toMatchObject({
      author: { handle: "Hopeful-Finance9812" },
      createdAt: "2026-11-09T19:14:29.000Z",
      threadId: "t3_1xs0coa",
    });
    expect(thread.posts[0]).not.toHaveProperty("title");
  });

  it("finds a comment through its submission", async () => {
    const seen = serve({ "/comments/1wuk8tr/_/pezxayh.rss": "redditrss/comment.xml" });

    const post = await getPost(
      "https://www.reddit.com/r/Bitcoin/comments/1wuk8tr/how_early/pezxayh/",
      {
        provider: "redditrss",
      },
    );

    expect(seen).toHaveLength(1);
    expect(post).toMatchObject({
      id: "t1_pezxayh",
      threadId: "t3_1wuk8tr",
      author: { handle: "IRON_FiNN" },
    });
  });

  it("can't find a comment without its submission", async () => {
    serve({});

    await expect(
      getPost("t1_pezxayh", { platform: "reddit", provider: "redditrss" }),
    ).rejects.toThrow(InvalidReferenceError);
  });

  it("pages an account's feed with the last fullname", async () => {
    const seen = serve({ "/user/JuxtaposeLife.rss": "redditrss/user.xml" });

    const page = await getAccountPosts("u/JuxtaposeLife", {
      platform: "reddit",
      provider: "redditrss",
      limit: 3,
    });

    expect(seen[0]?.url).toBe("https://www.reddit.com/user/JuxtaposeLife.rss?limit=3");
    expect(page.posts).toHaveLength(3);
    expect(page.nextCursor).toBe(page.posts[2]?.id);
  });

  it("reports an unavailable feed rather than a missing account or no matches", async () => {
    serve({ "reddit.com": { status: 404 } });
    const options = { platform: "reddit", provider: "redditrss" } as const;

    for (const request of [
      () => searchPosts("bitcoin", options),
      () => searchPosts("bitcoin", { ...options, community: "Bitcoin" }),
      () => getAccountPosts("u/JuxtaposeLife", options),
    ]) {
      const failure = await request().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ResponseError);
      expect(failure).toMatchObject({
        provider: "redditrss",
        message: "redditrss couldn't read the Reddit feed (HTTP 404)",
      });
      expect(failure).not.toHaveProperty("cause.message", expect.stringContaining("has nothing"));
    }
  });

  it("keeps an empty feed, a gone feed and a missing post distinct", async () => {
    serve({
      "/search.rss": { status: 200, body: "<feed></feed>" },
      "/user/": { status: 410 },
      "/comments/": { status: 404 },
    });
    const options = { platform: "reddit", provider: "redditrss" } as const;

    expect((await searchPosts("bitcoin", options)).posts).toEqual([]);
    await expect(getAccountPosts("u/JuxtaposeLife", options)).rejects.toThrow(NotFoundError);
    await expect(getPost("t3_1xs0coa", options)).rejects.toThrow(NotFoundError);
  });

  it("keeps a search inside one subreddit", async () => {
    const seen = serve({ "/r/Bitcoin/search.rss": "redditrss/search.xml" });

    const page = await searchPosts("puzzle", {
      platform: "reddit",
      community: "Bitcoin",
      limit: 3,
      provider: "redditrss",
    });

    expect(seen[0]?.url).toBe(
      "https://www.reddit.com/r/Bitcoin/search.rss?q=puzzle&restrict_sr=1&limit=3",
    );
    expect(page.posts.map((post) => post.id.slice(0, 3))).toEqual(["t3_", "t3_", "t3_"]);
  });

  it("refuses a subreddit name that would change the request path", async () => {
    serve({});

    await expect(
      searchPosts("x", { platform: "reddit", community: "a/../../api", provider: "redditrss" }),
    ).rejects.toThrow(/isn't a subreddit name/u);
  });

  /** Reddit's own header for the wait; `retry-after` isn't sent (seen 2026-11-09). */
  it("reports how long Reddit wants the caller to wait", async () => {
    serve({ "reddit.com": { status: 429, headers: { "x-ratelimit-reset": "21" } } });

    const failure = await getThread("1xs0coa", { platform: "reddit", provider: "redditrss" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(RateLimitError);
    expect(failure).toMatchObject({ retryAfter: 21, provider: "redditrss" });
  });
});

describe("arcticshift", () => {
  it("maps a submission with its score", async () => {
    const seen = serve({ "/api/posts/ids": "arcticshift/post.json" });

    const post = await getPost("t3_1xs0coa", { platform: "reddit", provider: "arcticshift" });

    expect(seen[0]?.url).toBe("https://arctic-shift.photon-reddit.com/api/posts/ids?ids=1xs0coa");
    expect(post).toMatchObject({
      id: "t3_1xs0coa",
      url: "https://www.reddit.com/r/Bitcoin/comments/1xs0coa/long_term_holders_just_set_a_multiyear_record_low/",
      author: { handle: "JuxtaposeLife", id: "t2_8j2qt22" },
      createdAt: "2026-11-09T18:59:10.000Z",
      community: "Bitcoin",
      link: "https://v.redd.it/wy4wgtsawm0i1",
      likes: 1,
      replies: 0,
    });
    expect(post).not.toHaveProperty("editedAt");
  });

  it("maps a comment with the comment it answers", async () => {
    serve({ "/api/comments/ids": "arcticshift/comment.json" });

    expect(
      await getPost("t1_pezxayh", { platform: "reddit", provider: "arcticshift" }),
    ).toMatchObject({
      id: "t1_pezxayh",
      threadId: "t3_1wuk8tr",
      replyToId: "t1_pd3vfvf",
      author: { handle: "IRON_FiNN" },
    });
  });

  it("ends the thread when the lookahead comes up short", async () => {
    const seen = serve({
      "/api/posts/ids": "arcticshift/post.json",
      "/api/comments/search": "arcticshift/comments.json",
    });

    const thread = await getThread("1wuk8tr", {
      platform: "reddit",
      provider: "arcticshift",
      limit: 2,
    });

    expect(seen.map((request) => request.url)).toContain(
      "https://arctic-shift.photon-reddit.com/api/comments/search?link_id=1wuk8tr&limit=3&sort=asc",
    );
    expect(thread.posts.map((post) => post.id)).toEqual(["t1_pd3vfvf", "t1_pd3vjfv"]);
    expect(thread.posts[0]).not.toHaveProperty("replyToId");
    expect(thread.nextCursor).toBeUndefined();
  });

  it("walks a thread back from the newest comment", async () => {
    const seen = serve({
      "/api/posts/ids": "arcticshift/post.json",
      "/api/comments/search": "arcticshift/comments.json",
    });

    await getThread("1wuk8tr", {
      platform: "reddit",
      provider: "arcticshift",
      limit: 2,
      newestFirst: true,
      cursor: "1790811558",
    });

    expect(seen.map((request) => request.url)).toContain(
      "https://arctic-shift.photon-reddit.com/api/comments/search?link_id=1wuk8tr&limit=3&sort=desc&before=1790811558",
    );
  });

  it("picks the exact name out of a prefix search", async () => {
    serve({ "/api/users/search": "arcticshift/user.json" });

    expect(await getAccount("juxtaposelife", { platform: "reddit" })).toMatchObject({
      provider: "arcticshift",
      handle: "JuxtaposeLife",
      id: "8j2qt22",
      posts: 2294,
      reputation: 116466,
    });
    await expect(getAccount("Juxtapose", { platform: "reddit" })).rejects.toThrow(NotFoundError);
  });

  it("reads an empty answer as a missing post", async () => {
    serve({ "/api/posts/ids": { status: 200, body: '{"data":[]}' } });

    await expect(
      getPost("zzzzzzzz9", { platform: "reddit", provider: "arcticshift" }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("Arctic Shift feeds and search", () => {
  const author = "example_author";
  const options = { platform: "reddit", provider: "arcticshift" } as const;
  const posts = [
    { author, id: "a", created_utc: 40, title: "First" },
    { author, id: "b", created_utc: 20, title: "Second" },
  ];
  const comments = [
    { author, id: "b", created_utc: 30, link_id: "t3_a", body: "Two" },
    { author, id: "a", created_utc: 30, link_id: "t3_a", body: "One" },
    { author, id: "c", created_utc: 20, link_id: "t3_a", body: "Three" },
    { author, id: "d", created_utc: 10, link_id: "t3_b", body: "Four" },
  ];

  function archive() {
    const seen: string[] = [];
    vi.stubGlobal("fetch", (input: string) => {
      const { pathname, searchParams } = new URL(input);
      seen.push(pathname);
      expect(searchParams.get("author")).toBe(author);
      expect(searchParams.get("sort")).toBe("desc");
      const before = Number(searchParams.get("before") ?? Infinity);
      const after = Number(searchParams.get("after") ?? -Infinity);
      const rows = pathname === "/api/posts/search" ? posts : comments;
      const data = rows
        .filter((row) => row.created_utc > after && row.created_utc < before)
        .slice(0, Number(searchParams.get("limit")));
      return Promise.resolve(Response.json({ data }));
    });
    return seen;
  }

  it("keeps posts as the archive default and requests only the selected tables", async () => {
    const seen = archive();
    for (const kind of [undefined, "posts"] as const) {
      const page = await getAccountPosts(author, { ...options, kind });
      expect(page.posts.map((row) => row.id)).toEqual(["t3_a", "t3_b"]);
    }
    const page = await getAccountPosts(author, { platform: "reddit", kind: "comments", raw: true });
    expect(page.posts.map((row) => row.id)).toEqual(["t1_a", "t1_b", "t1_c", "t1_d"]);
    expect(page.posts[0]).toMatchObject({ threadId: "t3_a", text: "One", raw: comments[1] });
    expect(seen).toEqual(["/api/posts/search", "/api/posts/search", "/api/comments/search"]);
  });

  const window = {
    platform: "reddit",
    since: "1970-01-01T00:00:20Z",
    until: "1970-01-01T00:00:40Z",
    kind: "both",
  } as const;

  it("keeps the lower second and stops before the upper one on both pages", async () => {
    archive();
    const search = { ...window, author, community: "example", limit: 2 };
    const first = await searchPosts("test", search);
    expect(first.posts.map((row) => row.id)).toEqual(["t1_a", "t1_b"]);
    const next = await searchPosts("test", { ...search, cursor: first.nextCursor });
    expect(next.posts.map((row) => row.id)).toEqual(["t1_c", "t3_b"]);
    expect(next.nextCursor).toBeUndefined();
    const feed = await getAccountPosts(author, window);
    expect(feed.posts.map((row) => row.id)).toEqual(["t1_a", "t1_b", "t1_c", "t3_b"]);
  });

  it("rounds fractional bounds up to the next whole second", async () => {
    archive();
    const bounds = {
      ...window,
      author,
      since: "1970-01-01T00:00:20.001Z",
      until: "1970-01-01T00:00:30.001Z",
    };
    const page = await searchPosts("test", bounds);
    expect(page.posts.map((row) => row.id)).toEqual(["t1_a", "t1_b"]);
    expect(await searchPosts("test", { ...bounds, until: "1970-01-01T00:00:30Z" })).toEqual({
      posts: [],
    });
  });

  it("rejects a cursor after any change of scope, even back to an unfiltered feed", async () => {
    const seen = archive();
    const search = {
      ...window,
      author,
      community: "example",
      limit: 1,
      kind: "posts" as const,
      until: "1970-01-01T00:00:41Z",
    };
    const { nextCursor: cursor } = await searchPosts("test", search);
    const feed = await getAccountPosts(author, { ...window, limit: 1 });
    seen.length = 0;
    for (const change of [
      { author: "other" },
      { community: undefined },
      { kind: "both" },
      { since: undefined },
      { until: undefined },
      { field: "title" },
    ] as const) {
      await expect(searchPosts("test", { ...search, ...change, cursor })).rejects.toThrow(
        InvalidReferenceError,
      );
    }
    await expect(searchPosts("other", { ...search, cursor })).rejects.toThrow(
      InvalidReferenceError,
    );
    await expect(getAccountPosts(author, { ...options, cursor: feed.nextCursor })).rejects.toThrow(
      InvalidReferenceError,
    );
    await expect(getAccountPosts(author, { ...window, cursor: "40" })).rejects.toThrow(
      InvalidReferenceError,
    );
    expect(seen).toEqual([]);
  });

  it.each(["title", "selftext"] as const)("limits submission search to %s", async (field) => {
    const seen = serve({ "/api/posts/search": { status: 200, body: '{"data":[]}' } });
    await searchPosts("test", { platform: "reddit", community: "example", field });
    const params = new URL(seen[0]!.url).searchParams;
    expect(params.get(field)).toBe("test");
    expect(params.has("query")).toBe(false);
  });

  it.each([
    { author: undefined },
    { author: " " },
    { community: "r/example" },
    { oldestFirst: true },
    { kind: "comments", field: "title" },
    { since: "2020-02-30T00:00:00Z" },
    { until: window.since },
    { provider: "redditrss" },
  ] as const)("refuses incompatible Reddit filters before a request: %o", async (change) => {
    const seen = serve({});
    await expect(searchPosts("test", { ...window, author, ...change })).rejects.toThrow(
      InvalidReferenceError,
    );
    expect(seen).toEqual([]);
  });

  it("names the blank username even when the subreddit is valid", async () => {
    const seen = serve({});
    await expect(
      searchPosts("test", { platform: "reddit", author: " ", community: "example" }),
    ).rejects.toThrow("Give a Reddit username for author");
    expect(seen).toEqual([]);
  });

  it("keeps the subreddit when the live feed fails", async () => {
    const seen = serve({
      "/r/example/search.rss": { status: 503 },
      "/api/posts/search": { status: 200, body: JSON.stringify({ data: posts }) },
    });
    const page = await searchPosts("test", { platform: "reddit", community: "example" });
    expect(page.posts[0]?.provider).toBe("arcticshift");
    expect(Object.fromEntries(new URL(seen[1]!.url).searchParams)).toMatchObject({
      query: "test",
      subreddit: "example",
    });
  });

  it.each(["{}", '{"data":{}}'])(
    "rejects a broken comment page instead of losing the stream: %s",
    async (body) => {
      serve({
        "/api/posts/search": { status: 200, body: JSON.stringify({ data: posts }) },
        "/api/comments/search": { status: 200, body },
      });
      await expect(
        searchPosts("test", { ...window, author, provider: "arcticshift" }),
      ).rejects.toThrow(ResponseError);
    },
  );

  it("doesn't retry a dated query on the live feed", async () => {
    const seen = serve({
      "/api/comments/search": { status: 429 },
      "/reddit/search/comment/": {
        status: 200,
        body: JSON.stringify({ data: comments.slice(0, 2) }),
      },
    });
    const page = await searchPosts("test", { ...window, author, kind: "comments" });
    expect(page.posts.map((row) => row.provider)).toEqual(["pullpush", "pullpush"]);
    expect(seen.map(({ url }) => new URL(url).pathname)).toEqual([
      "/api/comments/search",
      "/reddit/search/comment/",
    ]);
    expect(Object.fromEntries(new URL(seen[1]!.url).searchParams)).toMatchObject({
      author,
      q: "test",
      after: "20",
      before: "39",
      sort: "desc",
    });
  });

  it.each([1, 2, 3])("walks both streams through ties with a limit of %i", async (limit) => {
    archive();
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let turn = 0; turn < 6; turn++) {
      const page = await getAccountPosts(author, { ...options, kind: "both", limit, cursor });
      ids.push(...page.posts.map((row) => row.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(ids).toEqual(["t3_a", "t1_a", "t1_b", "t1_c", "t3_b", "t1_d"]);
    expect(cursor).toBeUndefined();
  });

  it("rejects a changed kind, account or incompatible provider before fetching", async () => {
    const seen = archive();
    const { nextCursor: cursor } = await getAccountPosts(author, {
      ...options,
      kind: "both",
      limit: 1,
    });
    seen.length = 0;
    await expect(getAccountPosts(author, { ...options, cursor })).rejects.toThrow(
      "same Reddit account",
    );
    await expect(getAccountPosts("another", { ...options, cursor, kind: "both" })).rejects.toThrow(
      "same Reddit account",
    );
    const rss = await create("redditrss");
    for (const kind of ["posts", "comments", "both"] as const) {
      await expect(
        getAccountPosts(author, { ...options, kind, provider: "redditrss" }),
      ).rejects.toBeInstanceOf(InvalidReferenceError);
      await expect(
        rss.getAccountPosts?.({ platform: "reddit", handle: author }, { kind }),
      ).rejects.toBeInstanceOf(InvalidReferenceError);
    }
    expect(seen).toEqual([]);
  });

  it("accepts a legacy submission cursor but not a suffix on a new cursor", async () => {
    archive();
    const page = await getAccountPosts(author, { ...options, cursor: "40" });
    expect(page.posts.map((row) => row.id)).toEqual(["t3_b"]);
    const first = await getAccountPosts(author, { ...options, limit: 1 });
    await expect(
      getAccountPosts(author, { ...options, cursor: `${first.nextCursor}:extra` }),
    ).rejects.toThrow("same Reddit account");
  });

  it("fails rather than skipping a second that fills the archive's largest page", async () => {
    const data = Array.from({ length: 100 }, (_, index) => ({ ...comments[0], id: String(index) }));
    serve({ "/api/comments/search": { status: 200, body: JSON.stringify({ data }) } });
    await expect(
      getAccountPosts(author, { ...options, kind: "comments", limit: 100 }),
    ).rejects.toThrow("one second");
  });
});

describe("arcticshift on a bad day", () => {
  it("asks again when the archive gave up, and returns what the second try brings", async () => {
    vi.useFakeTimers();
    const seen = serve({
      "/api/posts/ids": "arcticshift/post.json",
      "/api/comments/search": [GAVE_UP, "arcticshift/comments.json"],
    });

    const pending = getThread("t3_1xs0coa", { platform: "reddit", provider: "arcticshift" });
    await vi.advanceTimersByTimeAsync(1000);
    const thread = await pending;

    expect(thread.posts.length).toBeGreaterThan(0);
    expect(seen.filter(({ url }) => url.includes("/api/comments/search"))).toHaveLength(2);
  });

  it("calls two timeouts in a row a rate limit, in the archive's own words", async () => {
    vi.useFakeTimers();
    const seen = serve({ "/api/posts/search": GAVE_UP });

    const pending = getAccountPosts("JuxtaposeLife", {
      platform: "reddit",
      provider: "arcticshift",
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1000);
    const failure = await pending;

    expect(failure).toBeInstanceOf(RateLimitError);
    expect(failure).toMatchObject({
      message: "arcticshift is rate limiting, retry in 8s: Timeout. Maybe slow down a bit",
      provider: "arcticshift",
      retryAfter: 8,
    });
    expect((failure as Error).cause).toBeInstanceOf(HTTPError);
    expect(seen).toHaveLength(2);
  });

  it("leaves a real validation error alone, with the archive's complaint in the message", async () => {
    const seen = serve({
      "/api/posts/search": {
        status: 422,
        body: `{"data":null,"error":"'limit' must be a number"}`,
      },
    });

    const failure = await getAccountPosts("JuxtaposeLife", {
      platform: "reddit",
      provider: "arcticshift",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HTTPError);
    expect(failure).toMatchObject({ statusCode: 422, reason: "'limit' must be a number" });
    expect((failure as Error).message).toMatch(
      /^arcticshift answered HTTP 422 for .+: 'limit' must be a number$/u,
    );
    expect(seen).toHaveLength(1);
  });

  it.each(["call", "instance"] as const)(
    "stops waiting when the %s signal aborts",
    async (holder) => {
      const seen = serve({ "/api/posts/ids": GAVE_UP });
      const controller = new AbortController();
      const { signal } = controller;
      const archive = await create("arcticshift", holder === "instance" ? { signal } : {});

      const pending = archive.getPost?.(
        { platform: "reddit", id: "t3_1xs0coa" },
        holder === "call" ? { signal } : {},
      );
      setTimeout(() => {
        controller.abort();
      }, 20);

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(seen).toHaveLength(1);
    },
  );
});

describe.each(["pullpush", "arcticshift"])("%s thread paging", (provider) => {
  it.each([true, false])("continues inside one second with newestFirst %s", async (newestFirst) => {
    const data = ["dw24vgn", "dw24vgh"].map((id) => ({
      id,
      link_id: "t3_863xcj",
      created_utc: 1521653169,
    }));
    const answer = { status: 200, body: JSON.stringify({ data }) };
    const seen = serve({
      "/reddit/search/submission/": "pullpush/root.json",
      "/reddit/search/comment/": answer,
      "/api/posts/ids": "pullpush/root.json",
      "/api/comments/search": answer,
    });
    const options = { platform: "reddit", provider, newestFirst, limit: 1 } as const;
    const first = await getThread("t3_863xcj", options);
    expect(first.nextCursor).toBe("1521653169.t1_dw24vgn");
    const next = await getThread("t3_863xcj", { ...options, cursor: first.nextCursor });
    expect([...first.posts, ...next.posts].map(({ id }) => id)).toEqual([
      "t1_dw24vgh",
      "t1_dw24vgn",
    ]);
    expect(next.nextCursor).toBeUndefined();
    const bound = newestFirst ? "before" : "after";
    const offset = newestFirst ? 1 : -1;
    const stamp = provider === "pullpush" ? 1521653169 : 1521653169 + offset;
    expect(new URL(seen.at(-1)!.url).searchParams.get(bound)).toBe(String(stamp));
  });
});

describe("pullpush", () => {
  const options = { platform: "reddit", provider: "pullpush" } as const;

  it("finds the thread after both earlier sources fail and keeps the reply parents", async () => {
    const seen = serve({
      "www.reddit.com": { status: 404 },
      "arctic-shift.photon-reddit.com": { status: 500 },
      "/reddit/search/submission/?ids=863xcj": "pullpush/root.json",
      "/reddit/search/comment/": "pullpush/comments.json",
    });
    const thread = await getThread("https://www.reddit.com/r/announcements/comments/863xcj/", {
      limit: 2,
    });
    expect(thread.root).toMatchObject({
      provider: "pullpush",
      id: "t3_863xcj",
      likes: 0,
      replies: 13571,
    });
    expect(thread.posts[0]).toMatchObject({
      id: "t1_dw24t1n",
      threadId: "t3_863xcj",
      replyToId: "t3_863xcj",
    });
    expect(thread.nextCursor).toBe("1521653114");
    expect(Object.fromEntries(new URL(seen.at(-1)!.url).searchParams)).toEqual({
      link_id: "863xcj",
      size: "3",
      sort: "asc",
    });
  });

  it.each([
    [false, "after", "1521653127"],
    [true, "before", "1521653125"],
  ] as const)(
    "skips the last second when newestFirst is %s",
    async (newestFirst, bound, expected) => {
      const seen = serve({
        "/reddit/search/submission/": "pullpush/root.json",
        "/reddit/search/comment/": { status: 200, body: '{"data":[]}' },
      });
      await getThread("t3_863xcj", { ...options, newestFirst, cursor: "1521653126" });
      expect(new URL(seen[1]!.url).searchParams.get(bound)).toBe(expected);
    },
  );

  it("looks up a nested reply by its own id", async () => {
    serve({
      "/reddit/search/comment/?ids=e5vhf6m": {
        status: 200,
        body: JSON.stringify({
          data: [{ id: "e5vhf6m", link_id: "t3_863xcj", parent_id: "t1_e3iq8bg", body: "reply" }],
        }),
      },
    });
    expect(await getPost("t1_e5vhf6m", options)).toMatchObject({
      id: "t1_e5vhf6m",
      replyToId: "t1_e3iq8bg",
      threadId: "t3_863xcj",
      text: "reply",
    });
  });

  it("continues an author's submissions on the same archive", async () => {
    const seen = serve({
      "/reddit/search/submission/": ["pullpush/posts.json", { status: 200, body: '{"data":[]}' }],
    });
    const first = await getAccountPosts("Reddit-Policy", { ...options, limit: 1 });
    expect(first.posts[0]?.id).toBe("t3_a356xu");
    expect(first.nextCursor).toMatch(/^pp:/u);
    const next = await getAccountPosts("Reddit-Policy", { ...options, cursor: first.nextCursor });
    expect(next.posts).toEqual([]);
    expect(Object.fromEntries(new URL(seen[1]!.url).searchParams)).toMatchObject({
      author: "Reddit-Policy",
      before: "1525733233",
    });
  });

  it("doesn't mistake a gap in the archive for a quiet account", async () => {
    serve({ "/reddit/search/submission/": { status: 200, body: '{"data":[]}' } });
    await expect(
      getAccountPosts("example", { ...options, since: "2026-12-01T00:00:00Z" }),
    ).rejects.toThrow("may not cover");
  });

  it.each(['{"data":[],"error":"timeout"}', "{}"])("rejects failed searches: %s", async (body) => {
    serve({ "/reddit/search/submission/": { status: 200, body } });
    await expect(searchPosts("test", { ...options, community: "example" })).rejects.toThrow(
      ResponseError,
    );
  });
});

describe("reddit fallback", () => {
  it("names all three waits when Reddit and both archives are throttled", async () => {
    vi.useFakeTimers();
    serve({
      "www.reddit.com": { status: 429, headers: { "x-ratelimit-reset": "13" } },
      "/api/posts/search": GAVE_UP,
      "api.pullpush.io": { status: 429, headers: { "retry-after": "5" } },
    });

    const pending = getAccountPosts("https://www.reddit.com/user/JuxtaposeLife").catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1000);
    const failure = await pending;

    expect((failure as Error).message).toBe(
      "Every provider failed. redditrss: redditrss is rate limiting, retry in 13s; arcticshift: arcticshift is rate limiting, retry in 8s: Timeout. Maybe slow down a bit; pullpush: pullpush is rate limiting, retry in 5s",
    );
  });

  it("serves an account's posts from the archive while the feed is throttled", async () => {
    serve({
      "www.reddit.com": { status: 429, headers: { "x-ratelimit-reset": "13" } },
      "/api/posts/search": "arcticshift/posts.json",
    });

    const page = await getAccountPosts("https://www.reddit.com/user/JuxtaposeLife", { limit: 2 });

    expect(page.posts.map((post) => post.provider)).toEqual(["arcticshift", "arcticshift"]);
    expect(page.nextCursor).toBeUndefined();
  });
});
