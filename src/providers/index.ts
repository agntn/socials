/** Built-in providers: registry metadata plus the import that brings in each implementation. */

import type { ProviderEntry } from "../core/provider.ts";

/**
 * Fallback follows registration order within a platform, skipping explicit-only sources.
 *
 * A provider missing here is invisible to `create()`. Capabilities are declared here and nowhere
 * else; the class receives this entry, and a test checks every declared method exists.
 */
export const builtins: readonly ProviderEntry[] = [
  {
    key: "fxtwitter",
    platforms: ["x"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://api.fxtwitter.com",
    load: () => import("./fxtwitter.ts").then((module) => module.FxTwitter),
  },
  {
    key: "vxtwitter",
    platforms: ["x"],
    capabilities: ["post", "account"],
    defaultURL: "https://api.vxtwitter.com",
    load: () => import("./vxtwitter.ts").then((module) => module.VxTwitter),
  },
  {
    key: "syndication",
    platforms: ["x"],
    capabilities: ["post"],
    defaultURL: "https://cdn.syndication.twimg.com",
    load: () => import("./syndication.ts").then((module) => module.Syndication),
  },
  {
    key: "redditrss",
    platforms: ["reddit"],
    capabilities: ["post", "thread", "accountPosts", "search"],
    defaultURL: "https://www.reddit.com",
    load: () => import("./redditrss.ts").then((module) => module.RedditRss),
  },
  {
    key: "arcticshift",
    platforms: ["reddit"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://arctic-shift.photon-reddit.com",
    load: () => import("./arcticshift.ts").then((module) => module.ArcticShift),
  },
  {
    key: "pullpush",
    platforms: ["reddit"],
    capabilities: ["post", "thread", "accountPosts", "search"],
    defaultURL: "https://api.pullpush.io",
    load: () => import("./pullpush.ts").then((module) => module.PullPush),
  },
  {
    key: "bitcointalk",
    platforms: ["bitcointalk"],
    capabilities: ["post", "thread", "account", "accountPosts"],
    defaultURL: "https://bitcointalk.org",
    load: () => import("./bitcointalk.ts").then((module) => module.Bitcointalk),
  },
  {
    key: "ninjastic",
    platforms: ["bitcointalk"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://api.ninjastic.space",
    load: () => import("./ninjastic.ts").then((module) => module.Ninjastic),
  },
  {
    key: "stackernews",
    platforms: ["stackernews"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://stacker.news",
    load: () => import("./stackernews.ts").then((module) => module.StackerNews),
  },
  {
    key: "hackernews",
    platforms: ["hackernews"],
    capabilities: ["post", "account", "accountPosts"],
    defaultURL: "https://hacker-news.firebaseio.com",
    load: () => import("./hackernews.ts").then((module) => module.HackerNews),
  },
  {
    key: "hnalgolia",
    platforms: ["hackernews"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://hn.algolia.com",
    load: () => import("./hnalgolia.ts").then((module) => module.HnAlgolia),
  },
  {
    key: "telegram",
    platforms: ["telegram"],
    capabilities: ["post", "accountPosts", "search"],
    defaultURL: "https://t.me",
    load: () => import("./telegram.ts").then((module) => module.Telegram),
  },
  {
    key: "ica",
    platforms: ["telegram"],
    capabilities: ["post", "accountPosts"],
    defaultURL: "https://tg.i-c-a.su",
    explicitOnly: true,
    load: () => import("./ica.ts").then((module) => module.Ica),
  },
  {
    key: "discourse",
    platforms: ["discourse"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://forum.zcashcommunity.com",
    load: () => import("./discourse.ts").then((module) => module.Discourse),
  },
  {
    key: "stackexchange",
    platforms: ["stackexchange"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "https://api.stackexchange.com/2.3",
    envKey: "STACKEXCHANGE_API_KEY",
    keyOptional: true,
    load: () => import("./stackexchange.ts").then((module) => module.StackExchange),
  },
  {
    key: "nostr",
    platforms: ["nostr"],
    capabilities: ["post", "thread", "account", "accountPosts", "search"],
    defaultURL: "wss://relay.damus.io",
    load: () => import("./nostr.ts").then((module) => module.Nostr),
  },
];
