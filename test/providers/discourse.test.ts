import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthError,
  create,
  getAccount,
  getAccountPosts,
  getPost,
  getThread,
  InvalidReferenceError,
  NotFoundError,
  ResponseError,
  searchPosts,
} from "../../src/index.ts";
import { fixture, serve } from "../helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("discourse", () => {
  it("maps a post and keeps its reply link when the target id isn't known", async () => {
    const seen = serve({ "/posts/8265.json": "discourse/post.json" });

    const post = await getPost("https://forum.zcashcommunity.com/posts/8265", {
      provider: "discourse",
    });

    expect(seen[0]?.url).toBe("https://forum.zcashcommunity.com/posts/8265.json");
    expect(post).toMatchObject({
      platform: "discourse",
      provider: "discourse",
      id: "8265",
      url: "https://forum.zcashcommunity.com/t/welcome-to-the-zcash-forum/8/3",
      author: {
        handle: "memymo",
        id: "148",
        name: "Memymo",
        url: "https://forum.zcashcommunity.com/u/memymo",
      },
      createdAt: "2016-10-11T22:04:16.520Z",
      threadId: "8",
      replyToId: "8/2",
      replies: 1,
      likes: 6,
    });
    expect(post.text).toContain("thanks for noticing @bitcoina");
    expect(post.text).not.toMatch(/<[a-z]/u);
    expect(post).not.toHaveProperty("title");
    expect(post).not.toHaveProperty("editedAt");
  });

  it("keeps the source record when raw is asked for", async () => {
    serve({ "/posts/8265.json": "discourse/post.json" });

    const post = await getPost("8265", { platform: "discourse", provider: "discourse", raw: true });

    expect(post.raw).toMatchObject({ id: 8265, topic_id: 8, post_number: 3 });
  });

  it("resolves a topic and post number link, with the reply target from the same page", async () => {
    const seen = serve({ "/t/29627/5.json": "discourse/topic.json" });

    const post = await getPost("https://forum.arbitrum.foundation/t/atm-council-updates/29627/5", {
      provider: "discourse",
    });

    expect(seen[0]?.url).toBe("https://forum.arbitrum.foundation/t/29627/5.json");
    expect(post).toMatchObject({
      id: "73218",
      url: "https://forum.arbitrum.foundation/t/atm-council-updates/29627/5",
      author: { handle: "cupojoseph" },
      createdAt: "2025-08-15T17:27:37.373Z",
      threadId: "29627",
      replyToId: "73180",
    });
    expect(post.text).toContain("A few things that would be nice to haves in future reports:");
    expect(post).not.toHaveProperty("title");
  });

  it("reads the whole post stream in batches and resolves replies across them", async () => {
    const seen = serve({
      "/t/29627.json": "discourse/topic.json",
      "/t/29627/posts.json": "discourse/topic-posts.json",
    });

    const thread = await getThread(
      "https://forum.arbitrum.foundation/t/atm-council-updates/29627",
      { provider: "discourse" },
    );

    expect(seen.map((request) => request.url)).toEqual([
      "https://forum.arbitrum.foundation/t/29627.json",
      "https://forum.arbitrum.foundation/t/29627/posts.json?post_ids[]=77460&post_ids[]=77677&post_ids[]=78357&post_ids[]=78676&post_ids[]=78929&post_ids[]=78978&post_ids[]=78989&post_ids[]=78997&post_ids[]=78999&post_ids[]=79082",
    ]);
    expect(thread).toMatchObject({
      platform: "discourse",
      provider: "discourse",
      id: "29627",
      url: "https://forum.arbitrum.foundation/t/atm-council-updates/29627",
      title: "ATM Council Updates",
      total: 30,
    });
    expect(thread).not.toHaveProperty("nextCursor");
    expect(thread.root).toMatchObject({
      id: "72557",
      url: "https://forum.arbitrum.foundation/t/atm-council-updates/29627/1",
      author: {
        handle: "Entropy",
        id: "15627",
        name: "Entropy Advisors",
        url: "https://forum.arbitrum.foundation/u/Entropy",
      },
      title: "ATM Council Updates",
      createdAt: "2025-07-16T08:57:18.305Z",
      editedAt: "2025-11-05T16:48:36.496Z",
      threadId: "29627",
      replies: 0,
      likes: 0,
    });
    expect(thread.root?.text).toContain("Arbitrum Treasury Management (ATM) Council");
    expect(thread.root?.text).not.toMatch(/<[a-z]/u);
    expect(thread.posts).toHaveLength(29);
    expect(thread.posts[0]).toMatchObject({ id: "72558", threadId: "29627" });
    expect(thread.posts[0]).not.toHaveProperty("title");
    expect(thread.posts.find((post) => post.id === "73218")?.replyToId).toBe("73180");
    expect(thread.posts.find((post) => post.id === "78978")?.replyToId).toBe("78929");
  });

  it("honors limit and cursor, keeping the root only on the slice that has it", async () => {
    const seen = serve({ "/t/29627.json": "discourse/topic.json" });

    const first = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
      limit: 5,
    });
    expect(first.root?.id).toBe("72557");
    expect(first.posts.map((post) => post.id)).toEqual([
      "72558",
      "73180",
      "73218",
      "73244",
      "73507",
    ]);
    expect(first.nextCursor).toBe("6");
    expect(first.total).toBe(30);

    const second = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
      limit: 5,
      cursor: "6",
    });
    expect(second).not.toHaveProperty("root");
    expect(second.posts.map((post) => post.id)).toEqual([
      "73718",
      "74559",
      "74629",
      "74739",
      "75299",
    ]);
    expect(second.nextCursor).toBe("11");
    expect(seen).toHaveLength(2);
    expect(
      seen.every((request) => request.url === "https://forum.zcashcommunity.com/t/29627.json"),
    ).toBe(true);
  });

  it("fetches only the requested batch when a cursor starts past the first page", async () => {
    const seen = serve({
      "/t/29627.json": "discourse/topic.json",
      "/t/29627/posts.json": "discourse/topic-posts.json",
    });

    const page = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
      limit: 3,
      cursor: "20",
    });

    expect(seen[1]?.url).toBe(
      "https://forum.zcashcommunity.com/t/29627/posts.json?post_ids[]=77460&post_ids[]=77677&post_ids[]=78357",
    );
    expect(page.posts.map((post) => post.id)).toEqual(["77460", "77677", "78357"]);
    expect(page.nextCursor).toBe("23");
    expect(page).not.toHaveProperty("root");
  });

  it("stops at the last post and walks back from the newest when asked", async () => {
    serve({
      "/t/29627.json": "discourse/topic.json",
      "/t/29627/posts.json": "discourse/topic-posts.json",
    });

    const last = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
      limit: 5,
      cursor: "29",
    });
    expect(last.posts.map((post) => post.id)).toEqual(["79082"]);
    expect(last).not.toHaveProperty("nextCursor");
    expect(last).not.toHaveProperty("root");

    const newest = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
      limit: 2,
      newestFirst: true,
    });
    expect(newest.posts.map((post) => post.id)).toEqual(["79082", "78999"]);
    expect(newest.nextCursor).toBe("2");
    expect(newest).not.toHaveProperty("root");
  });

  it("maps a profile and its bio", async () => {
    const seen = serve({ "/u/decentralistdan.json": "discourse/user.json" });

    const account = await getAccount("https://forum.zcashcommunity.com/u/decentralistdan", {
      provider: "discourse",
    });

    expect(seen[0]?.url).toBe("https://forum.zcashcommunity.com/u/decentralistdan.json");
    expect(account).toMatchObject({
      platform: "discourse",
      provider: "discourse",
      handle: "decentralistdan",
      id: "76554",
      url: "https://forum.zcashcommunity.com/u/decentralistdan",
      createdAt: "2020-05-17T19:22:10.331Z",
    });
    expect(account.description).toMatch(/^Comms @ Electric Coin Co\. Forum Mod\. ZCAP\./u);
    expect(account.description).toContain("You can find me on Twitter");
    expect(account).not.toHaveProperty("name");
    expect(account).not.toHaveProperty("posts");
  });

  it("pages an account's actions by consumed records and stops on an empty page", async () => {
    const seen = serve({
      "offset=0&limit=5": "discourse/actions-limit5.json",
      "offset=5&limit=5": "discourse/actions-next5.json",
      "offset=99999": { status: 200, body: '{"user_actions":[]}' },
    });

    const first = await getAccountPosts("zooko", {
      platform: "discourse",
      provider: "discourse",
      limit: 5,
    });

    expect(seen[0]?.url).toBe(
      "https://forum.zcashcommunity.com/user_actions.json?username=zooko&filter=4%2C5&offset=0&limit=5",
    );
    expect(first.posts).toHaveLength(5);
    expect(first.nextCursor).toBe("5");
    expect(first.posts[0]).toMatchObject({
      id: "261650",
      url: "https://forum.zcashcommunity.com/t/retroactive-grant-application-minezcash-zcash-forum-moderator-long-service-award/59273/5",
      author: {
        handle: "zooko",
        id: "88",
        name: "Zooko",
        url: "https://forum.zcashcommunity.com/u/zooko",
      },
      createdAt: "2026-11-14T21:52:26.620Z",
      threadId: "59273",
      isPreview: true,
    });
    expect(first.posts[0]?.text).toMatch(/^Seconded\. Shawn has contributed loyally/u);
    expect(first.posts[0]).not.toHaveProperty("title");
    expect(first.posts.find((post) => post.id === "58611/1")).toMatchObject({
      url: "https://forum.zcashcommunity.com/t/future-dev-and-legal-defense-fund-zip/58611/1",
      title: "Future Dev and Legal Defense Fund ZIP",
      threadId: "58611",
    });

    const second = await getAccountPosts("zooko", {
      platform: "discourse",
      provider: "discourse",
      limit: 5,
      cursor: first.nextCursor,
    });
    expect(seen[1]?.url).toBe(
      "https://forum.zcashcommunity.com/user_actions.json?username=zooko&filter=4%2C5&offset=5&limit=5",
    );
    expect(second.posts.map((post) => post.id)).toEqual([
      "255728",
      "252986",
      "252965",
      "57012/1",
      "252118",
    ]);
    expect(second.nextCursor).toBe("10");

    const end = await getAccountPosts("zooko", {
      platform: "discourse",
      provider: "discourse",
      cursor: "99999",
    });
    expect(end.posts).toEqual([]);
    expect(end).not.toHaveProperty("nextCursor");
  });

  it("uses the default action page size and stops when the page is short", async () => {
    const seen = serve({ "offset=0&limit=30": "discourse/actions-limit5.json" });

    const page = await getAccountPosts("zooko", {
      platform: "discourse",
      provider: "discourse",
    });

    expect(seen[0]?.url).toContain("offset=0&limit=30");
    expect(page.posts).toHaveLength(5);
    expect(page).not.toHaveProperty("nextCursor");
  });

  it("maps search hits with topic titles and pages by number", async () => {
    const seen = serve({
      "search.json?q=shielded+pool&page=2": "discourse/search-page2.json",
      "search.json?q=shielded+pool": "discourse/search.json",
    });

    const first = await searchPosts("shielded pool", {
      platform: "discourse",
      provider: "discourse",
    });

    expect(seen[0]?.url).toBe("https://forum.zcashcommunity.com/search.json?q=shielded+pool");
    expect(first.posts).toHaveLength(50);
    expect(first.nextCursor).toBe("2");
    expect(first.posts[0]).toMatchObject({
      id: "172014",
      url: "https://forum.zcashcommunity.com/t/incentivizing-zcash-shielded-pool-growth-brainstorm/39370/1",
      author: {
        handle: "decentralistdan",
        url: "https://forum.zcashcommunity.com/u/decentralistdan",
      },
      title: "Incentivizing Zcash Shielded pool growth brainstorm",
      createdAt: "2021-06-01T19:51:11.813Z",
      threadId: "39370",
      likes: 5,
      isPreview: true,
    });
    expect(first.posts[0]?.text).toContain("shielded pool growth");
    expect(first.posts[0]).not.toHaveProperty("replies");

    const second = await searchPosts("shielded pool", {
      platform: "discourse",
      provider: "discourse",
      cursor: "2",
    });
    expect(seen[1]?.url).toBe(
      "https://forum.zcashcommunity.com/search.json?q=shielded+pool&page=2",
    );
    expect(second.posts).toHaveLength(50);
    expect(second.nextCursor).toBe("3");
  });

  it("respects the forum's last page even when all fifty slots are full", async () => {
    const body = JSON.parse(new TextDecoder().decode(fixture("discourse/search.json"))) as {
      grouped_search_result: { more_full_page_results: boolean };
    };
    body.grouped_search_result.more_full_page_results = false;
    serve({ "/search.json": { status: 200, body: JSON.stringify(body) } });
    const page = await searchPosts("shielded pool", { platform: "discourse" });
    expect(page.posts).toHaveLength(50);
    expect(page).not.toHaveProperty("nextCursor");
  });

  it("keeps a search hit's reply target only when the forum supplies one", async () => {
    const posts = [
      { id: 33, topic_id: 7, post_number: 4, reply_to_post_number: 2 },
      { id: 34, topic_id: 7, post_number: 5 },
    ];
    serve({ "/search.json": { status: 200, body: JSON.stringify({ posts }) } });
    const page = await searchPosts("governance", { platform: "discourse" });
    expect(page.posts.map((post) => post.replyToId)).toEqual(["7/2", undefined]);
  });

  it("stops a search when the response has no more pages", async () => {
    serve({ "search.json?q=Quorint": "discourse/search-rare.json" });

    const page = await searchPosts("Quorint", {
      platform: "discourse",
      provider: "discourse",
    });

    expect(page.posts).toHaveLength(5);
    expect(page).not.toHaveProperty("nextCursor");
  });

  it("sends a search to the named forum and rejects hosts outside the allowlist", async () => {
    const seen = serve({
      "forum.arbitrum.foundation/search.json?q=Quorint": "discourse/search-rare.json",
    });

    await searchPosts("Quorint", {
      platform: "discourse",
      provider: "discourse",
      host: "forum.arbitrum.foundation",
    });
    expect(seen[0]?.url).toBe("https://forum.arbitrum.foundation/search.json?q=Quorint");
    await expect(
      searchPosts("Quorint", {
        platform: "discourse",
        provider: "discourse",
        host: "forum.trezor.io",
      }),
    ).rejects.toThrow(InvalidReferenceError);
  });

  it("reports a Cloudflare challenge as an auth failure", async () => {
    serve({
      "/t/29627.json": {
        status: 403,
        headers: { "cf-mitigated": "challenge" },
        fixture: "discourse/blocked.html",
      },
    });

    const failure = await getThread("29627", {
      platform: "discourse",
      provider: "discourse",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AuthError);
  });

  it("refuses a batch that leaves streamed posts out", async () => {
    serve({
      "/t/29627.json": "discourse/topic.json",
      "/t/29627/posts.json": { status: 200, body: '{"post_stream":{"posts":[]}}' },
    });

    await expect(
      getThread("29627", { platform: "discourse", provider: "discourse" }),
    ).rejects.toThrow(ResponseError);
  });

  it("reads a 404 as a missing post", async () => {
    serve({ "/posts/999999999.json": { status: 404, fixture: "discourse/missing.json" } });

    await expect(
      getPost("999999999", { platform: "discourse", provider: "discourse" }),
    ).rejects.toThrow(NotFoundError);
  });

  it("uses a configured base URL for bare ids", async () => {
    const seen = serve({ "forum.example/posts/8265.json": "discourse/post.json" });
    const provider = await create("discourse", { baseURL: "https://forum.example" });

    const post = await provider.getPost?.({ platform: "discourse", id: "8265" });

    expect(seen[0]?.url).toBe("https://forum.example/posts/8265.json");
    expect(post?.url).toBe("https://forum.example/t/welcome-to-the-zcash-forum/8/3");
  });
});
