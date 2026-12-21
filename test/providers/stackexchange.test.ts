import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  candidates,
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

const host = "bitcoin.stackexchange.com";
const platform = "stackexchange";
const site = `https://${host}`;
const question = `${site}/questions/1/what-open-source-miner-applications-are-there`;

const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });
const params = (url = "") => Object.fromEntries(new URL(url).searchParams);

beforeEach(() => {
  vi.stubEnv("STACKEXCHANGE_API_KEY", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("stackexchange", () => {
  it("maps a question and reports what is left of the quota", async () => {
    const seen = serve({ "/questions/1?": "stackexchange/question.json" });

    const post = await getPost(question);

    expect(params(seen[0]?.url)).toEqual({ site: host, filter: expect.any(String) as string });
    expect(post).toEqual({
      platform,
      provider: "stackexchange",
      id: "1",
      url: question,
      author: { handle: "ilhan", id: "12", url: `${site}/users/12/ilhan` },
      text: "What open source miner applications are there? Especially to see how the mining process works.",
      title: "What open source miner applications are there?",
      createdAt: "2011-08-30T21:12:34.000Z",
      editedAt: "2016-01-21T15:10:59.000Z",
      threadId: "1",
      community: host,
      replies: 10,
      likes: 29,
      views: 41265,
      quota: { max: 300, remaining: 277 },
    });
  });

  it("reads an answer link with one request and leaves the question's title off", async () => {
    const seen = serve({ "/answers/4?": "stackexchange/answer.json" });

    const post = await getPost(`${question}/4#4`);

    expect(seen).toHaveLength(1);
    expect(post).toMatchObject({ id: "4", threadId: "1", replyToId: "1", likes: 20, replies: 2 });
    expect(post.text).toContain("The Wiki (https://en.bitcoin.it/wiki/Software#Mining_apps)");
    expect(post).not.toHaveProperty("title");
  });

  it("reads an /a/ link with one request and a bare question's id with two", async () => {
    const seen = serve({
      "/answers/4?": "stackexchange/answer.json",
      "/answers/1?": "stackexchange/empty.json",
      "/questions/1?": "stackexchange/question.json",
    });

    expect((await getPost(`${site}/a/4`)).id).toBe("4");
    expect(seen).toHaveLength(1);
    expect((await getPost({ platform, id: "1", host })).id).toBe("1");
    expect(seen).toHaveLength(3);
  });

  it("keeps a comment apart from the post with the same number", async () => {
    const seen = serve({ "/comments/21?": "stackexchange/comment.json" });

    const post = await getPost(`${question}/4#comment21_4`);

    expect(seen).toHaveLength(1);
    expect(post).toMatchObject({
      id: "comment21",
      url: `${question}/4#comment21_4`,
      threadId: "1",
      replyToId: "4",
      text: "Thanks for the edit, Codler. I copied and pasted way too quickly and didn't check my output carefully enough :)",
    });
  });

  it("reads a question, its answers and every comment in two requests", async () => {
    const seen = serve({
      "/questions/1/answers?": "stackexchange/answers.json",
      "/questions/1?": "stackexchange/question-comments.json",
    });

    const thread = await getThread(question, { limit: 3 });

    expect(seen).toHaveLength(2);
    expect(params(seen[1]?.url)).toMatchObject({ sort: "votes", page: "1", pagesize: "3" });
    expect(thread).toMatchObject({ id: "1", url: question, nextCursor: "1:2/3" });
    expect(thread.root?.id).toBe("1");
    expect(thread.posts.map(({ id, replyToId }) => [id, replyToId])).toEqual([
      ["comment17080", "1"],
      ["4", "1"],
      ["comment21", "4"],
      ["comment189", "4"],
      ["6", "1"],
      ["comment18", "6"],
      [expect.any(String), "1"],
    ]);
    expect(thread.quota?.max).toBe(300);
  });

  it("opens the thread of an /a/ link and pages it by the question's id", async () => {
    const seen = serve({
      "/questions/4?": "stackexchange/empty.json",
      "/answers/4/questions?": "stackexchange/question-comments.json",
      "/questions/1/answers?": "stackexchange/answers.json",
    });

    const first = await getThread(`${site}/a/4`, { limit: 3 });
    expect(first.id).toBe("1");
    const next = await getThread(`${site}/a/4`, { limit: 50, cursor: first.nextCursor });

    expect(seen).toHaveLength(4);
    expect(seen[3]?.url).toContain("/questions/1/answers?");
    expect(params(seen[3]?.url)).toMatchObject({ page: "2", pagesize: "3" });
    expect(next).not.toHaveProperty("root");
    expect(next.title).toBe("What open source miner applications are there?");
  });

  it("sorts answers by date when the newest come first", async () => {
    const seen = serve({
      "/questions/1/answers?": "stackexchange/answers-newest.json",
      "/questions/1?": "stackexchange/question-comments.json",
    });

    const thread = await getThread(`${site}/q/1`, { newestFirst: true, limit: 2 });

    expect(params(seen[1]?.url)).toMatchObject({ sort: "creation", order: "desc" });
    expect(thread.posts[1]?.id).toBe("25096");
  });

  it("looks a profile up by its number", async () => {
    serve({ "/users/5406?": "stackexchange/user.json" });

    const account = await getAccount(`${site}/users/5406/murch`);

    expect(account).toMatchObject({
      handle: "Murch",
      id: "5406",
      url: `${site}/users/5406/murch`,
      createdAt: "2013-06-03T07:26:28.000Z",
      posts: 2082,
      reputation: 80388,
      quota: { max: 300 },
    });
    await expect(getAccount({ platform, handle: "Murch", host })).rejects.toThrow(/number/u);
  });

  it("lists an account's posts newest first, without inventing the question's id", async () => {
    const seen = serve({ "/users/5406/posts?": "stackexchange/posts.json" });

    const page = await getAccountPosts(`${site}/users/5406`, { limit: 3 });

    expect(params(seen[0]?.url)).toMatchObject({ sort: "creation", order: "desc", pagesize: "3" });
    expect(page.nextCursor).toBe("2/3");
    expect(page.posts[0]).toMatchObject({ id: "131039", url: `${site}/a/131039` });
    expect(page.posts[0]).not.toHaveProperty("threadId");
    expect(page.posts[0]).not.toHaveProperty("title");
  });

  it("searches one site and refuses to guess which", async () => {
    const seen = serve({ "/search/advanced?": "stackexchange/search.json" });

    const page = await searchPosts("taproot script path", { platform, host, limit: 2 });

    expect(params(seen[0]?.url)).toMatchObject({ q: "taproot script path", site: host });
    expect(page.posts.map((post) => post.id)).toEqual(["115695", "115094"]);
    expect(page.posts[0]?.text).toContain('struct.pack("<i", codeseparator_pos)');
    for (const wrong of [undefined, "example.org", "chat.stackexchange.com"]) {
      // oxlint-disable-next-line no-await-in-loop -- Each refusal is checked on its own.
      await expect(searchPosts("x", { platform, host: wrong })).rejects.toThrow(
        InvalidReferenceError,
      );
    }
    await expect(searchPosts("x", { platform, host, cursor: "2" })).rejects.toThrow(/cursor/u);
    expect(seen).toHaveLength(1);
  });

  it("decodes names and titles, and keeps images a text can't show", async () => {
    const item = {
      question_id: 7,
      title: "What&#39;s &quot;this&quot;?",
      body: '<p><img src="https://i.sstatic.net/a.png?x=1&amp;y=2" alt="grid"></p>',
      owner: { display_name: "A &amp; B" },
    };
    serve({ "/questions/7?": json({ items: [item] }) });

    expect(await getPost(`${site}/q/7`)).toMatchObject({
      title: 'What\'s "this"?',
      author: { handle: "A & B" },
      text: "grid",
      media: [{ type: "photo", url: "https://i.sstatic.net/a.png?x=1&y=2" }],
    });
  });

  it("says a post is missing only after both lookups", async () => {
    const seen = serve({ "/999999999": "stackexchange/empty.json" });

    await expect(getPost(`${site}/q/999999999`)).rejects.toThrow(NotFoundError);
    expect(seen).toHaveLength(2);
    await expect(getThread(`${site}/q/999999999`)).rejects.toThrow(NotFoundError);
  });

  it("quotes the API's reason for stopping at page 25", async () => {
    serve({ "page=26": { status: 400, fixture: "stackexchange/past-page-25.json" } });

    const failure = await searchPosts("node", { platform, host, cursor: "26/5" }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(HTTPError);
    expect(String(failure)).toContain("page above 25 requires access token or app key");
  });

  it("reads a spent quota as rate limiting, whatever the status", async () => {
    const body = {
      error_id: 502,
      error_name: "throttle_violation",
      error_message: "too many requests from this IP, more requests available in 5000 seconds",
    };
    serve({ "/questions/1?": json(body, 400) });

    await expect(getPost(question)).rejects.toMatchObject({
      name: "RateLimitError",
      retryAfter: 5000,
    });
  });

  it("refuses a body without items", async () => {
    serve({ "/questions/1?": json({}) });
    await expect(getPost(question)).rejects.toThrow(ResponseError);
  });

  it("gives the slow API thirty seconds unless the caller says otherwise", async () => {
    serve({ "/questions/1?": "stackexchange/question.json" });
    const timeout = vi.spyOn(AbortSignal, "timeout");

    await getPost(question);
    await getPost(question, { timeout: 500 });
    await getPost(question, { config: { timeout: 700 } });

    expect(timeout.mock.calls).toEqual([[30_000], [500], [700]]);
  });

  it("works without a key and sends one when it is set", async () => {
    const seen = serve({ "/questions/1?": "stackexchange/question.json" });

    expect(candidates({ platform, capability: "post" })).toEqual(["stackexchange"]);
    await getPost(question);
    vi.stubEnv("STACKEXCHANGE_API_KEY", "example");
    await getPost(question);

    expect(seen.map(({ url }) => params(url).key)).toEqual([undefined, "example"]);
  });

  it("waits out a short backoff on any site and hands a long one to the caller", async () => {
    vi.useFakeTimers();
    const user = (backoff: number) => json({ items: [{ user_id: 1, display_name: "a" }], backoff });
    const seen = serve({ "/users/1?": [user(5), user(60)] });

    await getAccount("https://cooking.stackexchange.com/users/1");
    const second = getAccount("https://stackoverflow.com/users/1");
    await vi.advanceTimersByTimeAsync(4000);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await second;
    expect(seen).toHaveLength(2);

    const link = "https://superuser.com/users/1";
    await expect(getAccount(link)).rejects.toMatchObject({ retryAfter: 60 });
    await expect(getAccount(link)).rejects.toThrow(RateLimitError);
    expect(seen).toHaveLength(2);
  });

  it("stops waiting when either signal aborts", async () => {
    const item = { comment_id: 1, post_id: 1, link: `${question}#comment1_1` };
    const seen = serve({ "/comments/1?": json({ items: [item], backoff: 9 }) });
    const link = `${question}#comment1_1`;
    const [caller, configured] = [new AbortController(), new AbortController()];
    const idle = new AbortController().signal;

    await getPost(link);
    const first = getPost(link, { signal: caller.signal, config: { signal: idle } });
    caller.abort(new Error("caller"));
    await expect(first).rejects.toThrow("caller");
    const second = getPost(link, { signal: idle, config: { signal: configured.signal } });
    configured.abort(new Error("config"));
    await expect(second).rejects.toThrow("config");
    expect(seen).toHaveLength(1);
  });

  it("keeps the longest pause an answer still on its way asked for", async () => {
    vi.useFakeTimers();
    const answers: ((backoff: number) => void)[] = [];
    vi.stubGlobal("fetch", () => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      answers.push((backoff) => {
        resolve(Response.json({ items: [], backoff }));
      });
      return promise;
    });
    const read = () => getAccountPosts(`${site}/users/7`);
    const inFlight = [read(), read(), read()];
    await vi.advanceTimersByTimeAsync(0);

    answers[0]?.(3);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = read();
    await vi.advanceTimersByTimeAsync(1000);
    answers[1]?.(6);
    await vi.advanceTimersByTimeAsync(0);
    answers[2]?.(1);
    await Promise.all(inFlight);
    await vi.advanceTimersByTimeAsync(5000);
    expect(answers).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(answers).toHaveLength(4);
    answers[3]?.(0);
    await waiting;
  });

  it("doesn't make the official API wait for a mirror", async () => {
    const body = json({ items: [{ question_id: 9 }], backoff: 60 });
    const seen = serve({ "/search/advanced?": body });
    const search = { platform, host } as const;

    await searchPosts("x", { ...search, config: { baseURL: "https://mirror.example/2.3" } });
    await searchPosts("x", search);

    expect(seen.map(({ url }) => new URL(url).hostname)).toEqual([
      "mirror.example",
      "api.stackexchange.com",
    ]);
  });
});
