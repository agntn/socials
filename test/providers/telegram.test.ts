import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getAccountPosts,
  getPost,
  InvalidReferenceError,
  NotFoundError,
  RateLimitError,
  ResponseError,
  searchPosts,
  UnsupportedOperationError,
} from "../../src/index.ts";
import { serve } from "../helpers.ts";

const POST = "https://t.me/telegram/83";
const CHANNEL = "https://t.me/telegram";
const PREVIEW = "https://t.me/s/telegram";
const WIDGET = `${POST}?embed=1&mode=tme`;
const PAGE = "telegram/preview.html";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Telegram public previews", () => {
  it("reads the widget without requesting a timeline", async () => {
    const seen = serve({ [WIDGET]: "telegram/post.html" });
    const post = await getPost(POST);
    expect(post).toMatchObject({
      platform: "telegram",
      provider: "telegram",
      author: { handle: "telegram" },
      id: "telegram/83",
      url: POST,
      createdAt: "2017-12-08T16:29:42.000Z",
    });
    expect(post.text).toContain("Bonus track. An embeddable HTML-widget");
    expect(post.text).toContain("\n\nBelow the widget");
    expect(post).not.toHaveProperty("raw");
    expect(seen.map(({ url }) => url)).toEqual([WIDGET]);
  });

  it("doesn't substitute a neighbouring message or another channel", async () => {
    serve({ "t.me/": "telegram/post.html" });
    await expect(getPost("telegram/84", { platform: "telegram" })).rejects.toThrow(ResponseError);
    await expect(getPost("https://t.me/another/83")).rejects.toThrow(ResponseError);
    await expect(getPost("https://t.me/telegram/3")).rejects.toThrow(ResponseError);
    expect((await getPost("https://t.me/Telegram/83")).id).toBe("telegram/83");
  });

  it("distinguishes a missing post from a restricted widget, throttling and transport failure", async () => {
    serve({
      [WIDGET]: [
        {
          status: 200,
          body: '<div class="tgme_widget_message_error" dir="auto">Post not found</div>',
        },
        {
          status: 200,
          body: '<div class="tgme_widget_message_error">Open Telegram to view this post</div>',
        },
        { status: 429 },
      ],
    });
    await expect(getPost(POST)).rejects.toThrow(NotFoundError);
    await expect(getPost(POST)).rejects.toThrow(/no public preview/u);
    await expect(getPost(POST)).rejects.toThrow(RateLimitError);
    await expect(getPost("https://t.me/telegram/84")).rejects.toThrow(/failed for/u);
  });

  it("returns the newest messages first and resumes inside a preview without skipping one", async () => {
    const seen = serve({ [`${PREVIEW}?before=442`]: "telegram/older.html", [PREVIEW]: PAGE });
    const page = await getAccountPosts(CHANNEL, { limit: 1, raw: true });
    expect(page.posts.map(({ id }) => id)).toEqual(["telegram/442"]);
    expect(page.posts[0]?.raw).toMatchObject({ "data-post": "telegram/442" });
    expect(page.nextCursor).toBe("442");
    const older = await getAccountPosts(CHANNEL, { cursor: page.nextCursor });
    expect(older.posts.map(({ id }) => id)).toEqual(["telegram/441", "telegram/440"]);
    expect(older.posts[0]?.text).toBe("Bot-to-Bot Communication.");
    expect(older.posts[1]?.text).toBe("");
    expect(older).not.toHaveProperty("nextCursor");
    expect(seen.map(({ url }) => url)).toEqual([PREVIEW, `${PREVIEW}?before=442`]);
  });

  it("keeps the query and channel when paging through matches", async () => {
    const url = `${PREVIEW}?q=Bot+%26+Bot`;
    const seen = serve({ [`${url}&before=442`]: "telegram/older.html", [url]: PAGE });
    const options = { platform: "telegram", author: "@telegram", raw: true } as const;
    const first = await searchPosts("Bot & Bot", { ...options, limit: 1 });
    expect(first.posts[0]).toMatchObject({
      id: "telegram/442",
      author: { handle: "telegram" },
      raw: { "data-post": "telegram/442" },
    });
    expect(first.nextCursor).toBe("442");
    const older = await searchPosts("Bot & Bot", { ...options, cursor: first.nextCursor });
    expect(older.posts.map(({ id }) => id)).toEqual(["telegram/441", "telegram/440"]);
    expect(older.nextCursor).toBeUndefined();
    expect(seen.map(({ url: request }) => request)).toEqual([url, `${url}&before=442`]);
  });

  it("only treats Telegram's explicit no-match page as an empty search", async () => {
    const empty = { status: 200, body: '<div class="tme_no_messages_found">No posts found</div>' };
    serve({
      [PREVIEW]: [
        empty,
        { status: 302, headers: { location: CHANNEL } },
        { status: 200, body: '<div class="tgme_page_action">View in Telegram</div>' },
        empty,
      ],
    });
    const search = () => searchPosts("nothing", { platform: "telegram", author: "telegram" });
    expect(await search()).toMatchObject({ posts: [] });
    await expect(search()).rejects.toThrow(/HTTP 302/u);
    await expect(search()).rejects.toThrow(ResponseError);
    await expect(getAccountPosts(CHANNEL)).rejects.toThrow(ResponseError);
  });

  it("refuses an unscoped search, bad filters and ICA before any request", async () => {
    const seen = serve({});
    const options = { platform: "telegram", author: "telegram" } as const;
    await expect(searchPosts("hi", { platform: "telegram" })).rejects.toThrow(/channel.*author/u);
    for (const author of ["t.me/telegram", "bad?query", "@@telegram", "joinchat"]) {
      await expect(searchPosts("hi", { ...options, author })).rejects.toThrow(
        InvalidReferenceError,
      );
    }
    await expect(searchPosts("  ", options)).rejects.toThrow(InvalidReferenceError);
    await expect(searchPosts("hi", { ...options, cursor: "1&q=2" })).rejects.toThrow(
      InvalidReferenceError,
    );
    await expect(searchPosts("hi", { ...options, since: "2020-01-01T00:00:00Z" })).rejects.toThrow(
      /since/u,
    );
    await expect(searchPosts("hi", { ...options, provider: "ica" })).rejects.toThrow(
      UnsupportedOperationError,
    );
    expect(seen).toEqual([]);
  });

  it("stops after one page and refuses a repeated page", async () => {
    const seen = serve({ [PREVIEW]: PAGE });
    const page = await getAccountPosts(CHANNEL);
    expect(page.nextCursor).toBe("441");
    expect(seen).toHaveLength(1);
    await expect(getAccountPosts(CHANNEL, { cursor: page.nextCursor })).rejects.toThrow(
      ResponseError,
    );
  });

  it("rejects a malformed cursor before contacting Telegram", async () => {
    const seen = serve({});
    await expect(getAccountPosts(CHANNEL, { cursor: "42&after=1" })).rejects.toThrow(
      InvalidReferenceError,
    );
    expect(seen).toEqual([]);
  });

  it("doesn't mistake redirects or landing pages for empty histories", async () => {
    const seen = serve({
      [PREVIEW]: [
        { status: 302, headers: { location: CHANNEL } },
        { status: 200, body: '<div class="tgme_page_action">View in Telegram</div>' },
      ],
    });
    await expect(getAccountPosts(CHANNEL)).rejects.toThrow(/HTTP 302/u);
    await expect(getAccountPosts(CHANNEL)).rejects.toThrow(/no public preview/u);
    expect(seen).toHaveLength(2);
  });
});
