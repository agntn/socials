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
  ResponseError,
  searchPosts,
  SearchUnavailableError,
  SocialsError,
} from "../../src/index.ts";
import { serve } from "../helpers.ts";

/* What a timeline or search answers when it fails, and when the account is missing (2026-11-27). */
const TIMELINE_404 = '{"code":404,"results":[],"cursor":{"top":null,"bottom":null}}';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("X Articles", () => {
  it("reads the article even when the post has nothing to say", async () => {
    const article = {
      title: "Lunch",
      content: { blocks: [{ type: "unstyled", text: "Soup today." }] },
    };
    const body = JSON.stringify({ status: { id: "20", text: "", article } });
    serve({ "/2/status/20": { status: 200, body } });
    const post = await getPost("20", { platform: "x", provider: "fxtwitter" });
    expect(post).toMatchObject({ title: "Lunch", text: "Soup today." });
    expect(post).not.toHaveProperty("isPreview");
  });

  it("keeps the introduction, resolves links by key and collects each photo once", async () => {
    const cover = { media_info: { original_img_url: "https://example.com/cover.jpg" } };
    const article = {
      cover_media: cover,
      media_entities: [cover, { media_info: { original_img_url: "https://example.com/menu.jpg" } }],
      content: {
        blocks: [
          { type: "header-two", text: "Menu" },
          { type: "unordered-list-item", text: "Soup" },
          { type: "ordered-list-item", text: "Pick" },
          { type: "ordered-list-item", text: "Order" },
          { type: "atomic", text: " ", entityRanges: [{ key: 8 }] },
          {
            type: "unstyled",
            text: "𝕏 menu now",
            entityRanges: [{ key: 0, offset: 2, length: 4 }],
          },
        ],
        entityMap: [
          { key: "8", value: { type: "MARKDOWN", data: { markdown: "```sh\norder\n```" } } },
          { key: "0", value: { type: "LINK", data: { url: "https://example.com" } } },
        ],
      },
    };
    const media = { all: [{ type: "video", url: "https://example.com/video" }] };
    const body = JSON.stringify({ status: { id: "20", text: "Lunch!", article, media } });
    serve({ "/2/status/20": { status: 200, body } });
    const post = await getPost("20", { platform: "x", provider: "fxtwitter" });
    expect(post.text).toBe(
      "Lunch!\n\n## Menu\n- Soup\n1. Pick\n2. Order\n```sh\norder\n```\n𝕏 menu (https://example.com) now",
    );
    expect(post.media).toEqual([
      { type: "video", url: "https://example.com/video" },
      { type: "photo", url: "https://example.com/cover.jpg" },
      { type: "photo", url: "https://example.com/menu.jpg" },
    ]);
  });

  it("keeps a bare link above the full article on a timeline", async () => {
    const text = "https://x.com/i/article/42";
    const article = { content: { blocks: [{ text: "Soup today." }] } };
    const author = { screen_name: "writer" };
    const body = JSON.stringify({ results: [{ id: "20", text, article, author }] });
    serve({ "/2/profile/writer/statuses": { status: 200, body } });
    const page = await getAccountPosts("@writer", { platform: "x", provider: "fxtwitter" });
    expect(page.posts[0]?.text).toBe(`${text}\n\nSoup today.`);
    expect(page.posts[0]?.isPreview).toBeUndefined();
  });

  it("labels the VxTwitter excerpt without dropping the article link", async () => {
    const text = "http://x.com/i/article/42";
    const article = { title: "Lunch", preview_text: "Soup", image: "https://example.com/cover" };
    const body = JSON.stringify({ tweetID: "20", text, article });
    serve({ "/i/status/20": { status: 200, body } });
    expect(await getPost("20", { platform: "x", provider: "vxtwitter" })).toMatchObject({
      title: "Lunch",
      text: `${text}\n\nSoup`,
      isPreview: true,
      media: [{ type: "photo", url: article.image }],
    });
  });

  it.each([
    ["https://x.com/i/article/42?s=1", true],
    ["See https://x.com/i/article/42", undefined],
    ["https://x.com/i/article/42more", undefined],
  ])("recognizes a standalone article link: %s", async (text, preview) => {
    const body = JSON.stringify({ __typename: "Tweet", id_str: "20", text });
    serve({ "tweet-result": { status: 200, body } });
    const post = await getPost("20", { platform: "x", provider: "syndication" });
    expect(post.isPreview).toBe(preview);
    expect(post.text).toBe(text);
  });

  it("places an article photo at the referenced block by media id", async () => {
    const url = "https://example.com/soup.jpg";
    const article = {
      media_entities: [{ media_id: "72", media_info: { original_img_url: url } }],
      content: {
        blocks: [
          { text: "Menu" },
          { type: "atomic", text: " ", entityRanges: [{ key: 5 }] },
          { text: "Soup" },
        ],
        entityMap: [
          { key: "5", value: { type: "MEDIA", data: { mediaItems: [{ mediaId: "72" }] } } },
        ],
      },
    };
    const body = JSON.stringify({ status: { id: "20", article } });
    serve({ "/2/status/20": { status: 200, body } });
    const post = await getPost("20", { platform: "x", provider: "fxtwitter" });
    expect(post.text).toBe(`Menu\n${url}\nSoup`);
    expect(post.media).toEqual([{ type: "photo", url }]);
  });

  it("ignores fractions in an article when counting thread parts", async () => {
    const article = { content: { blocks: [{ text: "1/8 cup of milk" }] } };
    const status = { id: "20", article, text: "" };
    const body = JSON.stringify({ status });
    serve({ "/2/conversation/20": { status: 200, body } });
    const thread = await getThread("20", { platform: "x", provider: "fxtwitter" });
    expect(thread.root?.text).toBe("1/8 cup of milk");
    expect(thread.incomplete).toBeUndefined();
  });

  it.each(["https://t.co/menu", "See https://t.co/menu"])(
    "checks the expanded target of %s",
    async (text) => {
      const urls = [{ url: "https://t.co/menu", expanded_url: "https://x.com/i/article/42" }];
      const body = JSON.stringify({ __typename: "Tweet", id_str: "20", text, entities: { urls } });
      serve({ "tweet-result": { status: 200, body } });
      const post = await getPost("20", { platform: "x", provider: "syndication" });
      expect(post.isPreview).toBe(text === urls[0]?.url ? true : undefined);
      expect(post.text).toBe(text);
    },
  );

  it("keeps the original post when article blocks are missing", async () => {
    const article = { content: { blocks: [null, { text: "" }] } };
    const body = JSON.stringify({ status: { id: "20", text: "Lunch!", article } });
    serve({ "/2/status/20": { status: 200, body } });
    const post = await getPost("20", { platform: "x", provider: "fxtwitter" });
    expect(post.text).toBe("Lunch!");
    expect(post.isPreview).toBe(true);
  });
});

describe("fxtwitter", () => {
  it("maps a status with its counts and media", async () => {
    const seen = serve({ "/2/status/1585341984679469056": "fxtwitter/status.json" });

    const post = await getPost("https://x.com/elonmusk/status/1585341984679469056", {
      provider: "fxtwitter",
    });

    expect(seen[0]?.url).toBe("https://api.fxtwitter.com/2/status/1585341984679469056");
    expect(post).toMatchObject({
      platform: "x",
      provider: "fxtwitter",
      id: "1585341984679469056",
      url: "https://x.com/elonmusk/status/1585341984679469056",
      author: { handle: "elonmusk", id: "44196397", name: "Elon Musk" },
      text: "Entering Twitter HQ – let that sink in!",
      createdAt: "2022-10-26T18:45:58.000Z",
    });
    expect(post.media?.[0]).toMatchObject({ type: "video" });
    expect(post.likes).toBeGreaterThan(1_000_000);
    expect(post).not.toHaveProperty("raw");
  });

  it("keeps the source record only on request", async () => {
    serve({ "/2/status/": "fxtwitter/status.json" });

    const post = await getPost("1585341984679469056", {
      platform: "x",
      provider: "fxtwitter",
      raw: true,
    });

    expect(post.raw).toMatchObject({ id: "1585341984679469056", type: "status" });
  });

  it("returns the chain up to a reply and the replies under it", async () => {
    const seen = serve({ "/2/conversation/2084746558822654078": "fxtwitter/conversation.json" });

    const thread = await getThread("https://x.com/LazyChillZone/status/2084746558822654078", {
      provider: "fxtwitter",
    });

    expect(seen[0]?.url).toBe("https://api.fxtwitter.com/2/conversation/2084746558822654078");
    expect(thread).toMatchObject({
      id: "2084746558822654078",
      url: "https://x.com/LazyChillZone/status/2084746558822654078",
      root: { id: "2084735816346018131", author: { handle: "KobeissiLetter" } },
    });
    expect(thread.posts.map((post) => [post.author.handle, post.replyToId])).toEqual([
      ["LazyChillZone", "2084735816346018131"],
      ["tizianocprea", "2084746558822654078"],
      ["Is_it_1984", "2084746558822654078"],
      ["sh4ckl3f0rd", "2084746558822654078"],
      ["GN", "2084746558822654078"],
    ]);
    expect(thread.nextCursor).toMatch(/^DAAK/u);
  });

  it("pages replies with the cursor and stops on the empty page", async () => {
    const seen = serve({ "/2/conversation/": "fxtwitter/conversation-end.json" });

    const thread = await getThread("2084746558822654078", {
      platform: "x",
      provider: "fxtwitter",
      cursor: "DAAK+/=",
    });

    expect(seen[0]?.url).toBe(
      "https://api.fxtwitter.com/2/conversation/2084746558822654078?cursor=DAAK%2B%2F%3D",
    );
    expect(thread).toMatchObject({ id: "2084746558822654078", posts: [] });
    expect(thread).not.toHaveProperty("root");
    expect(thread).not.toHaveProperty("nextCursor");
  });

  it("ranks replies by time with newestFirst", async () => {
    const seen = serve({ "/2/conversation/": "fxtwitter/conversation.json" });

    await getThread("2084746558822654078", { platform: "x", newestFirst: true });

    expect(seen[0]?.url).toBe(
      "https://api.fxtwitter.com/2/conversation/2084746558822654078?ranking_mode=recency",
    );
  });

  it("counts distinct parts of the longest series without mixing authors", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "1/2" };
    const replies = [
      { ...status, id: "21", text: "Last (3/3)" },
      { ...status, id: "22", author: { screen_name: "Writer" }, text: "2/3: middle" },
      { ...status, id: "23", text: "3/3 again" },
      { id: "24", author: { screen_name: "reader" }, text: "1/3" },
    ];
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify({ status, replies }) } });

    const thread = await getThread("20", { platform: "x" });

    expect(thread.incomplete).toEqual({ expected: 3, seen: [2, 3] });
    expect(thread.posts.map((post) => post.id)).toEqual(["21", "22", "23", "24"]);
  });

  it("counts the root once and only on the first page", async () => {
    const status = { id: "20", author: { screen_name: "writer" }, text: "1/2" };
    const replies = [{ ...status, id: "21", text: "2/2" }];
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify({ status, replies }) } });

    const first = await getThread("20", { platform: "x" });
    const next = await getThread("20", { platform: "x", cursor: "next" });

    expect(first).not.toHaveProperty("incomplete");
    expect(next.incomplete).toEqual({ expected: 2, seen: [2] });
  });

  it("keeps the root's numbering when the requested reply is by someone else", async () => {
    const root = { id: "19", author: { screen_name: "writer" }, text: "1/3 Start" };
    const status = { id: "20", author: { screen_name: "reader" }, text: "Thanks" };
    const body = JSON.stringify({ status, thread: [root, status] });
    serve({ "/2/conversation/20": { status: 200, body } });

    const thread = await getThread("20", { platform: "x" });

    expect(thread.incomplete).toEqual({ expected: 3, seen: [1] });
  });

  it.each([
    "3/4 cup of milk (2/5)",
    "(2/5) 3/4 cup of milk",
    "7/8 cup of milk [2/5]",
    "3/4 cup of milk. 2/5: Stir well",
    "2/5 Add milk (3/4 cup)",
  ])("takes the part number from the thread marker in %s", async (text) => {
    const status = { id: "20", author: { screen_name: "writer" }, text };
    const body = JSON.stringify({ status });
    serve({ "/2/conversation/20": { status: 200, body } });

    const thread = await getThread("20", { platform: "x", provider: "fxtwitter" });

    expect(thread.incomplete).toEqual({ expected: 5, seen: [2] });
  });

  it("skips a fraction in prose without losing the trailing marker", async () => {
    const status = { id: "20", text: "It took 1/2 an hour" };
    const replies = [{ id: "21", text: "Another 1/2 hour later 2/3" }];
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify({ status, replies }) } });

    const thread = await getThread("20", { platform: "x" });

    expect(thread.incomplete).toEqual({ expected: 3, seen: [2] });
  });

  it("ignores dates, links, impossible part numbers and fractions in prose", async () => {
    const status = {
      id: "20",
      text: "12/24/2026 https://example.org/2/3 0/3 4/3 took 1/2 an hour",
    };
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify({ status }) } });

    expect(await getThread("20", { platform: "x" })).not.toHaveProperty("incomplete");
  });

  it("skips the placeholder of a deleted reply", async () => {
    const status = {
      id: "20",
      url: "https://x.com/jack/status/20",
      author: { screen_name: "jack" },
    };
    const reply = {
      ...status,
      id: "21",
      url: "https://x.com/biz/status/21",
      replying_to: { status: "20" },
    };
    const body = {
      code: 200,
      status,
      thread: [status],
      replies: [{ type: "tombstone", reason: "deleted", message: "This post was deleted" }, reply],
      cursor: { bottom: "next" },
    };
    serve({ "/2/conversation/20": { status: 200, body: JSON.stringify(body) } });

    const thread = await getThread("20", { platform: "x", provider: "fxtwitter" });

    expect(thread.posts.map((post) => post.id)).toEqual(["21"]);
    expect(thread.nextCursor).toBe("next");
  });

  it("maps a profile", async () => {
    serve({ "/2/profile/jack": "fxtwitter/profile.json" });

    expect(await getAccount("@jack", { platform: "x", provider: "fxtwitter" })).toMatchObject({
      handle: "jack",
      id: "12",
      url: "https://x.com/jack",
      description: "no state is the best state",
      createdAt: "2006-03-21T20:50:14.000Z",
      following: 3,
      verified: true,
    });
  });

  it("pages a timeline with the bottom cursor", async () => {
    const seen = serve({ "/2/profile/jack/statuses": "fxtwitter/statuses.json" });

    const page = await getAccountPosts("jack", { platform: "x", cursor: "abc" });

    expect(seen[0]?.url).toBe(
      "https://api.fxtwitter.com/2/profile/jack/statuses?with_replies=true&cursor=abc",
    );
    expect(page.posts).toHaveLength(3);
    expect(page.nextCursor).toMatch(/^DAAH/u);
  });

  it("pages by exact account id without looking up a handle", async () => {
    const id = "1356332745895587841";
    const results = [
      { id: "1", author: { id } },
      { id: "2", author: { id: "1356332745895587842" } },
    ];
    const body = JSON.stringify({ results, cursor: { bottom: "older" } });
    const seen = serve({ [`/2/profile/id:${id}/statuses`]: { status: 200, body } });

    const page = await getAccountPosts({ platform: "x", id }, { cursor: "abc" });

    expect(page.posts.map((post) => post.id)).toEqual(["1"]);
    expect(page.nextCursor).toBe("older");
    expect(seen.map(({ url }) => url)).toEqual([
      `https://api.fxtwitter.com/2/profile/id:${id}/statuses?with_replies=true&cursor=abc`,
    ]);
  });

  it("keeps a numeric handle distinct from an empty timeline by id", async () => {
    const empty = { status: 200, body: '{"code":200,"results":[]}' };
    const seen = serve({ "/2/profile/12/statuses": empty, "/2/profile/id:12/statuses": empty });

    await getAccountPosts("12", { platform: "x" });
    expect(await getAccountPosts("id:12", { platform: "x" })).toEqual({ posts: [] });
    expect(seen.map(({ url }) => new URL(url).pathname)).toEqual([
      "/2/profile/12/statuses",
      "/2/profile/id:12/statuses",
    ]);
  });

  it("reports a failed timeline by id without claiming the account exists", async () => {
    serve({ "/2/profile/id:12/statuses": { status: 404, body: TIMELINE_404 } });

    await expect(getAccountPosts("id:12", { platform: "x" })).rejects.toThrow(ResponseError);
  });

  it("rejects a nonnumeric X id before asking FxTwitter", async () => {
    const seen = serve({});

    await expect(getAccountPosts({ platform: "x", id: "jack" })).rejects.toThrow(
      InvalidReferenceError,
    );
    expect(seen).toEqual([]);
  });

  it("asks by id when the handle path flaps to a 404", async () => {
    const seen = serve({
      "/2/profile/jack/statuses": { status: 404, body: TIMELINE_404 },
      "/2/profile/id:12/statuses": "fxtwitter/statuses.json",
      "/2/profile/jack": "fxtwitter/profile.json",
    });

    const page = await getAccountPosts("jack", { platform: "x", cursor: "abc" });

    expect(page.posts).toHaveLength(3);
    expect(seen.map(({ url }) => url)).toEqual([
      "https://api.fxtwitter.com/2/profile/jack/statuses?with_replies=true&cursor=abc",
      "https://api.fxtwitter.com/2/profile/jack",
      "https://api.fxtwitter.com/2/profile/id:12/statuses?with_replies=true&cursor=abc",
    ]);
  });

  it("calls a timeline that fails both ways a failure, not a missing account", async () => {
    serve({
      "/statuses": { status: 404, body: TIMELINE_404 },
      "/2/profile/jack": "fxtwitter/profile.json",
    });

    const failure = await getAccountPosts("jack", { platform: "x" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ResponseError);
    expect(failure).toMatchObject({
      message: "@jack exists, but fxtwitter answered HTTP 404 for its timeline. Try again",
      provider: "fxtwitter",
    });
    expect((failure as Error).cause).toBeInstanceOf(NotFoundError);
  });

  it("takes the id from vxtwitter when fxtwitter 404s the profile too", async () => {
    const seen = serve({
      "/2/profile/vite_js/statuses": { status: 404, body: TIMELINE_404 },
      "/2/profile/id:1356332745895587841/statuses": {
        status: 200,
        body: JSON.stringify({
          results: [
            { id: "1", author: { id: "1356332745895587841" } },
            { id: "2", author: { id: "1356332745895587842", screen_name: "vite_js" } },
          ],
        }),
      },
      "/2/profile/vite_js": { status: 404, body: '{"code":404,"message":"User not found"}' },
      "api.vxtwitter.com/vite_js": "vxtwitter/user-snowflake.json",
    });

    const page = await getAccountPosts("vite_js", { platform: "x" });

    expect(page.posts.map(({ id }) => id)).toEqual(["1"]);
    expect(seen.map(({ url }) => url)).toEqual([
      "https://api.fxtwitter.com/2/profile/vite_js/statuses?with_replies=true",
      "https://api.fxtwitter.com/2/profile/vite_js",
      "https://api.vxtwitter.com/vite_js",
      "https://api.fxtwitter.com/2/profile/id:1356332745895587841/statuses?with_replies=true",
    ]);
  });

  it("answers not found when neither proxy knows the account", async () => {
    serve({
      "/statuses": { status: 404, body: TIMELINE_404 },
      "/2/profile/": { status: 404, body: '{"code":404,"message":"User not found"}' },
      "api.vxtwitter.com/nobody": { status: 404, fixture: "vxtwitter/missing.json" },
    });

    const failure = await getAccountPosts("nobody", { platform: "x" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(NotFoundError);
    expect(failure).toMatchObject({
      message: "Neither fxtwitter nor vxtwitter knows an account @nobody",
    });
  });

  it("keeps saying try again when vxtwitter can't settle it", async () => {
    serve({
      "/statuses": { status: 404, body: TIMELINE_404 },
      "/2/profile/": { status: 404, body: '{"code":404,"message":"User not found"}' },
      "api.vxtwitter.com/jack": { status: 503 },
    });

    const failure = await getAccountPosts("jack", { platform: "x" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(NotFoundError);
    expect(failure).toMatchObject({
      message: "fxtwitter knows no account @jack, though it says that of real ones too. Try again",
    });
  });

  it("asks vxtwitter at its own address when fxtwitter runs on a mirror", async () => {
    const seen = serve({
      "fx.mirror.test/2/profile/vite_js/statuses": { status: 404, body: TIMELINE_404 },
      "fx.mirror.test/2/profile/id:1356332745895587841/statuses": "fxtwitter/statuses.json",
      "fx.mirror.test/2/profile/vite_js": { status: 404, body: '{"code":404}' },
      "api.vxtwitter.com/vite_js": "vxtwitter/user-snowflake.json",
    });

    await getAccountPosts("vite_js", {
      platform: "x",
      provider: "fxtwitter",
      config: { baseURL: "https://fx.mirror.test" },
    });

    expect(seen[2]?.url).toBe("https://api.vxtwitter.com/vite_js");
  });

  it("cancels the vxtwitter ask with the instance's signal", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}): Promise<Response> => {
      if (!String(input).includes("api.vxtwitter.com")) {
        return Promise.resolve(new Response(TIMELINE_404, { status: 404 }));
      }
      controller.abort();
      return init.signal?.aborted === true
        ? Promise.reject(init.signal.reason as Error)
        : Promise.resolve(new Response('{"screen_name":"jack","id":12}'));
    });
    const fx = await create("fxtwitter", { signal: controller.signal });

    await expect(fx.getAccountPosts?.({ platform: "x", handle: "jack" })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("keeps posts and reposts but drops replies and their parents", async () => {
    const author = { id: "12", screen_name: "Jack" };
    const other = { id: "34", screen_name: "other" };
    const results = [
      { id: "1", author: other },
      { id: "2", author, replying_to: { status: "1" } },
      { id: "3", author },
      { id: "4", author: other, reposted_by: author },
      { id: "5", author, reposted_by: other },
    ];
    serve({ "/statuses": { status: 200, body: JSON.stringify({ results }) } });

    const page = await getAccountPosts("jack", { platform: "x", raw: true });

    expect(page.posts.map(({ id }) => id)).toEqual(["3", "4"]);
    expect(page.posts[0]).not.toHaveProperty("repostedBy");
    expect(page.posts[1]).toMatchObject({
      author: { handle: "other", id: "34" },
      repostedBy: { handle: "Jack", id: "12" },
    });
    expect(page.posts[1]?.raw).toEqual(results[3]);
  });

  it("carries the account's own replies across X timeline pages", async () => {
    const author = { id: "12", screen_name: "Jack" };
    const other = { id: "34", screen_name: "other" };
    const results = [
      { id: "1", author: other },
      { id: "2", author, replying_to: { status: "1" } },
      { id: "3", author: other, replying_to: { status: "2" } },
      { id: "4", author: other, reposted_by: author },
    ];
    serve({
      "/statuses?with_replies=true&cursor=a%2Bb": {
        status: 200,
        body: JSON.stringify({ results: [{ id: "5", author, replying_to: { status: "4" } }] }),
      },
      "/statuses": { status: 200, body: JSON.stringify({ results, cursor: { bottom: "a+b" } }) },
    });

    const first = await getAccountPosts("id:12", { platform: "x", includeReplies: true });
    expect(first.posts.map(({ id }) => id)).toEqual(["2", "4"]);
    expect(first.posts[0]?.replyToId).toBe("1");
    const next = await getAccountPosts("id:12", { platform: "x", cursor: first.nextCursor });
    expect(next.posts.map(({ id }) => id)).toEqual(["5"]);
    expect(next.nextCursor).toBeUndefined();
  });

  it("rejects the X reply option on other platforms", async () => {
    const page = getAccountPosts("example", { platform: "reddit", includeReplies: true });
    await expect(page).rejects.toBeInstanceOf(SocialsError);
    await expect(page).rejects.toThrow("includeReplies is only available on X timelines");
  });

  it("keeps the cursor when every post on the page is a reply", async () => {
    const results = [{ id: "2", author: { screen_name: "jack" }, replying_to: { status: "1" } }];
    const body = JSON.stringify({ results, cursor: { bottom: "older" } });
    serve({ "/statuses": { status: 200, body } });

    const page = await getAccountPosts("jack", { platform: "x" });

    expect(page).toEqual({ provider: "fxtwitter", posts: [], nextCursor: "older" });
  });

  it("ends an empty timeline without asking about the account", async () => {
    const seen = serve({
      "/2/profile/jack/statuses": { status: 200, body: '{"code":200,"results":[],"cursor":{}}' },
    });

    const page = await getAccountPosts("jack", { platform: "x" });

    expect(page).toEqual({ posts: [] });
    expect(seen).toHaveLength(1);
  });

  it("searches, carrying who a match answers", async () => {
    const seen = serve({ "/2/search": "fxtwitter/search.json" });

    const page = await searchPosts("bitcoin puzzle", { platform: "x" });

    expect(seen[0]?.url).toBe("https://api.fxtwitter.com/2/search?q=bitcoin+puzzle");
    expect(page.posts.map((post) => post.replyToId)).toEqual([
      undefined,
      "2119856285327765814",
      undefined,
    ]);
  });

  it("tells callers when FxTwitter has switched search off", async () => {
    const message = "X/Twitter search is unavailable due to current API limitations.";
    serve({
      "/2/search": {
        status: 503,
        body: JSON.stringify({ code: 503, message }),
        headers: { "Retry-After": "60" },
      },
    });

    const failure = await searchPosts("bitcoin", { platform: "x" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SearchUnavailableError);
    expect(failure).toHaveProperty("message", expect.stringContaining(message));
    expect(failure).toBeInstanceOf(HTTPError);
    expect(failure).toMatchObject({
      provider: "fxtwitter",
      statusCode: 503,
      url: "https://api.fxtwitter.com/2/search?q=bitcoin",
      reason: message,
      retryAfter: 60,
    });
  });

  it.each([
    [503, "Service temporarily unavailable"],
    [502, "X/Twitter search is unavailable due to current API limitations."],
  ])("keeps an ordinary HTTP error for %i: %s", async (status, message) => {
    serve({ "/2/search": { status, body: JSON.stringify({ message }) } });

    await expect(searchPosts("bitcoin", { platform: "x" })).rejects.toMatchObject({
      name: "HTTPError",
      statusCode: status,
      reason: message,
    });
  });

  it("reads a 404 from search as a failed search, not zero matches", async () => {
    serve({ "/2/search": { status: 404, body: TIMELINE_404 } });

    const failure = await searchPosts("bitcoin", { platform: "x" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ResponseError);
    expect(failure).toMatchObject({
      message: "fxtwitter answered HTTP 404 for a search, so it failed. Try again",
    });
  });

  it("leaves a 410 as gone, without a second ask", async () => {
    const seen = serve({ "/2/": { status: 410 } });

    await expect(getAccountPosts("jack", { platform: "x" })).rejects.toThrow(
      "fxtwitter has nothing at https://api.fxtwitter.com/2/profile/jack/statuses",
    );
    await expect(searchPosts("bitcoin", { platform: "x" })).rejects.toThrow(NotFoundError);
    expect(seen).toHaveLength(2);
  });

  it("reads a 404 as a missing post", async () => {
    serve({
      "/2/status/": { status: 404, body: '{"status":null,"thread":null,"author":null,"code":404}' },
    });

    await expect(
      getPost("1585341984679469057", { platform: "x", provider: "fxtwitter" }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("vxtwitter", () => {
  it("maps a status, with the conversation as its thread", async () => {
    const seen = serve({ "api.vxtwitter.com/i/status/20": "vxtwitter/status.json" });

    const post = await getPost("https://x.com/jack/status/20", { provider: "vxtwitter" });

    expect(seen[0]?.url).toBe("https://api.vxtwitter.com/i/status/20");
    expect(post).toMatchObject({
      provider: "vxtwitter",
      id: "20",
      url: "https://x.com/jack/status/20",
      author: { handle: "jack", name: "jack" },
      text: "just setting up my twttr",
      createdAt: "2006-03-21T20:50:14.000Z",
      threadId: "20",
    });
  });

  it("maps a profile", async () => {
    serve({ "api.vxtwitter.com/jack": "vxtwitter/user.json" });

    expect(await getAccount("https://x.com/jack", { provider: "vxtwitter" })).toMatchObject({
      handle: "jack",
      id: "12",
      posts: 31111,
      createdAt: "2006-03-21T20:50:14.000Z",
    });
  });

  it("keeps every digit of an account id past 2^53", async () => {
    serve({ "api.vxtwitter.com/vite_js": "vxtwitter/user-snowflake.json" });

    expect(await getAccount("https://x.com/vite_js", { provider: "vxtwitter" })).toMatchObject({
      handle: "vite_js",
      id: "1356332745895587841",
    });
  });

  /** A status it can't find comes back as an HTML page with a 200 (seen 2026-11-09). */
  it("reads an HTML page as a missing post", async () => {
    serve({
      "api.vxtwitter.com": {
        status: 200,
        headers: { "content-type": "text/html" },
        body: "<!DOCTYPE html><html></html>",
      },
    });

    await expect(getPost("1", { platform: "x", provider: "vxtwitter" })).rejects.toThrow(
      NotFoundError,
    );
  });
});

describe("syndication", () => {
  it("asks with the widget token and maps the post", async () => {
    const seen = serve({ "tweet-result": "syndication/tweet-media.json" });

    const post = await getPost("1585341984679469056", { platform: "x", provider: "syndication" });

    expect(seen[0]?.url).toBe(
      "https://cdn.syndication.twimg.com/tweet-result?id=1585341984679469056&token=3uchycv2wqc&lang=en",
    );
    expect(post).not.toHaveProperty("isPreview");
    expect(post).toMatchObject({
      provider: "syndication",
      author: { handle: "elonmusk", id: "44196397", name: "Elon Musk" },
      createdAt: "2022-10-26T18:45:58.000Z",
      likes: 1222988,
      media: [{ type: "video" }],
    });
  });

  it("takes the whole note over the embed's teaser", async () => {
    const body = JSON.stringify({
      __typename: "Tweet",
      id_str: "20",
      user: { screen_name: "example" },
      text: "First part https://t.co/example",
      note_tweet: { id: "123", text: "First part and the rest." },
    });
    serve({ "tweet-result": { status: 200, body } });

    const post = await getPost("20", { platform: "x", provider: "syndication" });

    expect(post.text).toBe("First part and the rest.");
    expect(post).not.toHaveProperty("isPreview");
  });

  it("reads an empty object as a missing post", async () => {
    serve({ "tweet-result": { status: 200, body: "{}" } });

    await expect(getPost("20", { platform: "x", provider: "syndication" })).rejects.toThrow(
      NotFoundError,
    );
  });
});

describe("x fallback", () => {
  it.each([
    {
      provider: "fxtwitter",
      route: "api.fxtwitter.com",
      fixture: "fxtwitter/status.json",
      returned: "1585341984679469056",
    },
    {
      provider: "vxtwitter",
      route: "api.vxtwitter.com",
      fixture: "vxtwitter/status.json",
      returned: "20",
    },
    {
      provider: "syndication",
      route: "tweet-result",
      fixture: "syndication/tweet-media.json",
      returned: "1585341984679469056",
    },
  ])("rejects a different post from $provider", async ({ provider, route, fixture, returned }) => {
    serve({ [route]: fixture });

    const lookup = getPost("1585341984679469057", { platform: "x", provider });
    await expect(lookup).rejects.toBeInstanceOf(ResponseError);
    await expect(lookup).rejects.toMatchObject({
      provider,
      message: `${provider} returned X post ${returned} instead of 1585341984679469057`,
    });
  });

  it("keeps looking when the first source returns a different post", async () => {
    serve({
      "api.fxtwitter.com": "fxtwitter/status.json",
      "api.vxtwitter.com": "vxtwitter/status.json",
    });

    await expect(getPost("https://x.com/jack/status/20")).resolves.toMatchObject({
      provider: "vxtwitter",
      id: "20",
    });
  });

  it("moves to the next source when the first one is down", async () => {
    const seen = serve({
      "api.fxtwitter.com": { status: 503 },
      "api.vxtwitter.com": "vxtwitter/status.json",
    });

    const post = await getPost("https://x.com/jack/status/20");

    expect(post.provider).toBe("vxtwitter");
    expect(seen.map((request) => new URL(request.url).hostname)).toEqual([
      "api.fxtwitter.com",
      "api.vxtwitter.com",
    ]);
  });

  it("answers not found when every source says so", async () => {
    serve({
      "api.fxtwitter.com": { status: 404 },
      "api.vxtwitter.com": { status: 200, body: "<html></html>" },
      "tweet-result": { status: 200, body: "{}" },
    });

    await expect(getPost("https://x.com/jack/status/21")).rejects.toThrow(NotFoundError);
  });
});
