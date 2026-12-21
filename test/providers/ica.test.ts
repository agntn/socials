import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthError,
  getAccountPosts,
  getPost,
  HTTPError,
  InvalidReferenceError,
  NotFoundError,
  RateLimitError,
  ResponseError,
} from "../../src/index.ts";
import { serve } from "../helpers.ts";

const POST = "https://t.me/telegram/83";
const CHANNEL = "https://t.me/telegram";
const WIDGET = `${POST}?embed=1&mode=tme`;
const API = "https://tg.i-c-a.su";
const POST_URL = `${API}/json/telegram?id=83&limit=1`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("i-c-a.su", () => {
  it("counts service notices toward the offset without turning them into posts", async () => {
    const notice = { _: "messageService", id: 84, date: 1512750583 };
    const message = { _: "message", id: 83, date: 1512750582, message: "Bonus track" };
    serve({
      "/json/telegram?limit=2&page=1": {
        status: 200,
        body: JSON.stringify({ count: 3, messages: [notice, message] }),
      },
      "/json/telegram?limit=2&page=2": {
        status: 200,
        body: JSON.stringify({ count: 3, messages: [{ ...message, id: 82, message: "Earlier" }] }),
      },
      "/json/telegram?id=84&limit=1": {
        status: 200,
        body: JSON.stringify({ messages: [notice] }),
      },
    });
    const page = await getAccountPosts(CHANNEL, { provider: "ica", limit: 2 });
    expect(page.posts.map(({ id }) => id)).toEqual(["telegram/83"]);
    const older = await getAccountPosts(CHANNEL, { provider: "ica", cursor: page.nextCursor });
    expect(older.posts.map(({ id }) => id)).toEqual(["telegram/82"]);
    expect(older.nextCursor).toBeUndefined();
    await expect(getPost("https://t.me/telegram/84", { provider: "ica" })).rejects.toThrow(
      NotFoundError,
    );
  });

  it("reads one post through the JSON API and flattens its HTML", async () => {
    const seen = serve({ "/json/telegram?id=83&limit=1": "telegram/rss-post.json" });
    const post = await getPost(POST, { provider: "ica" });

    expect(post).toMatchObject({
      platform: "telegram",
      provider: "ica",
      id: "telegram/83",
      url: POST,
      author: { handle: "telegram" },
      createdAt: "2017-12-08T16:29:42.000Z",
    });
    expect(post.text).toContain("Bonus track. An embeddable HTML-widget");
    expect(post.text).toContain("\n\nBelow the widget");
    expect(post.text).not.toContain("<b>");
    expect(post).not.toHaveProperty("raw");
    expect(seen.map(({ url }) => url)).toEqual([POST_URL]);
  });

  it("keeps the source message only when raw is requested", async () => {
    serve({ "/json/telegram?id=83&limit=1": "telegram/rss-post.json" });
    const post = await getPost(POST, { provider: "ica", raw: true });

    expect(post.raw).toMatchObject({ id: 83, date: 1512750582 });
  });

  it("reports a message missing from the response as not found", async () => {
    serve({ "/json/telegram?id=84&limit=1": "telegram/rss-post.json" });
    await expect(getPost("https://t.me/telegram/84", { provider: "ica" })).rejects.toThrow(
      NotFoundError,
    );
  });

  it("defaults to ten posts and caps a page at one hundred", async () => {
    const seen = serve({
      "/json/telegram?limit=10&page=1": "telegram/rss-page-1.json",
      "/json/telegram?limit=100&page=1": "telegram/rss-page-2.json",
    });

    await getAccountPosts(CHANNEL, { provider: "ica" });
    await getAccountPosts(CHANNEL, { provider: "ica", limit: 500 });

    expect(seen.map(({ url }) => url)).toEqual([
      `${API}/json/telegram?limit=10&page=1`,
      `${API}/json/telegram?limit=100&page=1`,
    ]);
  });

  it("pages an account with an opaque cursor that keeps the previous limit", async () => {
    const seen = serve({
      "/json/telegram?limit=2&page=1": "telegram/rss-page-1.json",
      "/json/telegram?limit=2&page=2": "telegram/rss-page-2.json",
    });

    const first = await getAccountPosts(CHANNEL, { provider: "ica", limit: 2 });
    expect(first.posts.map(({ id }) => id)).toEqual(["telegram/460", "telegram/459"]);
    expect(first.total).toBe(430);
    expect(first.posts[0]?.link).toBe("https://telegram.org/blog/welcome-messages-buttons-TG-13");
    expect(first.posts[0]?.media).toBeUndefined();
    expect(first.posts[1]?.media).toEqual([{ type: "video", url: `${API}/media/telegram/459` }]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await getAccountPosts(CHANNEL, {
      provider: "ica",
      cursor: first.nextCursor,
    });
    expect(second.posts.map(({ id }) => id)).toEqual(["telegram/458", "telegram/457"]);
    expect(second.total).toBe(430);
    expect(second.posts[0]?.media).toEqual([{ type: "photo", url: `${API}/media/telegram/458` }]);

    expect(seen.map(({ url }) => url)).toEqual([
      `${API}/json/telegram?limit=2&page=1`,
      `${API}/json/telegram?limit=2&page=2`,
    ]);
  });

  it("stops on a full final page and refuses to shift the offset", async () => {
    const seen = serve({
      "/json/telegram?limit=1&page=1": "telegram/rss-post.json",
      "/json/telegram?limit=1&page=2": {
        status: 200,
        body: JSON.stringify({ count: 2, messages: [{ id: 82, date: 1512750522, message: "" }] }),
      },
    });
    const provider = "ica";
    const { nextCursor: cursor } = await getAccountPosts(CHANNEL, { provider, limit: 1 });
    await expect(getAccountPosts(CHANNEL, { provider, cursor, limit: 2 })).rejects.toThrow(
      InvalidReferenceError,
    );
    const last = await getAccountPosts(CHANNEL, { provider, cursor });
    expect(last.posts[0]?.text).toBe("");
    expect(last.nextCursor).toBeUndefined();
    expect(seen).toHaveLength(2);
  });

  it("rejects a malformed cursor before contacting the service", async () => {
    const seen = serve({});
    await expect(
      getAccountPosts(CHANNEL, { provider: "ica", cursor: "not-a-cursor" }),
    ).rejects.toThrow(InvalidReferenceError);
    expect(seen).toEqual([]);
  });

  it("rejects an invalid channel before contacting the service", async () => {
    const seen = serve({});
    for (const channel of ["../private", "bad channel", "bad__channel", "joinchat", "sampleBot"]) {
      await expect(
        getAccountPosts(channel, { platform: "telegram", provider: "ica" }),
      ).rejects.toThrow(InvalidReferenceError);
    }
    expect(seen).toEqual([]);
  });

  it("maps throttling and a ban to rate limiting, but keeps other refusals as auth errors", async () => {
    serve({
      "/json/telegram?id=83&limit=1": [
        { status: 429, headers: { "retry-after": "60" } },
        {
          status: 403,
          headers: { "Cache-Status": "TelegramRSS; fwd=bypass; detail=ban" },
          body: "Access blocked",
        },
        { status: 403, body: "Private channel" },
      ],
    });

    const throttled = await getPost(POST, { provider: "ica" }).catch((error: unknown) => error);
    expect(throttled).toBeInstanceOf(RateLimitError);
    expect(throttled).toMatchObject({ retryAfter: 60 });
    await expect(getPost(POST, { provider: "ica" })).rejects.toThrow(RateLimitError);
    await expect(getPost(POST, { provider: "ica" })).rejects.toThrow(AuthError);
  });

  it("rejects a body that isn't the JSON API's format", async () => {
    serve({
      "/json/telegram?id=83&limit=1": [
        { status: 200, body: "<html>Access blocked</html>" },
        { status: 200, body: '{"messages":"not a list"}' },
      ],
    });
    await expect(getPost(POST, { provider: "ica" })).rejects.toThrow(ResponseError);
    await expect(getPost(POST, { provider: "ica" })).rejects.toThrow(ResponseError);
  });

  it("keeps a failed preview between the caller and Telegram", async () => {
    const seen = serve({ [WIDGET]: { status: 503 } });
    await expect(getPost(POST)).rejects.toThrow(HTTPError);
    expect(seen.map(({ url }) => url)).toEqual([WIDGET]);
  });

  it("doesn't fall back to the automatic source when pinned explicitly", async () => {
    const seen = serve({
      [POST_URL]: { status: 503 },
      "t.me/telegram/83?embed=1&mode=tme": "telegram/post.html",
    });
    await expect(getPost(POST, { provider: "ica" })).rejects.toThrow(HTTPError);
    expect(seen.map(({ url }) => url)).toEqual([POST_URL]);
  });

  it.each([
    ["gif", "video/mp4", "documentAttributeAnimated"],
    ["video", "video/mp4", "documentAttributeVideo"],
    ["link", "application/pdf", "documentAttributeFilename"],
    ["link", "audio/ogg", "documentAttributeAudio"],
  ])("returns a %s URL for %s without downloading the file", async (type, mime, attribute) => {
    const media = {
      _: "messageMediaDocument",
      document: { mime_type: mime, attributes: [{ _: attribute }] },
    };
    const seen = serve({
      "tg.mirror.test/json/telegram?id=83&limit=1": {
        status: 200,
        body: JSON.stringify({ messages: [{ id: 83, date: 1512750582, message: "", media }] }),
      },
    });
    const result = await getPost(POST, {
      provider: "ica",
      config: { baseURL: "https://tg.mirror.test/" },
    });
    expect(result.text).toBe("");
    expect(result.media).toEqual([{ type, url: "https://tg.mirror.test/media/telegram/83" }]);
    expect(seen.map(({ url }) => url)).toEqual([
      "https://tg.mirror.test/json/telegram?id=83&limit=1",
    ]);
  });
});
