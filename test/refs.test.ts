import { describe, expect, it } from "vite-plus/test";
import {
  InvalidReferenceError,
  parseAccountRef,
  parsePostRef,
  parseThreadRef,
} from "../src/index.ts";
import { decodeNostr, nostrURI } from "../src/core/nostr.ts";

it.each(["constructor", "__proto__"])("rejects %s as an unknown host", (host) => {
  const url = `https://${host}/x`;
  expect(() => parsePostRef(url)).toThrow(InvalidReferenceError);
  expect(() => parseThreadRef(url)).toThrow(InvalidReferenceError);
  expect(() => parseAccountRef(url)).toThrow(InvalidReferenceError);
});

describe("Discourse references", () => {
  const host = "forum.arbitrum.foundation";
  const forum = { platform: "discourse", host } as const;

  it("keeps the forum and distinguishes a post number from a post id", () => {
    const url = `https://${host}/t/2026-update/7/28?u=reader`;
    expect(parsePostRef(url)).toEqual({ ...forum, id: "7/28", threadId: "7" });
    expect(parsePostRef(`https://${host}/t/7/28`)).toEqual(parsePostRef(url));
    expect(parsePostRef(`https://${host}/posts/28.json`)).toEqual({ ...forum, id: "28" });
    expect(parsePostRef(`https://${host}/t/7`)).toEqual({ ...forum, id: "7/1", threadId: "7" });
    expect(parseThreadRef(parseThreadRef(url))).toEqual({ ...forum, id: "7" });
    expect(parseAccountRef(`https://${host}/u/alice/activity`)).toEqual({
      ...forum,
      handle: "alice",
    });
  });

  it.each(["www", "mobile", "old", "new", "m", "api"])(
    "normalizes the %s prefix before routing",
    (prefix) => {
      const base = `https://${prefix}.${host}`;
      expect(parsePostRef(`${base}/posts/28`)).toEqual({ ...forum, id: "28" });
      expect(parseThreadRef(`${base}/t/7`)).toEqual({ ...forum, id: "7" });
      expect(parseAccountRef(`${base}/u/alice`)).toEqual({ ...forum, handle: "alice" });
    },
  );

  it("rejects unknown forums, malformed topic numbers and path separators in handles", () => {
    expect(() => parseThreadRef("https://example.org/t/test/7")).toThrow(InvalidReferenceError);
    expect(() => parseThreadRef("7/28", "discourse")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef(`https://${host}/t/test/7/0`)).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef(`https://${host}/u/a%2Fb`)).toThrow(InvalidReferenceError);
  });
});

describe("Stack Exchange references", () => {
  const host = "bitcoin.stackexchange.com";
  const site = { platform: "stackexchange", host } as const;

  it.each([
    ["/questions/1", { id: "1", threadId: "1" }],
    ["/questions/1/some-title", { id: "1", threadId: "1" }],
    ["/questions/1/some-title/4#4", { id: "4", threadId: "1" }],
    ["/questions/1/some-title/4", { id: "4", threadId: "1" }],
    ["/questions/1/some-title/4#6", { id: "6", threadId: "1" }],
    ["/questions/1/some-title#4", { id: "4", threadId: "1" }],
    ["/questions/1/some-title#comment17_1", { id: "comment17", threadId: "1" }],
    ["/q/1/5406", { id: "1", threadId: "1" }],
    ["/a/4/5406", { id: "4" }],
    ["/a/4#comment21_4", { id: "comment21" }],
  ])("reads %s", (path, post) => {
    expect(parsePostRef(`https://${host}${path}`)).toEqual({ ...site, ...post });
  });

  it.each([
    "stackoverflow.com",
    "meta.stackoverflow.com",
    "es.meta.stackoverflow.com",
    "superuser.com",
    "mathoverflow.net",
    "stackapps.com",
    "meta.stackexchange.com",
    "puzzling.meta.stackexchange.com",
  ])("knows %s", (name) => {
    expect(parseThreadRef(`https://${name}/q/1`)).toEqual({
      platform: "stackexchange",
      host: name,
      id: "1",
    });
  });

  it.each(["stackexchange.com", "chat.stackexchange.com", "notstackoverflow.com"])(
    "leaves %s alone",
    (name) => {
      expect(() => parsePostRef(`https://${name}/questions/1`)).toThrow(InvalidReferenceError);
    },
  );

  it("takes accounts by number and keeps comments out of thread ids", () => {
    expect(parseAccountRef(`https://${host}/users/5406/murch`)).toEqual({ ...site, id: "5406" });
    expect(parsePostRef({ ...site, id: "comment21" })).toEqual({ ...site, id: "comment21" });
    expect(() => parseThreadRef("comment21", "stackexchange")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef(`https://${host}/questions/tagged/mining`)).toThrow(
      InvalidReferenceError,
    );
  });
});

describe("post and thread links", () => {
  it.each(["x.com", "twitter.com", "fxtwitter.com", "fixupx.com", "vxtwitter.com", "fixvx.com"])(
    "reads a web status on %s",
    (host) => {
      const url = `https://${host}/i/web/status/20?s=20`;
      expect(parsePostRef(url)).toEqual({ platform: "x", id: "20", threadId: "20" });
      expect(parseThreadRef(url)).toEqual({ platform: "x", id: "20" });
    },
  );

  it("finds the same post and thread behind a Reddit gallery and its permalink", () => {
    const gallery = "https://www.reddit.com/gallery/1xnocue";
    const permalink = "https://www.reddit.com/r/Bitcoin/comments/1xnocue/";
    expect(parsePostRef(gallery)).toEqual(parsePostRef(permalink));
    expect(parseThreadRef(`${gallery}/?share_id=abc`)).toEqual(parseThreadRef(permalink));
  });

  it.each(["gallery", "gallery/bad-id", "gallery/1xnocue/extra"])("rejects Reddit /%s", (path) => {
    const url = `https://reddit.com/${path}`;
    expect(() => parsePostRef(url)).toThrow(InvalidReferenceError);
    expect(() => parseThreadRef(url)).toThrow(InvalidReferenceError);
  });

  it.each(["user", "u"])("keeps the profile, post and comment apart under /%s/", (prefix) => {
    const profile = `https://www.reddit.com/${prefix}/reddit`;
    const post = `${profile}/comments/1d1z7lq/`;
    const comment = `${post}title/pezxayh/`;
    const threadId = "t3_1d1z7lq";
    expect(parsePostRef(post)).toEqual({ platform: "reddit", id: threadId, threadId });
    expect(parsePostRef(comment)).toEqual({ platform: "reddit", id: "t1_pezxayh", threadId });
    expect(parseThreadRef(comment)).toEqual({ platform: "reddit", id: threadId });
    expect(parseAccountRef(comment)).toEqual({ platform: "reddit", handle: "reddit" });
    expect(() => parsePostRef(profile)).toThrow(InvalidReferenceError);
  });

  it.each(["https://x.com/jack/web/status/20", "https://x.com/i/web/status/oops"])(
    "refuses %s",
    (url) => {
      expect(() => parsePostRef(url)).toThrow(InvalidReferenceError);
    },
  );
});

describe("parsePostRef", () => {
  it.each([
    ["https://x.com/jack/status/20", { platform: "x", id: "20", threadId: "20" }],
    ["https://twitter.com/jack/status/20?s=20", { platform: "x", id: "20", threadId: "20" }],
    ["https://fxtwitter.com/jack/status/20", { platform: "x", id: "20", threadId: "20" }],
    [
      "https://www.reddit.com/r/Bitcoin/comments/1wuk8tr/how_early/",
      { platform: "reddit", id: "t3_1wuk8tr", threadId: "t3_1wuk8tr" },
    ],
    [
      "https://old.reddit.com/r/Bitcoin/comments/1wuk8tr/how_early/pezxayh/",
      { platform: "reddit", id: "t1_pezxayh", threadId: "t3_1wuk8tr" },
    ],
    ["https://redd.it/1wuk8tr", { platform: "reddit", id: "t3_1wuk8tr", threadId: "t3_1wuk8tr" }],
    [
      "https://bitcointalk.org/index.php?topic=5218972.msg53649852#msg53649852",
      { platform: "bitcointalk", id: "53649852", threadId: "5218972" },
    ],
    ["https://stacker.news/items/1516604", { platform: "stackernews", id: "1516604" }],
    ["https://news.ycombinator.com/item?id=8863", { platform: "hackernews", id: "8863" }],
    ["https://t.me/durov/83", { platform: "telegram", id: "durov/83" }],
    ["https://t.me/abcd/83", { platform: "telegram", id: "abcd/83" }],
    ["https://t.me/durov/83?embed=1&mode=tme", { platform: "telegram", id: "durov/83" }],
    ["https://t.me/s/durov/83", { platform: "telegram", id: "durov/83" }],
    ["https://telegram.me/durov/83", { platform: "telegram", id: "durov/83" }],
  ])("reads %s", (url, ref) => {
    expect(parsePostRef(url)).toEqual(ref);
  });

  it.each([
    ["20", "x", { platform: "x", id: "20" }],
    ["1wuk8tr", "reddit", { platform: "reddit", id: "t3_1wuk8tr" }],
    ["t1_pezxayh", "reddit", { platform: "reddit", id: "t1_pezxayh" }],
    ["53649852", "bitcointalk", { platform: "bitcointalk", id: "53649852" }],
    [
      "5218972.msg53649852",
      "bitcointalk",
      { platform: "bitcointalk", id: "53649852", threadId: "5218972" },
    ],
    ["durov/83", "telegram", { platform: "telegram", id: "durov/83" }],
  ] as const)("reads the bare id %s on %s", (id, platform, ref) => {
    expect(parsePostRef(id, platform)).toEqual(ref);
  });

  it("refuses a bare id without a platform, naming the platforms", () => {
    expect(() => parsePostRef("20")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("20")).toThrow(
      /x, reddit, bitcointalk, stackernews, hackernews, telegram, discourse/u,
    );
  });

  it("refuses a profile URL where a post is asked for", () => {
    expect(() => parsePostRef("https://x.com/jack")).toThrow(/doesn't point at a post/u);
  });

  it("refuses an id that could walk the path of a request", () => {
    expect(() => parsePostRef("20/../../x", "x")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("../1", "hackernews")).toThrow(InvalidReferenceError);
  });

  it("refuses a Telegram post with a bad message id or private path", () => {
    expect(() => parsePostRef("durov/0", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("durov/01", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("durov/-1", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("durov/83/extra", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("../83", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("https://t.me/durov/0")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("https://t.me/c/123456789/42")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("https://t.me/+AbCdEf")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("https://t.me/joinchat/AbCdEf")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef({ platform: "telegram", id: "durov/0" })).toThrow(
      InvalidReferenceError,
    );
  });
});

describe("parseThreadRef", () => {
  it.each([
    [
      "https://bitcointalk.org/index.php?topic=5218972.0",
      { platform: "bitcointalk", id: "5218972" },
    ],
    [
      "https://bitcointalk.org/index.php?topic=5218972.msg53649852#msg53649852",
      { platform: "bitcointalk", id: "5218972" },
    ],
    [
      "https://www.reddit.com/r/Bitcoin/comments/1wuk8tr/x/pezxayh/",
      { platform: "reddit", id: "t3_1wuk8tr" },
    ],
    [
      "https://x.com/elonmusk/status/1585341984679469056",
      { platform: "x", id: "1585341984679469056" },
    ],
    ["https://stacker.news/items/1", { platform: "stackernews", id: "1" }],
  ])("reads the thread of %s", (url, ref) => {
    expect(parseThreadRef(url)).toEqual(ref);
  });

  it("reads a topic id with its page offset", () => {
    expect(parseThreadRef("5218972.40", "bitcointalk")).toEqual({
      platform: "bitcointalk",
      id: "5218972",
    });
  });

  it("refuses a Telegram post where a thread is asked for", () => {
    expect(() => parseThreadRef("https://t.me/durov/83")).toThrow(/doesn't point at a thread/u);
    expect(() => parseThreadRef("durov/83", "telegram")).toThrow(InvalidReferenceError);
  });
});

describe("parseAccountRef", () => {
  it.each([
    ["https://x.com/jack", { platform: "x", handle: "jack" }],
    ["https://www.reddit.com/user/JuxtaposeLife/", { platform: "reddit", handle: "JuxtaposeLife" }],
    ["https://bitcointalk.org/index.php?action=profile;u=3", { platform: "bitcointalk", id: "3" }],
    ["https://stacker.news/k00b", { platform: "stackernews", handle: "k00b" }],
    ["https://news.ycombinator.com/user?id=pg", { platform: "hackernews", handle: "pg" }],
    ["https://t.me/s/durov", { platform: "telegram", handle: "durov" }],
    ["https://t.me/s/abcd", { platform: "telegram", handle: "abcd" }],
    ["https://t.me/durov", { platform: "telegram", handle: "durov" }],
  ])("reads %s", (url, ref) => {
    expect(parseAccountRef(url)).toEqual(ref);
  });

  it.each([
    ["@jack", "x", { platform: "x", handle: "jack" }],
    ["u/JuxtaposeLife", "reddit", { platform: "reddit", handle: "JuxtaposeLife" }],
    ["3", "bitcointalk", { platform: "bitcointalk", id: "3" }],
    ["cicada 3301", "bitcointalk", { platform: "bitcointalk", handle: "cicada 3301" }],
    ["durov", "telegram", { platform: "telegram", handle: "durov" }],
    ["@durov", "telegram", { platform: "telegram", handle: "durov" }],
    ["TeleGram", "telegram", { platform: "telegram", handle: "TeleGram" }],
  ] as const)("reads the bare handle %s on %s", (handle, platform, ref) => {
    expect(parseAccountRef(handle, platform)).toEqual(ref);
  });

  it("takes a site page for what it is, not for an account", () => {
    expect(() => parseAccountRef("https://x.com/home")).toThrow(/doesn't point at an account/u);
    expect(() => parseAccountRef("https://stacker.news/top")).toThrow(
      /doesn't point at an account/u,
    );
  });

  it("refuses a handle that isn't one", () => {
    expect(() => parseAccountRef("jack/../x", "x")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef({ platform: "x" })).toThrow(/needs a handle or an id/u);
  });

  it("refuses a Telegram channel that isn't public or valid", () => {
    expect(() => parseAccountRef("abc", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("1durov", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("durov_", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("du__rov", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("durov!", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("u/durov", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("joinchat", "telegram")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("https://t.me/joinchat/AbCdEf")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("https://t.me/c/123456789")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("https://t.me/+AbCdEf")).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef({ platform: "telegram", handle: "du__rov" })).toThrow(
      InvalidReferenceError,
    );
    expect(() => parseAccountRef({ platform: "telegram", id: "durov" })).toThrow(
      /needs a channel handle/u,
    );
  });
});

describe("Nostr references", () => {
  /** Public profile from the NIP-19 examples. */
  const key = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
  const npub = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
  const nprofile =
    "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
  const note = nostrURI(key, "post").slice("nostr:".length);

  it("decodes hex, npub and nprofile to the same key, with the profile's relay hints", () => {
    expect(decodeNostr(key.toUpperCase(), "account")).toEqual({ id: key, relays: [] });
    expect(decodeNostr(`nostr:${npub}`, "account")).toEqual({ id: key, relays: [] });
    expect(decodeNostr(nprofile, "account")).toEqual({
      id: key,
      relays: ["wss://r.x.com", "wss://djbas.sadkb.com"],
    });
    expect(nostrURI(nprofile, "account")).toBe(`nostr:${npub}`);
  });

  it("infers the platform from an entity and keeps it in the reference", () => {
    expect(parseAccountRef(`nostr:${nprofile}`)).toEqual({ platform: "nostr", id: nprofile });
    expect(parsePostRef(`nostr:${note}`)).toEqual({ platform: "nostr", id: note });
    expect(parseThreadRef(note)).toEqual({ platform: "nostr", id: note });
    expect(parsePostRef(key.toUpperCase(), "nostr")).toEqual({ platform: "nostr", id: key });
    expect(parseAccountRef("_@example.com", "nostr")).toEqual({
      platform: "nostr",
      handle: "_@example.com",
    });
  });

  it("wants a platform for hex and name@domain", () => {
    expect(() => parsePostRef(key)).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef("bob@example.com")).toThrow(InvalidReferenceError);
  });

  it("refuses the wrong entity, a broken checksum and a malformed address", () => {
    expect(() => parsePostRef(npub)).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef(note)).toThrow(InvalidReferenceError);
    expect(() => parseAccountRef(`${npub.slice(0, -1)}q`)).toThrow(InvalidReferenceError);
    for (const address of ["bob@localhost", "bob@127.0.0.1", "bob@a.com/x", "a b@a.com"]) {
      expect(() => parseAccountRef(address, "nostr")).toThrow(InvalidReferenceError);
    }
  });

  it("doesn't repeat a private key in the refusal", () => {
    const nsec = "nsec1vlnotakey";
    expect(() => parseAccountRef(nsec)).toThrow(/^(?!.*nsec1vl).*Not a Nostr account/u);
  });
});
