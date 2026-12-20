import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getAccount,
  getAccountPosts,
  getPost,
  getThread,
  NotFoundError,
  searchPosts,
} from "../../src/index.ts";
import { fixture, serve } from "../helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("bitcointalk", () => {
  it("maps the first page of a topic, with the opening post as root", async () => {
    const seen = serve({ "topic=5218972.0": "bitcointalk/topic.html" });

    const thread = await getThread("https://bitcointalk.org/index.php?topic=5218972.0", {
      provider: "bitcointalk",
    });

    expect(seen[0]?.url).toBe("https://bitcointalk.org/index.php?topic=5218972.0");
    expect(thread).toMatchObject({
      id: "5218972",
      title: "== Bitcoin challenge transaction: ~1000 BTC total bounty to solvers! ==UPDATED==",
      nextCursor: "20",
    });
    expect(thread.root).toMatchObject({
      id: "53649803",
      url: "https://bitcointalk.org/index.php?topic=5218972.msg53649803#msg53649803",
      author: { handle: "zielar", id: "1020539" },
      title: "== Bitcoin challenge transaction: ~1000 BTC total bounty to solvers! ==UPDATED==",
      createdAt: "2020-01-19T19:08:13.000Z",
      editedAt: "2024-11-15T04:10:56.000Z",
      threadId: "5218972",
    });
    expect(thread.root?.text).toMatch(
      /^This is a continuation of the popular "32BTC puzzle" - https:\/\/bitcointalk\.org\/index\.php\?topic=1306983\.0 and/u,
    );
    expect(thread.posts).toHaveLength(19);
    expect(thread.posts[0]).toMatchObject({
      id: "53649852",
      title: "Re: == Bitcoin challenge transaction: ~100 BTC total bounty to solvers! ==UPDATED==",
      createdAt: "2020-01-19T19:13:32.000Z",
    });
  });

  /** Curly quotes are Windows-1252 bytes the ISO-8859-1 header doesn't admit to. */
  it("decodes the page as Windows-1252", async () => {
    serve({ "topic=5218972": "bitcointalk/topic.html" });

    const thread = await getThread("5218972", { platform: "bitcointalk", provider: "bitcointalk" });
    const text = [thread.root, ...thread.posts].map((post) => post?.text ?? "").join("\n");

    expect(text).not.toMatch(/[\u0080-\u009F]/u);
  });

  it("starts from the last page and walks back when asked for the newest", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-09T21:00:00Z"), toFake: ["Date"] });
    const seen = serve({ "topic=5598320.999999": "bitcointalk/topic-today.html" });

    const thread = await getThread("5598320", {
      platform: "bitcointalk",
      provider: "bitcointalk",
      newestFirst: true,
    });

    expect(seen).toHaveLength(1);
    expect(thread.posts.map((post) => post.createdAt)).toEqual(["2026-11-09T20:09:43.000Z"]);
    expect(thread.root?.createdAt).toBe("2026-10-30T01:18:18.000Z");
    expect(thread).not.toHaveProperty("nextCursor");
  });

  it("finds a message on the page its topic serves for it", async () => {
    const seen = serve({ "topic=5218972.msg53649852": "bitcointalk/topic.html" });

    const post = await getPost(
      "https://bitcointalk.org/index.php?topic=5218972.msg53649852#msg53649852",
      {
        provider: "bitcointalk",
      },
    );

    expect(seen[0]?.url).toBe("https://bitcointalk.org/index.php?topic=5218972.msg53649852");
    expect(post).toMatchObject({
      id: "53649852",
      author: { handle: "zielar" },
      threadId: "5218972",
    });
  });

  it("maps a profile", async () => {
    serve({ "action=profile;u=3": "bitcointalk/profile.html" });

    expect(await getAccount("https://bitcointalk.org/index.php?action=profile;u=3")).toEqual({
      platform: "bitcointalk",
      provider: "bitcointalk",
      handle: "satoshi",
      id: "3",
      url: "https://bitcointalk.org/index.php?action=profile;u=3",
      description: "Founder",
      createdAt: "2009-11-19T19:12:39.000Z",
      posts: 575,
      reputation: 9270,
    });
  });

  it("maps a page of an account's history and points at the next", async () => {
    const seen = serve({ "sa=showPosts": "bitcointalk/posts.html" });

    const page = await getAccountPosts("3", { platform: "bitcointalk", provider: "bitcointalk" });

    expect(seen[0]?.url).toBe(
      "https://bitcointalk.org/index.php?action=profile;u=3;sa=showPosts;start=0",
    );
    expect(page.posts).toHaveLength(20);
    expect(page.posts[0]).toMatchObject({
      id: "29479",
      url: "https://bitcointalk.org/index.php?topic=2228.msg29479#msg29479",
      author: { handle: "satoshi", id: "3" },
      title: "Added some DoS limits, removed safe mode (0.3.19)",
      createdAt: "2010-12-12T18:22:33.000Z",
      threadId: "2228",
    });
    expect(page.posts[0]?.text).toMatch(/^There's more work to do on DoS/u);
    expect(page.nextCursor).toBe("20");
  });

  it("dates a history entry the forum marks as posted today", async () => {
    vi.useFakeTimers({ now: new Date("2010-12-12T21:00:00Z"), toFake: ["Date"] });
    const page = new TextDecoder().decode(fixture("bitcointalk/posts.html"));
    serve({
      "sa=showPosts": {
        status: 200,
        body: page.replace("on: December 12, 2010, 06:22:33 PM", "on: <b>Today</b> at 06:22:33 PM"),
      },
    });

    const { posts } = await getAccountPosts("3", {
      platform: "bitcointalk",
      provider: "bitcointalk",
    });

    expect(posts.slice(0, 2).map((post) => post.createdAt)).toEqual([
      "2010-12-12T18:22:33.000Z",
      "2010-12-11T23:39:16.000Z",
    ]);
  });

  it("reads the forum's 404 as a missing topic", async () => {
    serve({ "topic=999999999": { status: 404, fixture: "bitcointalk/missing.html" } });

    await expect(
      getThread("999999999", { platform: "bitcointalk", provider: "bitcointalk" }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("ninjastic", () => {
  it("finds a message by its id alone, which the forum can't", async () => {
    const seen = serve({ "api.ninjastic.space/posts/53649803": "ninjastic/post.json" });

    const post = await getPost("53649803", { platform: "bitcointalk" });

    expect(seen.map((request) => new URL(request.url).hostname)).toEqual(["api.ninjastic.space"]);
    expect(post).toMatchObject({
      provider: "ninjastic",
      id: "53649803",
      url: "https://bitcointalk.org/index.php?topic=5218972.msg53649803#msg53649803",
      author: { handle: "zielar", id: "1020539" },
      createdAt: "2020-01-19T19:08:13.000Z",
      threadId: "5218972",
      community: "Bitcoin Discussion",
    });
  });

  it("pages a topic oldest first by date, dropping the post the cursor already returned", async () => {
    const seen = serve({ "api.ninjastic.space/posts?": "ninjastic/topic.json" });

    const first = await getThread("5218972", {
      platform: "bitcointalk",
      provider: "ninjastic",
      limit: 2,
    });
    await getThread("5218972", {
      platform: "bitcointalk",
      provider: "ninjastic",
      limit: 2,
      cursor: first.nextCursor,
    });

    expect(first.root?.id).toBe("53649803");
    expect(first.posts.map((post) => post.id)).toEqual(["53649852"]);
    expect(first.total).toBe(1386);
    expect(first.nextCursor).toBe("2020-01-19T19:13:32.000Z~53649852");
    expect(seen[1]?.url).toBe(
      "https://api.ninjastic.space/posts?topic_id=5218972&order=ASC&after_date=2020-01-19T19%3A13%3A32.000Z&limit=3",
    );
  });

  it("looks an account up by forum name", async () => {
    serve({ "api.ninjastic.space/users/zielar": "ninjastic/user.json" });

    expect(await getAccount("zielar", { platform: "bitcointalk" })).toMatchObject({
      provider: "ninjastic",
      handle: "zielar",
      id: "1020539",
      posts: 295,
    });
  });

  it("reads `data: null` as a missing account", async () => {
    serve({
      "/users/": {
        status: 200,
        body: '{"result":"success","message":"User not found","data":null}',
      },
    });

    await expect(getAccount("zz_nope", { platform: "bitcointalk" })).rejects.toThrow(NotFoundError);
  });

  it.each([false, true])("stops at the only match (oldestFirst: %s)", async (oldestFirst) => {
    const posts = [{ post_id: 29, topic_id: 42, date: "2009-11-22T18:31:44Z" }];
    serve({
      "/posts?": { status: 200, body: JSON.stringify({ data: { total_results: 1, posts } }) },
    });

    const page = await searchPosts("bitcoin", { platform: "bitcointalk", oldestFirst, limit: 1 });
    expect(page.posts.map((post) => post.id)).toEqual(["29"]);
    expect(page.total).toBe(1);
    expect(page.nextCursor).toBeUndefined();
  });

  it("keeps the author and exclusive upper bound while paging through tied matches", async () => {
    const since = "2010-01-01T00:00:00.000Z";
    const until = "2010-01-02T00:00:00Z";
    const posts = [1, 2, 3].map((id) => ({
      post_id: id,
      topic_id: 42,
      author: "example_author",
      date: since,
      content: "test",
    }));
    const seen = serve({ "/posts?": { status: 200, body: JSON.stringify({ data: { posts } }) } });
    const options = {
      platform: "bitcointalk",
      author: "example_author",
      since,
      until,
      oldestFirst: true,
      limit: 1,
    } as const;
    const first = await searchPosts("test", options);
    const second = await searchPosts("test", { ...options, cursor: first.nextCursor });
    const third = await searchPosts("test", { ...options, cursor: second.nextCursor });
    expect([first, second, third].map((page) => page.posts[0]?.id)).toEqual(["1", "2", "3"]);
    expect(seen.map(({ url }) => Object.fromEntries(new URL(url).searchParams))).toEqual(
      ["1", "2", "3"].map((limit) => ({
        content: "test",
        author: "example_author",
        after_date: since,
        before_date: "2010-01-01T23:59:59.999Z",
        order: "ASC",
        limit,
      })),
    );
    for (const change of [
      { author: "other" },
      { until: undefined },
      { since: undefined },
      { oldestFirst: false },
    ]) {
      await expect(
        searchPosts("test", { ...options, ...change, cursor: first.nextCursor }),
      ).rejects.toThrow(/cursor/u);
    }
    await expect(searchPosts("other", { ...options, cursor: first.nextCursor })).rejects.toThrow(
      /cursor/u,
    );
    const earlier = first.nextCursor?.replace(`${since}~1`, "2009-12-31T23:59:59Z~1");
    await expect(searchPosts("test", { ...options, cursor: earlier })).rejects.toThrow(/cursor/u);
    expect(seen).toHaveLength(3);
  });

  it.each([undefined, "2010-01-01T00:00:00.000Z"])(
    "continues past an undated match from %s",
    async (since) => {
      const posts = [
        { post_id: 1, topic_id: 42 },
        { post_id: 2, topic_id: 42, date: "2010-01-02T00:00:00Z" },
      ];
      const seen = serve({
        "/posts?": posts.map((_, index) => ({
          status: 200,
          body: JSON.stringify({ data: { total_results: 2, posts: posts.slice(0, index + 1) } }),
        })),
      });
      const options = { platform: "bitcointalk", since, oldestFirst: true, limit: 1 } as const;
      const first = await searchPosts("test", options);
      const second = await searchPosts("test", { ...options, cursor: first.nextCursor });
      expect(second.posts.map((post) => post.id)).toEqual(["2"]);
      expect(second.nextCursor).toBeUndefined();
      const params = new URL(seen[1]!.url).searchParams;
      expect(params.get("after_date")).toBe(since ?? null);
      expect(params.get("limit")).toBe("2");
    },
  );

  it("keeps the next match if the archive skips the boundary post", async () => {
    const posts = [1, 2, 3].map((id) => ({ post_id: id, topic_id: 42 }));
    serve({
      "/posts?": [[posts[0]], posts.slice(1), posts.slice(1)].map((page) => ({
        status: 200,
        body: JSON.stringify({ data: { total_results: 2, posts: page } }),
      })),
    });

    const options = { platform: "bitcointalk", oldestFirst: true, limit: 1 } as const;
    const first = await searchPosts("test", options);
    const second = await searchPosts("test", { ...options, cursor: first.nextCursor });
    const third = await searchPosts("test", { ...options, cursor: second.nextCursor });
    expect(second.posts.map((post) => post.id)).toEqual(["2"]);
    expect(third.posts.map((post) => post.id)).toEqual(["3"]);
    expect(third.nextCursor).toBeUndefined();
  });

  it("keeps the lower bound on newest-first searches", async () => {
    const seen = serve({
      "/posts?": {
        status: 200,
        body: JSON.stringify({ data: { posts: [{ post_id: 8, topic_id: 42 }] } }),
      },
    });
    const options = { platform: "bitcointalk", since: "2010-01-01T00:00:00Z", limit: 1 } as const;
    const first = await searchPosts("test", options);
    await searchPosts("test", { ...options, cursor: first.nextCursor });
    expect(Object.fromEntries(new URL(seen[1]!.url).searchParams)).toEqual({
      content: "test",
      after_date: "2010-01-01T00:00:00.000Z",
      last: "8",
      limit: "1",
    });
  });

  it.each([
    { since: "2010-02-30T00:00:00Z" },
    { until: "2010-01-01T00:00:00" },
    { since: "2010-01-01T00:00:00Z", until: "2010-01-01T00:00:00Z" },
    { author: " " },
    { community: "bitcoin" },
  ])("rejects invalid filters before searching: %o", async (filters) => {
    const seen = serve({});
    await expect(searchPosts("test", { platform: "bitcointalk", ...filters })).rejects.toThrow(
      /since|until|author|community/u,
    );
    expect(seen).toHaveLength(0);
  });

  it.each(["x", "reddit", "stackernews", "hackernews"] as const)(
    "never drops search filters on %s",
    async (platform) => {
      const seen = serve({});
      await expect(searchPosts("test", { platform, author: "example_author" })).rejects.toThrow(
        /author/u,
      );
      expect(seen).toHaveLength(0);
    },
  );

  it("searches post text, paging by the last id", async () => {
    const seen = serve({ "api.ninjastic.space/posts?": "ninjastic/search.json" });

    const page = await searchPosts("puzzle", {
      platform: "bitcointalk",
      limit: 2,
      cursor: "67218831",
    });

    expect(seen[0]?.url).toBe(
      "https://api.ninjastic.space/posts?content=puzzle&last=67218831&limit=2",
    );
    expect(page.posts).toHaveLength(2);
    expect(page.nextCursor).toBe(page.posts[1]?.id);
  });
});
