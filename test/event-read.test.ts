import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  InvalidReferenceError,
  UnknownProviderError,
  UnsupportedOperationError,
} from "../src/core/errors.ts";
import { searchPosts } from "../src/core/operations.ts";
import { readWindow } from "../src/event-read.ts";
import { serve } from "./helpers.ts";

const signal = new AbortController().signal;
const json = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
const account = { kind: "accountPosts", provider: "hnalgolia", target: "pg" } as const;
const thread = { kind: "thread", provider: "fxtwitter", target: "20" } as const;
const search = { kind: "search", provider: "redditrss", target: "news" } as const;

function hits(...ids: readonly string[]) {
  return ids.map((objectID) => ({ objectID, author: "pg" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("event read windows", () => {
  it("pins the account source across overlapping pages and stops at three", async () => {
    const seen = serve({
      "hn.algolia.com/api/v1/search_by_date?": [
        json({ hits: hits("7", "6"), nbPages: 4 }),
        json({ hits: hits("6", "5"), nbPages: 4 }),
        json({ hits: hits("4"), nbPages: 4 }),
        json({ hits: hits("3"), nbPages: 4 }),
      ],
    });
    const result = await readWindow(account, signal);
    expect(result.posts.map(({ id }) => id)).toEqual(["7", "6", "5", "4"]);
    expect(result).toMatchObject({ limited: true, incomplete: false });
    expect(seen.map(({ url }) => new URL(url).searchParams.get("page"))).toEqual(["0", "1", "2"]);
  });

  it("can't rule out new comments under answers beyond the Stack Exchange window", async () => {
    serve({
      "/questions/1?": json({ items: [{ question_id: 1 }] }),
      "/questions/1/answers?": [9, 8, 7].map((id) =>
        json({ items: [{ question_id: 1, answer_id: id }], has_more: true }),
      ),
    });
    const result = await readWindow(
      {
        kind: "thread",
        provider: "stackexchange",
        target: "https://stackoverflow.com/questions/1",
      },
      signal,
    );
    expect(result.posts.map(({ id }) => id)).toEqual(["9", "8", "7"]);
    expect(result.incomplete).toBe(true);
  });

  it("can't rule out replies to older Stacker News comments either", async () => {
    serve({
      "/api/graphql": ["9", "8", "7"].map((id) =>
        json({ data: { item: { id: "1", comments: { comments: [{ id }], cursor: id } } } }),
      ),
    });
    const result = await readWindow(
      { kind: "thread", provider: "stackernews", target: "1" },
      signal,
    );
    expect(result.posts.map(({ id }) => id)).toEqual(["9", "8", "7"]);
    expect(result.incomplete).toBe(true);
  });

  it("flags an unread tail of the HN tree where an older reply can arrive", async () => {
    const children = Array.from({ length: 61 }, (_, index) => ({ id: index + 2, author: "pg" }));
    serve({ "/items/1": json({ id: 1, author: "pg", children }) });
    const result = await readWindow({ kind: "thread", provider: "hnalgolia", target: "1" }, signal);
    expect(result.posts).toHaveLength(60);
    expect(result.incomplete).toBe(true);
  });

  it("reads only the newest three pages of a long Discourse topic", async () => {
    const stream = Array.from({ length: 101 }, (_, index) => index + 1);
    const posts = stream.map((id) => ({ id, post_number: id, topic_id: 1, username: "pg" }));
    serve({ "/t/1.json": json({ id: 1, post_stream: { stream, posts } }) });
    const result = await readWindow(
      { kind: "thread", provider: "discourse", target: "https://forum.zcashcommunity.com/t/1" },
      signal,
    );
    expect(result.posts).toHaveLength(60);
    expect(result.posts[0]?.id).toBe("101");
    expect(result.incomplete).toBe(true);
  });

  describe.each([
    {
      provider: "arcticshift",
      submission: "/posts/ids",
      comments: "/comments/search",
      before: "1700000000",
    },
    {
      provider: "pullpush",
      submission: "/reddit/search/submission",
      comments: "/reddit/search/comment",
      before: "1699999999",
    },
  ] as const)("$provider", ({ provider, submission, comments, before }) => {
    it.each([
      [undefined, false],
      [27, true],
      [26, false],
      [1, true],
    ] as const)(
      "checks a timestamp boundary against a total of %s",
      async (num_comments, incomplete) => {
        const data = Array.from({ length: 25 }, (_, index) => ({
          id: String(index + 2),
          link_id: "t3_1",
          created_utc: 1700000000,
        }));
        const older = { id: "27", link_id: "t3_1", created_utc: 1699999999 };
        const seen = serve({
          [submission]: json({ data: [{ id: "1", num_comments }] }),
          [comments]: [json({ data: [...data, older] }), json({ data: [older] })],
        });
        const result = await readWindow({ kind: "thread", provider, target: "t3_1" }, signal);
        expect(result.posts).toHaveLength(26);
        expect(result.incomplete).toBe(incomplete);
        expect(seen.some(({ url }) => new URL(url).searchParams.get("before") === before)).toBe(
          true,
        );
      },
    );
  });

  it("treats a full PullPush search window as chronological", async () => {
    const pages = [0, 25, 50].map((offset) =>
      json({
        data: Array.from({ length: 26 }, (_, index) => ({
          id: String(offset + index + 1),
          created_utc: 1700000000 - offset - index,
          title: "News",
          subreddit: "example",
        })),
      }),
    );
    serve({ "/reddit/search/submission": pages });
    const result = await readWindow(
      { ...search, provider: "pullpush", community: "example" },
      signal,
    );
    expect(result.posts).toHaveLength(75);
    expect(result).toMatchObject({ limited: true, incomplete: false });
  });

  it("reports a moving result set even when consecutive pages share a post", async () => {
    serve({
      "/search_by_date?": [
        json({ hits: hits("4", "3"), nbHits: 4, nbPages: 4 }),
        json({ hits: hits("3", "2"), nbHits: 5, nbPages: 4 }),
        json({ hits: hits("1"), nbHits: 4, nbPages: 4 }),
      ],
    });
    expect((await readWindow(account, signal)).incomplete).toBe(true);
  });

  it("marks a short response even when the source gives no continuation", async () => {
    serve({ "/search_by_date?": json({ hits: hits("7"), nbHits: 2, nbPages: 1 }) });
    expect((await readWindow(account, signal)).incomplete).toBe(true);
  });

  it("requests newest replies and excludes the opener even when a later page repeats it", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "opening" };
    const reply = { ...status, id: "21" };
    const seen = serve({
      "/2/conversation/20": [
        json({ status, replies: [reply], cursor: { bottom: "next" } }),
        json({ status, replies: [status, reply, { ...reply, id: "22" }] }),
      ],
    });
    const result = await readWindow(thread, signal);
    expect(result.incomplete).toBe(false);
    expect(result.posts.map(({ id }) => id)).toEqual(["21", "22"]);
    expect(seen[1]?.url).toContain("ranking_mode=recency&cursor=next");
  });

  it("stops on a repeated cursor and reports a gap", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "opening" };
    const replies = [{ ...status, id: "21" }];
    const seen = serve({
      "/2/conversation/": json({ status, replies, cursor: { bottom: "loop" } }),
    });
    const result = await readWindow(thread, signal);
    expect(result.incomplete).toBe(true);
    expect(result.posts.map(({ id }) => id)).toEqual(["21"]);
    expect(seen).toHaveLength(2);
  });

  it("preserves a numbering gap after reaching the final page", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "1/3" };
    const replies = [{ ...status, id: "22", text: "3/3" }];
    serve({ "/2/conversation/": json({ status, replies }) });
    expect((await readWindow(thread, signal)).incomplete).toBe(true);
  });

  it("distinguishes the Ninjastic opening message from the topic id", async () => {
    const opening = { topic_id: "20", post_id: "100", author: "writer" };
    const reply = { ...opening, post_id: "101" };
    serve({
      "order=ASC": json({ data: { posts: [opening], total_results: 2 } }),
      "order=DESC": json({ data: { posts: [reply, opening], total_results: 2 } }),
    });
    const result = await readWindow({ ...thread, provider: "ninjastic" }, signal);
    expect(result.incomplete).toBe(false);
    expect(result.posts.map(({ id }) => id)).toEqual(["101"]);
  });

  it("reads HN matches by date without changing ordinary search ranking", async () => {
    const seen = serve({
      "/search_by_date?": json({ hits: hits("9"), nbPages: 1 }),
      "/search?": json({ hits: hits("1"), nbPages: 1 }),
    });
    const recent = await readWindow({ ...search, provider: "hnalgolia" }, signal);
    const ranked = await searchPosts(search.target, {
      platform: "hackernews",
      provider: "hnalgolia",
    });
    expect(recent.posts[0]?.id).toBe("9");
    expect(ranked.posts[0]?.id).toBe("1");
    expect(seen[0]?.url).toContain("query=news");
  });

  it("reports incomplete coverage for a bounded relevance search", async () => {
    const pages = [0, 1, 2].map((page) => {
      const entries = Array.from(
        { length: 25 },
        (_, index) => `<entry><id>t3_${page * 25 + index}</id><title>news</title></entry>`,
      );
      return { status: 200, body: `<feed>${entries.join("")}</feed>` };
    });
    serve({ "/search.rss": pages });
    const result = await readWindow(search, signal);
    expect(result.posts).toHaveLength(75);
    expect(result.incomplete).toBe(true);
  });

  it("keeps search scopes on their own providers", async () => {
    const seen = serve({
      "/r/Bitcoin/search.rss": { status: 200, body: "<feed></feed>" },
      "forum.arbitrum.foundation/search.json": json({ posts: [] }),
      "t.me/s/telegram?q=news": {
        status: 200,
        body: '<div class="tme_no_messages_found">None</div>',
      },
    });
    await readWindow({ ...search, community: "Bitcoin" }, signal);
    await readWindow(
      { ...search, provider: "discourse", host: "forum.arbitrum.foundation" },
      signal,
    );
    await readWindow({ ...search, provider: "telegram", author: "@telegram" }, signal);
    expect(seen[0]?.url).toContain("q=news&restrict_sr=1");
    expect(seen[1]?.url).toBe("https://forum.arbitrum.foundation/search.json?q=news");
    expect(seen[2]?.url).toBe("https://t.me/s/telegram?q=news");
  });

  it("propagates a later page's rate limit rather than returning a partial success", async () => {
    serve({
      "/search_by_date?": [
        json({ hits: hits("8"), nbPages: 2 }),
        { status: 429, headers: { "retry-after": "25" } },
      ],
    });
    await expect(readWindow(account, signal)).rejects.toMatchObject({
      provider: "hnalgolia",
      retryAfter: 25,
    });
  });

  it("rejects unsupported filters, targets and sources before transport", async () => {
    const seen = serve({});
    for (const invalid of [
      { ...account, community: "news" },
      { ...thread, host: "stackoverflow.com" },
      { ...thread, target: "https://example.org/20" },
      { ...search, target: "  " },
      { ...search, author: "pg" },
      { ...search, community: "../news" },
      { ...search, host: "stackoverflow.com" },
      { ...search, provider: "stackexchange" },
      { ...search, provider: "discourse", host: "https://example.org" },
      { ...search, provider: "hnalgolia", community: "news" },
      { ...search, provider: "telegram" },
      { ...search, provider: "arcticshift" },
      { ...search, provider: "pullpush" },
    ]) {
      await expect(readWindow(invalid, signal)).rejects.toThrow(InvalidReferenceError);
    }
    await expect(readWindow({ ...account, provider: "constructor" }, signal)).rejects.toThrow(
      UnknownProviderError,
    );
    await expect(readWindow({ ...thread, provider: "vxtwitter" }, signal)).rejects.toThrow(
      UnsupportedOperationError,
    );
    await expect(readWindow(account, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(seen).toHaveLength(0);
  });
});
