import { describe, expect, it } from "vite-plus/test";
import {
  InvalidReferenceError,
  parseAccountRef,
  parsePostRef,
  parseThreadRef,
} from "../src/index.ts";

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
  ] as const)("reads the bare id %s on %s", (id, platform, ref) => {
    expect(parsePostRef(id, platform)).toEqual(ref);
  });

  it("refuses a bare id without a platform, naming the platforms", () => {
    expect(() => parsePostRef("20")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("20")).toThrow(/x, reddit, bitcointalk, stackernews, hackernews/u);
  });

  it("refuses a profile URL where a post is asked for", () => {
    expect(() => parsePostRef("https://x.com/jack")).toThrow(/doesn't point at a post/u);
  });

  it("refuses an id that could walk the path of a request", () => {
    expect(() => parsePostRef("20/../../x", "x")).toThrow(InvalidReferenceError);
    expect(() => parsePostRef("../1", "hackernews")).toThrow(InvalidReferenceError);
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
});

describe("parseAccountRef", () => {
  it.each([
    ["https://x.com/jack", { platform: "x", handle: "jack" }],
    ["https://www.reddit.com/user/JuxtaposeLife/", { platform: "reddit", handle: "JuxtaposeLife" }],
    ["https://bitcointalk.org/index.php?action=profile;u=3", { platform: "bitcointalk", id: "3" }],
    ["https://stacker.news/k00b", { platform: "stackernews", handle: "k00b" }],
    ["https://news.ycombinator.com/user?id=pg", { platform: "hackernews", handle: "pg" }],
  ])("reads %s", (url, ref) => {
    expect(parseAccountRef(url)).toEqual(ref);
  });

  it.each([
    ["@jack", "x", { platform: "x", handle: "jack" }],
    ["u/JuxtaposeLife", "reddit", { platform: "reddit", handle: "JuxtaposeLife" }],
    ["3", "bitcointalk", { platform: "bitcointalk", id: "3" }],
    ["cicada 3301", "bitcointalk", { platform: "bitcointalk", handle: "cicada 3301" }],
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
});
