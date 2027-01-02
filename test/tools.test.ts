import { invokeTool, ToolInputError } from "@agntn/tools";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { listProviders, platforms } from "../src/index.ts";
import {
  accountPostsTool,
  postGetTool,
  postSearchTool,
  providersTool,
  socialsTools,
  threadGetTool,
} from "../src/tools.ts";
import { fixture, serve } from "./helpers.ts";

// oxlint-disable-next-line no-control-regex -- These are the bytes the test looks for.
const CONTROL_BYTES = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202E\u2028]/u;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function text(tool: (typeof socialsTools)[number], args: unknown): Promise<string> {
  const result = await invokeTool(tool, args);
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("the socials tools", () => {
  it("only offers search on platforms with a search source", () => {
    const schema = postSearchTool.input.properties.platform as { enum?: readonly string[] };

    const sources = listProviders().filter(({ capabilities }) => capabilities.includes("search"));
    expect(schema.enum).toEqual(
      platforms.filter((key) => sources.some((source) => source.platforms.includes(key))),
    );
  });

  it("distinguishes an optional source from an automatic fallback", async () => {
    const listing = await text(providersTool, { platform: "telegram" });
    expect(listing).toMatch(/^ica .*by name only/mu);
    expect(listing).not.toMatch(/^telegram .*by name only/mu);
  });

  it("names the source for the next page even when this one has only a service notice", async () => {
    serve({
      "/json/telegram?limit=1&page=1": {
        status: 200,
        body: '{"count":2,"messages":[{"_":"messageService","id":84,"date":1512750583}]}',
      },
    });
    const output = await text(accountPostsTool, {
      account: "https://t.me/telegram",
      provider: "ica",
      limit: 1,
    });
    expect(output).toContain("Next: the same account, provider ica, with cursor");
  });

  it("shows a media URL alongside the Telegram caption", async () => {
    serve({ "/json/telegram?limit=2&page=1": "telegram/rss-page-1.json" });
    const output = await text(accountPostsTool, {
      account: "https://t.me/telegram",
      provider: "ica",
      limit: 2,
    });
    expect(output).toContain("Signed Gifts.");
    expect(output).toContain("Media: video https://tg.i-c-a.su/media/telegram/459");
  });

  it("shows how to continue a Telegram channel search", async () => {
    serve({ "/s/telegram?q=Bot": "telegram/preview.html" });
    const output = await text(postSearchTool, {
      platform: "telegram",
      author: "telegram",
      query: "Bot",
    });
    expect(output).toContain("https://t.me/telegram/441");
    expect(output).toContain(
      'Next: the same query, filters and sort order, provider telegram, with cursor "441"',
    );
  });

  it("reads a public Telegram widget without an export", async () => {
    serve({ "/telegram/83?embed=1&mode=tme": "telegram/post.html" });
    const output = await text(postGetTool, { post: "telegram/83", platform: "telegram" });
    expect(output).toContain("https://t.me/telegram/83");
    expect(output).toContain("Bonus track.");
  });

  it("carries the Reddit kind and cursor through the next tool call", async () => {
    const author = "example_author";
    const rows = ["b", "a"].map((id) => ({
      author,
      id,
      created_utc: 30,
      link_id: "t3_a",
      body: `Comment ${id}`,
    }));
    serve({
      "/api/comments/search": { status: 200, body: JSON.stringify({ data: rows }) },
      "/api/posts/search": { status: 200, body: '{"data":[]}' },
    });
    const args = {
      account: author,
      platform: "reddit",
      kind: "both",
      limit: 1,
      since: "1970-01-01T00:00:20Z",
      until: "1970-01-01T00:00:40Z",
    };
    const first = await text(accountPostsTool, args);
    expect(first).toContain("Comment a");
    const cursor =
      /Next: the same account, kind both, since 1970-01-01T00:00:20Z, until 1970-01-01T00:00:40Z, provider arcticshift, with cursor "([^"]+)"/u.exec(
        first,
      )?.[1];
    const next = await text(accountPostsTool, { ...args, provider: "arcticshift", cursor });
    expect(next).toContain("Comment b");
    expect(next).toContain("End of list.");
  });

  it("names PullPush in the search continuation after an archive outage", async () => {
    const data = ["a", "b"].map((id, index) => ({
      id,
      author: "example",
      link_id: "t3_c",
      body: `News ${id}`,
      created_utc: 1700000000 - index,
    }));
    serve({
      "/api/comments/search": { status: 500 },
      "/reddit/search/comment": { status: 200, body: JSON.stringify({ data }) },
    });
    const output = await text(postSearchTool, {
      platform: "reddit",
      query: "News",
      author: "example",
      kind: "comments",
      limit: 1,
    });
    expect(output).toContain("News a");
    expect(output).toContain(
      'Next: the same query, filters and sort order, provider pullpush, with cursor "pp:',
    );
  });

  it("shows replies written by the requested X handle only on request", async () => {
    const results = [{ id: "2", author: { screen_name: "Jack" }, replying_to: { status: "1" } }];
    serve({ "/statuses": { status: 200, body: JSON.stringify({ results }) } });
    const args = { account: "jack", platform: "x" };

    expect(await text(accountPostsTool, args)).not.toContain("reply to 1");
    expect(await text(accountPostsTool, { ...args, includeReplies: true })).toContain("reply to 1");
  });

  it("keeps the original author next to the account that reposted on X", async () => {
    serve({ "/2/profile/jack/statuses": "fxtwitter/statuses.json" });

    const answer = await text(accountPostsTool, { account: "jack", platform: "x" });

    expect(answer).toMatch(/^@alistairmcleay .* · reposted by @jack · /mu);
  });

  it("identifies a repost by id when the handle is missing", async () => {
    const author = { id: "34", screen_name: "other" };
    const results = [{ id: "4", author, reposted_by: { id: "12" } }];
    serve({ "/statuses": { status: 200, body: JSON.stringify({ results }) } });

    const answer = await text(accountPostsTool, { account: "id:12", platform: "x" });

    expect(answer).toContain("@other id 34 · reposted by id 12 ·");
  });

  it("writes a post with every fact a follow-up call needs", async () => {
    serve({ "/2/status/": "fxtwitter/status.json" });

    const answer = await text(postGetTool, {
      post: "https://x.com/elonmusk/status/1585341984679469056",
    });

    expect(answer.split("\n").slice(0, 2)).toEqual([
      "@elonmusk (Elon Musk) id 44196397 · 2022-10-26T18:45:58.000Z · x via fxtwitter",
      "https://x.com/elonmusk/status/1585341984679469056",
    ]);
    expect(answer).toMatch(
      /^id 1585341984679469056 · \d+ replies · \d+ reposts · \d+ likes · \d+ quotes/mu,
    );
    expect(answer).toMatch(/^Media: video https:\/\/video\.twimg\.com\//mu);
    expect(answer.endsWith("\n\nEntering Twitter HQ – let that sink in!")).toBe(true);
  });

  it("warns when X sends the note's id but keeps the rest of the text", async () => {
    const preview = "First part https://t.co/example";
    const body = JSON.stringify({
      __typename: "Tweet",
      id_str: "20",
      user: { screen_name: "example" },
      text: preview,
      note_tweet: { id: "123" },
    });
    serve({ "tweet-result": { status: 200, body } });

    const result = await invokeTool(postGetTool, {
      post: "20",
      platform: "x",
      provider: "syndication",
    });

    expect(result.details).toMatchObject({ result: { text: preview, isPreview: true } });
    expect(result.content.find((part) => part.type === "text")?.text).toContain("preview only");
  });

  it("puts the structured result under `result`, where the AI SDK adapter can't collide with it", async () => {
    serve({ "/2/status/": "fxtwitter/status.json" });

    const result = await invokeTool(postGetTool, {
      post: "1585341984679469056",
      platform: "x",
      provider: "fxtwitter",
    });

    expect(Object.keys(result.details as object)).toEqual(["result"]);
    expect(result.details).toMatchObject({
      result: { id: "1585341984679469056", provider: "fxtwitter" },
    });
  });

  it("warns when the middle of a numbered X thread comes back alone", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "2/3" };
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify({ status }) } });

    const answer = await text(threadGetTool, { platform: "x", thread: "20" });

    expect(answer).toContain("Numbering suggests 3 parts. On this page: 2.");
  });

  it("ends a slice with the call that fetches the next one", async () => {
    serve({ "topic=5218972": "bitcointalk/topic.html" });

    const answer = await text(threadGetTool, {
      thread: "https://bitcointalk.org/index.php?topic=5218972.0",
    });

    expect(
      answer.startsWith(
        "Thread 5218972: == Bitcoin challenge transaction: ~1000 BTC total bounty to solvers! ==UPDATED==\n",
      ),
    ).toBe(true);
    expect(answer).toContain(
      "\n\n---\n\nRoot post\n@zielar id 1020539 · 2020-01-19T19:08:13.000Z · bitcointalk via bitcointalk\n",
    );
    expect(answer).toContain("\n\n---\n\n19 posts\n\n---\n\n");
    expect(answer.endsWith('Next: the same thread, provider bitcointalk, with cursor "20"')).toBe(
      true,
    );
  });

  it("says so when a list is complete", async () => {
    serve({ "/api/graphql": "stackernews/item.json" });

    const answer = await text(threadGetTool, { thread: "https://stacker.news/items/1" });

    expect(answer.endsWith("End of list.")).toBe(true);
  });

  it("sends the same Reddit window to the feed and both search endpoints", async () => {
    const seen = serve({ "/api/": { status: 200, body: '{"data":[]}' } });
    const args = {
      platform: "reddit",
      since: "2010-01-01T00:00:00Z",
      until: "2010-01-01T00:00:01Z",
    };
    await text(accountPostsTool, { ...args, account: "example_author" });
    await text(postSearchTool, { ...args, kind: "both", community: "example", query: "test" });
    const params = seen.map(({ url }) => Object.fromEntries(new URL(url).searchParams));
    const bounds = { after: "1262303999", before: "1262304001" };
    expect(params).toMatchObject([
      { ...bounds, author: "example_author" },
      { ...bounds, subreddit: "example", query: "test" },
      { ...bounds, subreddit: "example", body: "test" },
    ]);
  });

  it("sends a Discourse search only to the selected forum", async () => {
    const host = "forum.arbitrum.foundation";
    const seen = serve({
      "/search.json": {
        status: 200,
        body: '{"posts":[],"grouped_search_result":{"more_posts":false}}',
      },
    });
    const args = { query: "governance", platform: "discourse", host };
    await text(postSearchTool, args);
    expect(seen.map(({ url }) => new URL(url).hostname)).toEqual([host]);
    await expect(text(postSearchTool, { ...args, host: "example.org" })).rejects.toThrow(
      /Choose a Discourse forum/u,
    );
    await expect(text(postSearchTool, { ...args, platform: "reddit" })).rejects.toThrow(
      /Discourse/u,
    );
    expect(seen).toHaveLength(1);
  });

  it("shows the Stack Exchange quota and names the site in the search", async () => {
    const seen = serve({ "/search/advanced?": "stackexchange/search.json" });
    const answer = await text(postSearchTool, {
      query: "taproot script path",
      platform: "stackexchange",
      host: "bitcoin.stackexchange.com",
    });
    expect(seen).toHaveLength(1);
    expect(answer).toMatch(/^2 posts · \d+ of 300 requests left\n/u);
    expect(answer).toContain('provider stackexchange, with cursor "2/30"');
  });

  it("passes the Bitcointalk search window to the archive", async () => {
    const seen = serve({ "/posts?": { status: 200, body: '{"data":{"posts":[]}}' } });
    await text(postSearchTool, {
      platform: "bitcointalk",
      query: "test",
      author: "example_author",
      oldestFirst: true,
      since: "2010-01-01T00:00:00Z",
      until: "2010-01-01T00:00:01Z",
    });
    expect(Object.fromEntries(new URL(seen[0]!.url).searchParams)).toMatchObject({
      author: "example_author",
      order: "ASC",
      after_date: "2010-01-01T00:00:00.000Z",
      before_date: "2010-01-01T00:00:00.999Z",
    });
  });

  it.each([
    { name: "a bidi override", query: "te\u202Est" },
    { name: "511 escaped characters", query: "\u0001".repeat(511) + "x" },
  ])("accepts its printed Bitcointalk cursor when the query contains $name", async ({ query }) => {
    const posts = [1, 2].map((id) => ({
      post_id: id,
      topic_id: 42,
      date: "2010-01-01T00:00:00Z",
      content: `match ${id}`,
    }));
    serve({ "/posts?": { status: 200, body: JSON.stringify({ data: { posts } }) } });
    const args = { platform: "bitcointalk", query, oldestFirst: true, limit: 1 };
    const first = await text(postSearchTool, args);
    expect(first).not.toMatch(CONTROL_BYTES);
    const cursor: unknown = JSON.parse(first.split("with cursor ").at(-1)!);
    const second = await text(postSearchTool, { ...args, cursor });
    expect(second).toContain("match 2");
    expect(second).not.toContain("match 1");
  });

  it("says which search options to keep with a cursor", async () => {
    serve({ "/posts?": "ninjastic/search.json" });
    const answer = await text(postSearchTool, {
      platform: "bitcointalk",
      query: "puzzle",
      oldestFirst: true,
      limit: 1,
    });
    expect(answer).toContain(
      "Next: the same query, filters and sort order, provider ninjastic, with cursor",
    );
  });

  it("cuts a long post in a list and counts what is missing", async () => {
    serve({ "/api/graphql": "stackernews/search.json" });
    const long = "PART I: ".padEnd(5000, "x");
    const body = JSON.parse(new TextDecoder().decode(fixture("stackernews/search.json"))) as {
      data: { search: { items: Array<{ text: string }> } };
    };
    body.data.search.items[0]!.text = long;
    serve({ "/api/graphql": { status: 200, body: JSON.stringify(body) } });

    const answer = await text(postSearchTool, { query: "bitcoin puzzle", platform: "stackernews" });

    expect(answer).toContain(`${"x".repeat(100)}\n[cut, 3500 more characters]`);
  });

  /** OMP sends `""` and `0` for optional fields the model left out. */
  it("reads a host's empty placeholders as absent", async () => {
    const seen = serve({ "/2/status/": "fxtwitter/status.json" });

    await invokeTool(threadGetTool, {
      thread: "https://x.com/jack/status/20",
      provider: "",
      cursor: "",
      newestFirst: false,
    }).catch(() => undefined);
    await postGetTool.execute(
      {
        post: "https://x.com/elonmusk/status/1585341984679469056",
        platform: "" as never,
        provider: "",
      },
      {},
    );

    expect(seen.at(-1)?.url).toBe("https://api.fxtwitter.com/2/status/1585341984679469056");
  });

  it("strips terminal control sequences out of what a stranger posted", async () => {
    const hostile = {
      status: {
        id: "20",
        url: "https://x.com/jack/status/20",
        text: "line one\n\u001B]0;owned\u0007line \u001B[31mtwo\u202E\u2028three",
        author: { screen_name: "jack", name: "j\u001B[2Jack" },
      },
    };
    serve({ "/2/status/": { status: 200, body: JSON.stringify(hostile) } });

    const result = await invokeTool(postGetTool, {
      post: "20",
      platform: "x",
      provider: "fxtwitter",
    });
    const answer = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");

    expect(answer).not.toMatch(CONTROL_BYTES);
    expect(answer).toContain("line one\nline two");
    expect((result.details as { result: { text: string } }).result.text).toBe(hostile.status.text);
  });

  it("refuses arguments outside the schema before any request", async () => {
    const seen = serve({});

    await expect(invokeTool(postSearchTool, { query: "x", platform: "mastodon" })).rejects.toThrow(
      ToolInputError,
    );
    await expect(invokeTool(postGetTool, { post: "20", platfrom: "x" })).rejects.toThrow(
      ToolInputError,
    );
    await expect(
      invokeTool(threadGetTool, { thread: "1", platform: "x", limit: 101 }),
    ).rejects.toThrow(ToolInputError);
    expect(seen).toEqual([]);
  });

  it("distinguishes network reads from local reads", () => {
    expect(socialsTools.map((tool) => [tool.name, tool.effect, tool.openWorld ?? false])).toEqual([
      ["socials_post_get", "read", true],
      ["socials_thread_get", "read", true],
      ["socials_account_get", "read", true],
      ["socials_account_posts", "read", true],
      ["socials_post_search", "read", true],
      ["socials_providers", "read", false],
      ["socials_telegram_messages", "read", false],
    ]);
  });
});
