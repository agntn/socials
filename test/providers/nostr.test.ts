import { bech32 } from "@agntn/encodings/bech32";
import { hex } from "@agntn/encodings/hex";
import { invokeTool } from "@agntn/tools";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getAccount,
  getAccountPosts,
  getPost,
  getThread,
  InvalidReferenceError,
  NotFoundError,
  ResponseError,
  searchPosts,
  UnsupportedOperationError,
} from "../../src/index.ts";
import { socialsTools } from "../../src/tools.ts";
import { fixture, serve } from "../helpers.ts";

const platform = "nostr";
const config = { baseURL: "wss://one.example" };
const options = { platform, config } as const;
const note = "note137kkdlrvs49xvf9xsgp6c2mz2qjn89as9kthvuytwl0yac9la44qt8trvv";
const id = "8fad66fc6c854a6624a68203ac2b6250253397b02d9776708b77de4ee0bfed6a";
const pubkey = "eee391eec3551ed23b961027de2355c0f2d89a92baf498d9b74863778d0b97c2";
const event = { id, pubkey, kind: 1, content: "hello", tags: [], created_at: 300 };
const recorded = JSON.parse(
  new TextDecoder().decode(fixture("landing/06-relay.damus.io.json")),
) as readonly (readonly unknown[])[];

function relay(...answers: readonly (readonly (readonly unknown[])[])[]) {
  const urls: string[] = [];
  const filters: unknown[] = [];
  const closed: string[] = [];
  class Socket {
    static readonly OPEN = 1;
    readonly readyState = 1;
    onopen?: () => void;
    onerror?: () => void;
    onmessage?: (message: { readonly data: string }) => void;
    constructor(url: string) {
      urls.push(url);
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      const [command, key, filter] = JSON.parse(data) as [string, string, unknown];
      if (command === "CLOSE") {
        closed.push(key);
        return;
      }
      const reply = answers[filters.length];
      filters.push(filter);
      for (const [type, ...parts] of reply ?? []) {
        if (type === "error") return this.onerror?.();
        const frame = type === "NOTICE" ? [type, ...parts] : [type, key, ...parts];
        this.onmessage?.({ data: JSON.stringify(frame) });
      }
    }
    close() {
      this.onmessage = undefined;
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  return { urls, filters, closed };
}

const empty = [["EOSE"]];
afterEach(() => vi.unstubAllGlobals());

async function call(name: string, args: unknown): Promise<string> {
  const tool = socialsTools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No tool named ${name}`);
  const { content } = await invokeTool(tool, args);
  return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("the relays argument", () => {
  const relays = ["wss://one.example", "wss://two.example"];

  it.each([
    ["socials_post_get", { post: note }],
    ["socials_thread_get", { thread: note }],
    ["socials_account_get", { account: pubkey, platform }],
    ["socials_account_posts", { account: pubkey, platform }],
  ])("sends %s to the listed relays and no others", async (name, args) => {
    const seen = relay([["CLOSED"]], [["CLOSED"]]);
    await expect(call(name, { ...args, relays })).rejects.toThrow(/two\.example refused/u);
    expect(seen.urls).toEqual(["wss://one.example/", "wss://two.example/"]);
  });

  it("searches the listed relays that advertise NIP-50", async () => {
    serve({
      "one.example": { status: 200, body: '{"supported_nips":[1]}' },
      "two.example": { status: 200, body: '{"supported_nips":[1,50]}' },
    });
    const seen = relay(recorded);
    await call("socials_post_search", { query: "Amber", platform, relays });
    expect(seen.urls).toEqual(["wss://two.example/"]);
  });

  it("repeats the relays in the Next line, since a cursor alone goes back to the defaults", async () => {
    serve({ "one.example": { status: 200, body: '{"supported_nips":[50]}' } });
    const notes = [event, { ...event, id: "1".repeat(64), tags: [["e", id, "", "root"]] }];
    const older = { ...event, id: "2".repeat(64), tags: [["e", id, "", "root"]], created_at: 200 };
    const batch = [...notes, older].map((item) => ["EVENT", item]);
    const chosen = { limit: 1, relays: ["wss://one.example/?label=a  b"] };
    const next = 'relays ["wss://one.example/?label=a%20%20b"], provider nostr, with cursor';

    relay([...batch, ...empty]);
    const posts = await call("socials_account_posts", { account: pubkey, platform, ...chosen });
    expect(posts).toContain(`Next: the same account, ${next}`);

    relay([...batch, ...empty]);
    const matches = await call("socials_post_search", { query: "hello", platform, ...chosen });
    expect(matches).toContain(`sort order, ${next}`);

    relay([["EVENT", event], ...empty], [...batch, ...empty]);
    const thread = await call("socials_thread_get", { thread: note, ...chosen });
    expect(thread).toContain(`Next: the same thread, ${next}`);
  });

  it("takes a host's empty list for no list", async () => {
    const seen = relay(recorded);
    await call("socials_post_get", { post: note, relays: [] });
    expect(seen.urls).toEqual(["wss://relay.damus.io/"]);
  });

  it("refuses relays off Nostr and anything but wss before it connects", async () => {
    const seen = relay();
    const http = serve({});
    const link = "https://x.com/jack/status/20";
    await expect(call("socials_post_get", { post: link, relays })).rejects.toThrow(
      "relays only work on nostr, not x",
    );
    await expect(
      call("socials_post_search", { query: "a", platform: "reddit", relays }),
    ).rejects.toThrow("relays only work on nostr, not reddit");
    await expect(
      call("socials_post_get", { post: note, relays: ["ws://one.example"] }),
    ).rejects.toThrow("Nostr needs a wss:// relay URL");
    expect(seen.urls).toEqual([]);
    expect(http).toEqual([]);
  });
});

describe("Nostr", () => {
  it("keeps reading after a relay greeting", async () => {
    const seen = relay([["NOTICE", "Welcome"], ...recorded]);
    expect((await getPost(note, options)).id).toBe(id);
    expect(seen.closed).toHaveLength(1);
  });

  it("tries another relay after an empty EOSE and closes both subscriptions", async () => {
    const seen = relay(empty, recorded);
    const post = await getPost(note, { raw: true });
    expect(post).toMatchObject({
      platform,
      id,
      url: `nostr:${note}`,
      unverified: true,
      author: { id: pubkey },
      raw: { kind: 1 },
    });
    expect(post.text).toContain("Amber 7.0.1");
    expect(seen.filters).toEqual(
      Array.from({ length: 2 }, () => ({ ids: [id], kinds: [1], limit: 1 })),
    );
    expect(seen.closed).toHaveLength(2);
  });

  it("keeps an empty answer whether the other relay fails first or last", async () => {
    relay([["error"]], empty);
    await expect(getAccountPosts(pubkey, { platform })).resolves.toEqual({ posts: [] });

    relay(empty, [["CLOSED", "restricted"]]);
    await expect(getAccount(pubkey, { platform })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("accepts an empty page after the first relay times out", async () => {
    relay([], empty);
    await expect(getAccountPosts(pubkey, { platform, timeout: 5 })).resolves.toEqual({ posts: [] });
  });

  it("names the last failing relay without exposing its path or query", async () => {
    const relays = [config.baseURL, "wss://two.example/private?key=hidden"];
    relay([["CLOSED"]], [["CLOSED"]]);
    await expect(getAccountPosts(pubkey, { platform, config: { relays } })).rejects.toMatchObject({
      message: "Nostr relay wss://two.example refused the subscription",
    });
  });

  it("moves only trusted nevent hints to the front", async () => {
    const hints = ["wss://untrusted.example", "wss://two.example"].flatMap((url) => [
      1,
      url.length,
      ...new TextEncoder().encode(url),
    ]);
    const nevent = bech32.encode(
      "nevent",
      Uint8Array.from([0, 32, ...hex.decode(id), ...hints]),
      5000,
    );
    const seen = relay(recorded);
    expect(
      await getPost(nevent, { config: { relays: [config.baseURL, "wss://two.example"] } }),
    ).toMatchObject({ id });
    expect(seen.urls).toEqual(["wss://two.example/"]);
  });

  it("distinguishes no match, refusal, timeout and cancellation", async () => {
    relay([["EVENT", { ...event, id: pubkey }], ["EOSE"]]);
    await expect(getPost(id, options)).rejects.toBeInstanceOf(NotFoundError);
    relay([["CLOSED", "restricted"]]);
    await expect(getPost(id, options)).rejects.toThrow(/refused/u);
    relay([]);
    await expect(getPost(id, { ...options, timeout: 5 })).rejects.toThrow(/timed out/u);
    const seen = relay();
    await expect(getPost(id, { ...options, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(seen.urls).toEqual([]);
  });

  it("resolves an allowed NIP-05 host and reads kind zero without claiming verification", async () => {
    const http = serve({
      "nostr.json?name=alice": { status: 200, body: JSON.stringify({ names: { alice: pubkey } }) },
    });
    const seen = relay([
      ["EVENT", { ...event, kind: 0, content: '{"name":"Alice","about":"Hi"}' }],
      ["EOSE"],
    ]);
    await expect(getAccount("alice@elsewhere.example", options)).rejects.toBeInstanceOf(
      InvalidReferenceError,
    );
    const account = await getAccount("alice@primal.net", options);
    expect(account).toMatchObject({
      name: "Alice",
      description: "Hi",
      unverified: true,
      id: pubkey,
    });
    expect(account.raw).toBeUndefined();
    expect(http.map((entry) => entry.url)).toEqual([
      "https://primal.net/.well-known/nostr.json?name=alice",
    ]);
    expect(seen.filters).toEqual([{ kinds: [0], authors: [pubkey], limit: 1 }]);
    relay([["EVENT", { ...event, kind: 0 }], ["EOSE"]]);
    await expect(getAccount(account.url, options)).rejects.toBeInstanceOf(ResponseError);
  });

  it("keeps notes from the same second across inclusive until pages", async () => {
    const first = { ...event, id: "1".repeat(64) };
    const second = { ...event, id: "2".repeat(64) };
    const batch = [["EVENT", second], ["EVENT", first], ["EVENT", first], ["EOSE"]];
    const seen = relay(batch, batch);
    const page = await getAccountPosts(pubkey, { ...options, limit: 1 });
    expect(page.posts.map((post) => post.id)).toEqual([first.id]);
    const next = await getAccountPosts(pubkey, { ...options, limit: 1, cursor: page.nextCursor });
    expect(next.posts.map((post) => post.id)).toEqual([second.id]);
    expect(next.nextCursor).toBeUndefined();
    expect(seen.filters[1]).toEqual({ kinds: [1], authors: [pubkey], until: 300, limit: 3 });
  });

  it("tries the next relay when every note predates since", async () => {
    const old = { ...event, id: "1".repeat(64), created_at: 299 };
    relay([["EVENT", old], ...empty], [["EVENT", event], ...empty]);

    const page = await getAccountPosts(pubkey, { platform, since: "1970-01-01T00:05:00Z" });

    expect(page.posts.map((post) => post.id)).toEqual([event.id]);
  });

  it("sends the dates to the relay and keeps since on the next page", async () => {
    const notes = [340, 320, 299].map((created_at, index) => [
      "EVENT",
      { ...event, id: String(index + 1).repeat(64), created_at },
    ]);
    const seen = relay([...notes, ["EOSE"]], [...notes.slice(1), ["EOSE"]]);
    const dates = { since: "1970-01-01T00:05:00Z", until: "1970-01-01T00:06:00Z" };

    const page = await getAccountPosts(pubkey, { ...options, ...dates, limit: 1 });
    const cursor = page.nextCursor;
    const next = await getAccountPosts(pubkey, { ...options, ...dates, limit: 2, cursor });

    expect(seen.filters).toEqual([
      { kinds: [1], authors: [pubkey], since: 300, until: 359, limit: 2 },
      { kinds: [1], authors: [pubkey], since: 300, until: 340, limit: 4 },
    ]);
    expect([...page.posts, ...next.posts].map(({ createdAt }) => createdAt)).toEqual([
      "1970-01-01T00:05:40.000Z",
      "1970-01-01T00:05:20.000Z",
    ]);
    expect(next.nextCursor).toBeUndefined();
  });

  it("returns replies when the relay has lost the root, but not when it refuses the lookup", async () => {
    const child = { ...event, id: "1".repeat(64), tags: [["e", id, "", "root"]] };
    const replies = [["EVENT", child], ...empty];
    const seen = relay(replies, empty, replies);
    const thread = await getThread(child.id, options);
    expect(thread.id).toBe(id);
    expect(thread.root).toBeUndefined();
    expect(thread.posts.map((post) => post.id)).toEqual([child.id]);
    expect(seen.filters[2]).toMatchObject({ "#e": [id] });
    relay(replies, [["CLOSED", "restricted"]]);
    await expect(getThread(child.id, options)).rejects.toThrow(/refused/u);
  });

  it("keeps the configured deadline when the call has no timeout", async () => {
    relay([]);
    await expect(
      getPost(note, { config: { ...config, timeout: 5 }, timeout: undefined }),
    ).rejects.toThrow(/timed out/u);
  });

  it("finds the root from a nested reply and leaves out mentions", async () => {
    const child = { ...event, id: "1".repeat(64), tags: [["e", id, "", "root"]] };
    const reply = {
      ...event,
      id: "2".repeat(64),
      tags: [...child.tags, ["e", child.id, "", "reply"]],
    };
    const mention = { ...event, id: "3".repeat(64), tags: [["e", id, "", "mention"]] };
    const seen = relay([["EVENT", reply], ["EOSE"]], recorded, [
      ["EVENT", child],
      ["EVENT", reply],
      ["EVENT", mention],
      ["EOSE"],
    ]);
    const thread = await getThread(reply.id, options);
    expect(thread.root?.id).toBe(id);
    expect(thread.posts.map((post) => post.replyToId)).toEqual([id, child.id]);
    expect(seen.filters[2]).toMatchObject({ "#e": [id] });
  });

  it("pages by rank even when a better match is older", async () => {
    serve({ "one.example": { status: 200, body: '{"supported_nips":[50]}' } });
    const hits = [300, 100, 50, 200].map((time, index) => [
      "EVENT",
      { ...event, created_at: time, id: String(index).repeat(64) },
    ]);
    const seen = relay(
      [...hits.slice(0, 3), ...empty],
      [...hits, ...empty],
      [...hits.reverse(), ...empty],
    );
    const first = await searchPosts("hello", { ...options, limit: 2 });
    const next = { ...options, limit: 2, cursor: first.nextCursor };
    const second = await searchPosts("hello", next);
    expect(second.posts.map((post) => post.id)).toEqual(["2".repeat(64), "3".repeat(64)]);
    expect(seen.filters[1]).toEqual({ kinds: [1], search: "hello", limit: 5 });
    await expect(searchPosts("hello", next)).rejects.toThrow(/changed/u);
  });

  it("only sends search to a relay advertising NIP-50", async () => {
    serve({
      "one.example": { status: 200, body: '{"supported_nips":[1]}' },
      "two.example": { status: 200, body: '{"supported_nips":[1,50]}' },
    });
    const seen = relay(recorded);
    await expect(searchPosts("Amber", options)).rejects.toBeInstanceOf(UnsupportedOperationError);
    const page = await searchPosts("Amber", {
      platform,
      config: { relays: [config.baseURL, "wss://two.example"] },
    });
    expect(page.posts[0]?.id).toBe(id);
    expect(seen.urls).toEqual(["wss://two.example/"]);
    expect(seen.filters[0]).toMatchObject({ search: "Amber", kinds: [1] });
  });
});
