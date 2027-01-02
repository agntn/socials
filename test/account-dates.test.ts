import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  create,
  getAccountPosts,
  InvalidReferenceError,
  Provider,
  register,
} from "../src/index.ts";
import { invokeTool } from "@agntn/tools";
import { accountPostsTool } from "../src/tools.ts";
import { serve } from "./helpers.ts";

const since = "2026-12-10T00:00:00Z";
const author = { id: "12", screen_name: "jack" };
const other = { id: "34", screen_name: "other" };

/* One status, dated by its day in December 2026. */
function status(day: number, extra: Readonly<Record<string, unknown>> = {}) {
  const created = Date.UTC(2026, 11, day, 12) / 1000;
  return { id: String(day), author, created_timestamp: created, ...extra };
}

function timeline(...results: readonly unknown[]) {
  return { status: 200, body: JSON.stringify({ results, cursor: { bottom: "older" } }) };
}

/* What a page keeps: ids and the cursor. */
async function listed(options: Readonly<{ since?: string; until?: string; cursor?: string }>) {
  const { posts, nextCursor } = await getAccountPosts("jack", { platform: "x", ...options });
  return [posts.map(({ id }) => id), nextCursor];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("account dates on X", () => {
  it("checks a registered provider's dates but leaves its cursor alone", async () => {
    const provider = "plain";
    const post = {
      platform: "x",
      provider,
      author: { handle: "a" },
      text: "hello",
      url: "https://x.com/a/status/1",
    } as const;
    const until = "2026-12-11T00:00:00Z";
    const match = { ...post, id: "1", createdAt: since };
    const posts = [
      { ...post, id: "2", createdAt: until },
      match,
      { ...post, id: "3" },
      { ...post, id: "4", createdAt: "2001-01-01T00:00:00Z" },
    ];
    const page = { posts, total: 10, nextCursor: "more", quota: { max: 10, remaining: 9 } };
    class Plain extends Provider {
      override async getAccountPosts() {
        return page;
      }
    }
    register(
      {
        key: provider,
        platforms: ["x"],
        capabilities: ["accountPosts"],
        defaultURL: "https://x.com",
      },
      Plain,
    );
    const options = { platform: "x", provider } as const;
    expect(await getAccountPosts("a", { ...options, since, until })).toEqual({
      provider,
      posts: [match],
      nextCursor: "more",
      quota: page.quota,
    });
    expect(await getAccountPosts("a", options)).toEqual(page);
  });

  it("ends the list at the first page that reaches past since", async () => {
    serve({ "/statuses": timeline(status(20), status(15), status(9)) });

    expect(await listed({ since })).toEqual([["20", "15"], undefined]);
  });

  it("isn't fooled by an old pin or by an account reposting itself", async () => {
    const repost = status(2, { reposted_by: author });
    serve({ "/statuses": timeline(status(1), status(20), status(15), repost) });

    expect(await listed({ since })).toEqual([["20", "15"], "older"]);
  });

  it("keeps going when a pin is all the account wrote on the first page", async () => {
    const repost = status(2, { author: other, reposted_by: author });
    serve({ "/statuses": timeline(status(1), repost) });

    expect(await listed({ since })).toEqual([[], "older"]);
    expect(await listed({ since, cursor: "older" })).toEqual([[], undefined]);
  });

  it("reads a chain by its newest part, even when replies are hidden", async () => {
    const followUp = status(18, { replying_to: { status: "3" } });
    serve({ "/statuses": timeline(status(20), status(3), followUp) });

    expect(await listed({ since })).toEqual([["20"], "older"]);
  });

  it("walks from the top to reach until", async () => {
    serve({ "/statuses": timeline(status(20), status(15)) });

    expect(await listed({ until: since })).toEqual([[], "older"]);
    expect(await listed({ until: "2026-12-15T12:00:00Z" })).toEqual([[], "older"]);
    expect(await listed({ until: "2026-12-15T12:00:01Z" })).toEqual([["15"], "older"]);
  });
});

describe("account dates elsewhere", () => {
  it("cuts a Bitcointalk history and drops the count of the whole list", async () => {
    const seen = serve({ "sa=showPosts": "bitcointalk/posts.html" });
    const options = { platform: "bitcointalk", since: "2010-12-11T13:32:37Z" } as const;

    const page = await getAccountPosts("3", options);

    expect(page.posts.map(({ createdAt }) => createdAt)).toEqual([
      "2010-12-12T18:22:33.000Z",
      "2010-12-11T23:39:16.000Z",
      "2010-12-11T22:07:04.000Z",
      "2010-12-11T13:32:37.000Z",
    ]);
    expect(page.nextCursor).toBeUndefined();
    expect(seen).toHaveLength(1);
  });

  it("answers a quiet Telegram channel with an empty page", async () => {
    serve({ "/s/telegram": "telegram/preview.html" });

    const page = await getAccountPosts("telegram", { platform: "telegram", since });

    expect(page).toEqual({ provider: "telegram", posts: [] });
  });

  it("names the source on an empty page, or the cursor goes to the wrong one", async () => {
    const user = { id: "pg", submitted: [3, 2, 1] };
    const item = { id: 3, by: "pg", type: "story", time: Date.parse(since) / 1000 };
    serve({
      "/v0/user/pg.json": { status: 200, body: JSON.stringify(user) },
      "/v0/item/": { status: 200, body: JSON.stringify(item) },
    });
    const args = { account: "pg", platform: "hackernews", limit: 1, until: since };

    const { content } = await invokeTool(accountPostsTool, args);
    const text = JSON.stringify(content);

    expect(text).toContain("0 posts");
    expect(text).toContain(
      `Next: the same account, until ${since}, provider hackernews, with cursor`,
    );
  });

  it("keeps an empty Algolia page on Algolia after a fallback", async () => {
    serve({
      "/v0/user/pg.json": { status: 503 },
      "hn.algolia.com": { status: 200, body: '{"hits":[{}],"nbHits":2,"nbPages":2}' },
    });
    const args = { account: "pg", platform: "hackernews", limit: 1 };
    const dated = await invokeTool(accountPostsTool, { ...args, since });
    expect(dated.content.find((part) => part.type === "text")?.text).toContain(
      `Next: the same account, since ${since}, provider hnalgolia, with cursor "1"`,
    );
    const unbounded = await invokeTool(accountPostsTool, args);
    expect(unbounded.content.find((part) => part.type === "text")?.text).toContain(
      `Next: the same account, provider hnalgolia, with cursor "1"`,
    );
  });

  it("asks Ninjastic, Algolia and Stack Exchange for the dates", async () => {
    const seen = serve({
      "api.ninjastic.space": { status: 200, body: '{"data":{"posts":[],"total_results":0}}' },
      "hn.algolia.com": { status: 200, body: '{"hits":[],"nbHits":0,"nbPages":0}' },
      "api.stackexchange.com": { status: 200, body: '{"items":[],"has_more":false}' },
    });
    const dates = { since: "2010-01-01T00:00:00.001Z", until: "2011-01-01T00:00:00Z" };

    await getAccountPosts("satoshi", { platform: "bitcointalk", ...dates });
    await getAccountPosts("pg", { platform: "hackernews", provider: "hnalgolia", ...dates });
    await getAccountPosts("https://stackoverflow.com/users/1", dates);

    const [ninjastic, algolia, stack] = seen.map(({ url }) => new URL(url).searchParams);
    expect(ninjastic?.get("after_date")).toBe("2010-01-01T00:00:00.001Z");
    expect(ninjastic?.get("before_date")).toBe("2010-12-31T23:59:59.999Z");
    expect(algolia?.get("numericFilters")).toBe("created_at_i>=1262304001,created_at_i<1293840000");
    expect([stack?.get("fromdate"), stack?.get("todate")]).toEqual(["1262304001", "1293840000"]);
  });

  it("drops a Stack Exchange post at until, whichever way the API reads the bound", async () => {
    const post = { post_id: 1, post_type: "answer", link: "https://stackoverflow.com/a/1" };
    const items = [2, 1].map((n) => ({ ...post, post_id: n, creation_date: 1293840001 - n }));
    const body = JSON.stringify({ items: [{ ...post, creation_date: 1293840000 }, ...items] });
    serve({ "/users/1/posts": { status: 200, body } });

    const { posts } = await getAccountPosts("https://stackoverflow.com/users/1", {
      until: "2011-01-01T00:00:00Z",
    });

    expect(posts.map(({ createdAt }) => createdAt)).toEqual(["2010-12-31T23:59:59.000Z"]);
  });

  it("refuses Reddit's own feed by name and points at the archive", async () => {
    const seen = serve({});
    const options = { platform: "reddit", provider: "redditrss", since } as const;
    await expect(getAccountPosts("example", options)).rejects.toThrow("arcticshift or pullpush");

    const feed = await create("redditrss");
    const direct = feed.getAccountPosts?.({ platform: "reddit", handle: "example" }, { since });
    await expect(direct).rejects.toThrow("On Reddit, account dates need arcticshift");
    expect(seen).toEqual([]);
  });

  it.each([{ since: "yesterday" }, { until: "2026-02-30T00:00:00Z" }, { since, until: since }])(
    "refuses %j before any request",
    async (dates) => {
      const seen = serve({});

      const page = getAccountPosts("satoshi", { platform: "bitcointalk", ...dates });

      await expect(page).rejects.toBeInstanceOf(InvalidReferenceError);
      expect(seen).toEqual([]);
    },
  );
});
