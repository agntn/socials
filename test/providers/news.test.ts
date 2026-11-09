import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getAccount,
  getAccountPosts,
  getPost,
  getThread,
  NotFoundError,
  ResponseError,
  searchPosts,
} from "../../src/index.ts";
import { serve } from "../helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("stackernews", () => {
  it("maps a link post", async () => {
    const seen = serve({ "/api/graphql": "stackernews/comment.json" });

    const post = await getPost("https://stacker.news/items/1516604");

    expect(seen[0]).toMatchObject({ url: "https://stacker.news/api/graphql", method: "POST" });
    expect(seen[0]?.body).toMatchObject({ variables: { id: "1516604" } });
    expect(post).toMatchObject({
      platform: "stackernews",
      id: "1516604",
      url: "https://stacker.news/items/1516604",
      author: { handle: "BlokchainB", id: "1983", url: "https://stacker.news/BlokchainB" },
      createdAt: "2026-06-28T23:33:33.588Z",
      threadId: "1",
      replyToId: "1",
      likes: 459,
    });
  });

  it("returns a thread with its comments under the root", async () => {
    serve({ "/api/graphql": "stackernews/item.json" });

    const thread = await getThread("https://stacker.news/items/1");

    expect(thread).toMatchObject({
      id: "1",
      title: "El Salvador Makes Bitcoin Legal Tender",
      total: 36,
    });
    expect(thread.root).toMatchObject({
      community: "bitcoin",
      link: "https://bitcoinmagazine.com/business/el-salvador-approves-bitcoin-legal-tender",
      text: "",
    });
    expect(thread.posts).toHaveLength(3);
    expect(thread.posts.every((post) => post.replyToId === "1" && post.threadId === "1")).toBe(
      true,
    );
  });

  it("maps an account", async () => {
    serve({ "/api/graphql": "stackernews/user.json" });

    expect(await getAccount("https://stacker.news/k00b")).toMatchObject({
      handle: "k00b",
      id: "616",
      createdAt: "2021-06-07T18:37:01.191Z",
      posts: 27866,
    });
  });

  it("pages an account's items with the API's cursor", async () => {
    const seen = serve({ "/api/graphql": "stackernews/items.json" });

    const page = await getAccountPosts("k00b", { platform: "stackernews", limit: 3 });

    expect(seen[0]?.body).toMatchObject({ variables: { name: "k00b", limit: 3 } });
    expect(page.posts).toHaveLength(3);
    expect(page.nextCursor).toMatch(/^eyJ/u);
  });

  it("searches", async () => {
    const seen = serve({ "/api/graphql": "stackernews/search.json" });

    const page = await searchPosts("bitcoin puzzle", { platform: "stackernews" });

    expect(seen[0]?.body).toMatchObject({ variables: { q: "bitcoin puzzle" } });
    expect(page.posts[0]).toMatchObject({ id: "1532984", author: { handle: "onlybugs05" } });
  });

  it("reads a null item as a missing post", async () => {
    serve({ "/api/graphql": "stackernews/missing.json" });

    await expect(getPost("999999999", { platform: "stackernews" })).rejects.toThrow(NotFoundError);
  });

  it("reports a refused query with the API's own message", async () => {
    serve({
      "/api/graphql": {
        status: 200,
        body: '{"errors":[{"message":"Cannot query field \\"x\\""}]}',
      },
    });

    const failure = await getPost("1", { platform: "stackernews" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ResponseError);
    expect(failure).toMatchObject({
      message: 'stackernews refused the item query: Cannot query field "x"',
    });
  });
});

describe("hackernews", () => {
  it("maps a story", async () => {
    const seen = serve({ "/v0/item/8863.json": "hackernews/story.json" });

    const post = await getPost("https://news.ycombinator.com/item?id=8863");

    expect(seen[0]?.url).toBe("https://hacker-news.firebaseio.com/v0/item/8863.json");
    expect(post).toEqual({
      platform: "hackernews",
      provider: "hackernews",
      id: "8863",
      url: "https://news.ycombinator.com/item?id=8863",
      author: { handle: "dhouston", url: "https://news.ycombinator.com/user?id=dhouston" },
      text: "",
      title: "My YC app: Dropbox - Throw away your USB drive",
      createdAt: "2007-04-04T19:16:40.000Z",
      threadId: "8863",
      link: "http://www.getdropbox.com/u/2/screencast.html",
      replies: 71,
      likes: 104,
    });
  });

  it("flattens a comment's HTML and names its parent", async () => {
    serve({ "/v0/item/8952.json": "hackernews/comment.json" });

    const post = await getPost("8952", { platform: "hackernews", provider: "hackernews" });

    expect(post.replyToId).toBe("8863");
    expect(post.text).toMatch(
      /internet access\.\n\nMy suggestion is to drop the "Throw away your USB drive" tag line/u,
    );
    expect(post).not.toHaveProperty("threadId");
  });

  it("maps an account", async () => {
    serve({ "/v0/user/pg.json": "hackernews/user.json" });

    expect(await getAccount("https://news.ycombinator.com/user?id=pg")).toMatchObject({
      handle: "pg",
      description: "Bug fixer.",
      createdAt: "2006-10-09T18:21:32.000Z",
      posts: 5,
      reputation: 157316,
    });
  });

  it("fetches an account's items one by one and counts on from where it stopped", async () => {
    const seen = serve({
      "/v0/user/pg.json": "hackernews/user.json",
      "/v0/item/": "hackernews/comment.json",
    });

    const page = await getAccountPosts("pg", {
      platform: "hackernews",
      provider: "hackernews",
      limit: 2,
      cursor: "1",
    });

    expect(seen.map((request) => request.url.split("/v0/")[1])).toEqual([
      "user/pg.json",
      "item/37278578.json",
      "item/37278345.json",
    ]);
    expect(page).toMatchObject({ total: 5, nextCursor: "3" });
  });

  it("reads `null` as a missing item and falls through to not found", async () => {
    serve({
      "firebaseio.com": "hackernews/missing.json",
      "hn.algolia.com": { status: 404, fixture: "hnalgolia/missing.json" },
    });

    await expect(getPost("999999999999", { platform: "hackernews" })).rejects.toThrow(
      NotFoundError,
    );
  });
});

describe("hnalgolia", () => {
  it("flattens a story's comment tree depth first", async () => {
    const seen = serve({ "/api/v1/items/8863": "hnalgolia/item.json" });

    const thread = await getThread("https://news.ycombinator.com/item?id=8863", { limit: 3 });

    expect(seen[0]?.url).toBe("https://hn.algolia.com/api/v1/items/8863");
    expect(thread.root).toMatchObject({
      id: "8863",
      title: "My YC app: Dropbox - Throw away your USB drive",
    });
    expect(thread.posts.map((post) => [post.id, post.replyToId])).toEqual([
      ["8865", "8863"],
      ["9007", "8865"],
      ["8869", "8863"],
    ]);
    expect(thread.total).toBeGreaterThan(3);
    expect(thread.nextCursor).toBe("3");
  });

  it("lists an account's items newest first, paging by number", async () => {
    const seen = serve({ "/api/v1/search_by_date": "hnalgolia/author.json" });

    const page = await getAccountPosts("pg", {
      platform: "hackernews",
      provider: "hnalgolia",
      limit: 2,
    });

    expect(seen[0]?.url).toBe(
      "https://hn.algolia.com/api/v1/search_by_date?tags=author_pg&hitsPerPage=2&page=0",
    );
    expect(page.posts[0]).toMatchObject({
      id: "39667625",
      threadId: "39662615",
      replyToId: "39662907",
      createdAt: "2024-03-11T12:57:11.000Z",
    });
    expect(page.posts[0]?.text).toMatch(
      /^In earlier drafts I wrote "the existence of some set of best\nessays follows necessarily"/u,
    );
    expect(page.nextCursor).toBe("1");
  });

  it("searches stories and comments", async () => {
    const seen = serve({ "/api/v1/search?": "hnalgolia/search.json" });

    const page = await searchPosts("bitcoin puzzle", {
      platform: "hackernews",
      limit: 2,
      cursor: "1",
    });

    expect(seen[0]?.url).toBe(
      "https://hn.algolia.com/api/v1/search?query=bitcoin+puzzle&tags=%28story%2Ccomment%29&hitsPerPage=2&page=1",
    );
    expect(page.posts).toHaveLength(2);
    expect(page.total).toBeGreaterThan(2);
  });
});
