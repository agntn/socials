# @agntn/socials

[![npm version](https://npmx.dev/api/registry/badge/version/@agntn/socials)](https://npmx.dev/package/@agntn/socials)
[![npm downloads](https://npmx.dev/api/registry/badge/downloads/@agntn/socials)](https://npmx.dev/package/@agntn/socials)
[![license](https://npmx.dev/api/registry/badge/license/@agntn/socials)](https://npmx.dev/package/@agntn/socials)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/agntn/socials)

🗣️ Nine platforms, sixteen sources, zero API keys. You paste a link to a post, a thread or a profile, you get it back as text.

## Why?

X wants a paid key for one post. Reddit answers JSON with a 403 and its feeds with a rate limit. Bitcointalk has no API at all, only HTML in Windows-1252 that swears it's ISO-8859-1. Give that to an agent and the session goes into scraping.

This library knows which door is open on each platform. When one is shut, it tries the next. Public Telegram channels come from their t.me previews by default. A Telegram Desktop export needs no network at all.

## ✨ Features

- 🔗 **Paste a URL.** The link names the platform, so you don't have to.
- 🧱 **One shape.** A post is a post: author, time, permalink, text, counts.
- 🔀 **Fallback.** A source is down or throttled? The next one answers.
- 🗝️ **No keys.** No account either.
- 🧵 **Threads.** Reddit comments, forum topics, HN trees. You see who replied to whom, where the source knows.
- ⏪ **Newest first.** Start a 60 page topic from its last page.
- 🔎 **Search.** One platform per call, and the answer tells you how to get more.
- 🧼 **Plain text.** Forum HTML is flattened. Terminal escape codes a stranger posted are gone.
- 🤖 **Agent tools.** The same seven operations for Pi, OMP, MCP and the AI SDK.

## 📦 Install

```bash
pnpm add @agntn/socials
```

Node.js 26 or newer.

## 🚀 First call

```bash
npx @agntn/socials post https://x.com/jack/status/20
```

```text
@jack id 12 · 2006-03-21T20:50:14.000Z · x via fxtwitter
https://x.com/jack/status/20
id 20 · 19254 replies · 126458 reposts · 324943 likes · 8009 quotes

just setting up my twttr
```

No key, no config. See `x via fxtwitter`? That's the source that answered. After `pnpm add`, the bare command is `pnpm exec socials`, or install once with `pnpm add -g @agntn/socials`.

### Commands

| Command             | What it does                                 |
| ------------------- | -------------------------------------------- |
| `post <post>`       | One post, comment or forum message           |
| `thread <thread>`   | A thread: its root and the posts under it    |
| `account <account>` | A profile                                    |
| `posts <account>`   | What an account posted, newest first         |
| `search <query...>` | Posts matching a text. Requires `--platform` |
| `providers`         | Who serves which platform                    |
| `mcp`               | MCP server over stdio                        |

```bash
socials account "https://bitcointalk.org/index.php?action=profile;u=3"
```

```text
@satoshi · bitcointalk via bitcointalk
https://bitcointalk.org/index.php?action=profile;u=3
id 3 · joined 2009-11-19T19:12:39.000Z · 575 posts · reputation 9270

Founder
```

575 posts and he still outranks everyone. `reputation` is whatever the platform scores people in. Here that's merit. On Hacker News it's karma.

```bash
socials search --platform hackernews -n 2 bitcoin puzzle
```

```text
2 of 341 posts

---

@mrb · 2024-09-15T13:30:49.000Z · hackernews via hnalgolia
https://news.ycombinator.com/item?id=41547395
id 41547395 · 393 replies · 437 likes
Title: Bitcoin puzzle #66 was solved: 6.6 BTC (~$400k) withdrawn
Link: https://www.blockchain.com/explorer/addresses/btc/13zb1hQbWVsc2S7ZTZnP2G4undNNpdh5so

---

@dsr12 · 2018-02-04T06:57:51.000Z · hackernews via hnalgolia
https://news.ycombinator.com/item?id=16301714
id 16301714 · 11 replies · 108 likes
Title: A 3-Year-Old, $50k Bitcoin Puzzle Solved
Link: https://motherboard.vice.com/en_us/article/kzpqzz/heres-the-solution-to-the-3-year-old-dollar50000-bitcoin-puzzle

---

Next: the same query, provider hnalgolia, with cursor "1"
```

The last line is the next call. Pass that cursor with `--cursor` and the provider with `--provider`. A cursor only works where it was issued. `End of list.` means the provider has no next page.

A bare id needs `--platform`. A URL doesn't, and neither does a Nostr `note1`, `nevent1`, `npub1` or `nprofile1`, with or without `nostr:`. Hex ids and `name@domain` do. Use `-n` for the limit, `--newest-first` on a thread, and `--json` for the record instead of text. See `socials <command> --help`.

```bash
socials search --platform bitcointalk --author satoshi --since 2009-01-01T00:00:00Z --until 2010-01-01T00:00:00Z --oldest-first bitcoin
```

That's all of 2009. Midnight belongs to the next year. `searchPosts` takes `author`, `since`, `until` and `oldestFirst` on Bitcointalk. Repeat the same search with `cursor` for the next page. Unsupported filters now raise an error, including `community` outside Reddit.

On Reddit, `--kind comments` searches the replies. Often that's where the answer is. Give either archive an `--author` or `--community`. `--since` and `--until` work on `search` here too, and on `posts` for every platform.

On Telegram, `--author` picks the public channel. Yes, `telegram` twice:

```bash
socials search --platform telegram --author telegram widget
```

## 🧠 Library

```ts
import { create, getAccountPosts, getPost, getThread } from "@agntn/socials";

// A URL names its own platform. The first source that answers wins.
const post = await getPost("https://x.com/jack/status/20");

// A bare id needs the platform. `newestFirst` starts a long topic from its last page.
const topic = await getThread("5218972", { platform: "bitcointalk", newestFirst: true });

// Lists come in slices. Pass `nextCursor` back, to the provider that issued it.
const first = await getAccountPosts("pg", { platform: "hackernews", limit: 5 });
const provider = first.posts[0]?.provider;
const next = await getAccountPosts("pg", {
  platform: "hackernews",
  provider,
  cursor: first.nextCursor,
});

// Or skip the routing and talk to one source.
const archive = await create("ninjastic");
const found = await archive.searchPosts?.({ platform: "bitcointalk", text: "puzzle 135" });
```

That's most of it. There is also `getAccount` and `searchPosts`. Every post carries `provider`, so you know who to ask for the next slice. A provider has only the methods it can serve, hence the `?.`. Errors are `SocialsError` subclasses: `NotFoundError`, `RateLimitError`, `InvalidReferenceError` and a few more. You can guess which is which.

For a Telegram Desktop JSON export (up to 32 MiB), pick the chat first. Message 17 has plenty of namesakes in the other chats.

```ts
import { readTelegramExport } from "@agntn/socials";

const messages = await readTelegramExport({
  file: "result.json",
  chatId: "42",
  messageIds: ["17", "23"],
});
```

See the [exports](./src/index.ts), [result types](./src/core/types.ts) and [errors](./src/core/errors.ts).

## 🗺️ Providers

| Provider        | Platform       | Post | Thread | Account | Account posts | Search | What it is                                  |
| --------------- | -------------- | ---- | ------ | ------- | ------------- | ------ | ------------------------------------------- |
| `fxtwitter`     | X              | ✓    | ✓      | ✓       | ✓             | ✓      | FxTwitter, a public proxy with a JSON API   |
| `vxtwitter`     | X              | ✓    |        | ✓       |               |        | VxTwitter, a second proxy, independent      |
| `syndication`   | X              | ✓    |        |         |               |        | X's own CDN behind embedded posts           |
| `redditrss`     | Reddit         | ✓    | ✓      |         | ✓             | ✓      | Reddit's Atom feeds, live but rate limited  |
| `arcticshift`   | Reddit         | ✓    | ✓      | ✓       | ✓             | ✓      | Arctic Shift, an archive with scores        |
| `pullpush`      | Reddit         | ✓    | ✓      |         | ✓             | ✓      | PullPush, an archive for older threads      |
| `bitcointalk`   | Bitcointalk    | ✓    | ✓      | ✓       | ✓             |        | The forum's own pages, as a guest sees them |
| `ninjastic`     | Bitcointalk    | ✓    | ✓      | ✓       | ✓             | ✓      | Ninjastic, an archive with an API           |
| `stackernews`   | Stacker News   | ✓    | ✓      | ✓       | ✓             | ✓      | The site's own GraphQL endpoint             |
| `hackernews`    | Hacker News    | ✓    |        | ✓       | ✓             |        | The official Firebase API                   |
| `hnalgolia`     | Hacker News    | ✓    | ✓      | ✓       | ✓             | ✓      | HN Search, with whole comment trees         |
| `telegram`      | Telegram       | ✓    |        |         | ✓             | ✓      | Public t.me widgets and channel previews    |
| `ica`           | Telegram       | ✓    |        |         | ✓             |        | tg.i-c-a.su media links, `--provider ica`   |
| `discourse`     | Discourse      | ✓    | ✓      | ✓       | ✓             | ✓      | Public Discourse forums over their JSON     |
| `stackexchange` | Stack Exchange | ✓    | ✓      | ✓       | ✓             | ✓      | The official API, 300 requests a day        |
| `nostr`         | Nostr          | ✓    | ✓      | ✓       | ✓             | ✓      | Public relays, signatures not checked       |

Fallback follows this order within a platform but skips `ica` unless you name it. Bitcointalk finds a profile by its `u=` number, and Ninjastic by forum name. Give either and the right one answers.

Missing a reply on X? `thread` shows the replies FxTwitter returns. Try `post` with the reply's URL.

Nostr is read only, and everything from it says `unverified: true`. Search goes to `wss://search.nos.today`. To pick your own relays, pass `config.relays` or `config.baseURL`, `--relay` in the CLI or `relays` in a tool. Then search uses those too and they need NIP-50.

Reddit's feeds allow about one request every half minute. Past that you get a `RateLimitError` with `retryAfter`, or one of the archives answers instead. FxTwitter sometimes says 404 for an account that exists. That's what the second proxy is for.

See the [provider implementations](./src/providers).

## 🤖 Agents

```bash
pi install npm:@agntn/socials
omp install @agntn/socials
socials mcp
```

```json
{
  "mcpServers": {
    "socials": {
      "command": "npx",
      "args": ["-y", "@agntn/socials", "mcp"]
    }
  }
}
```

Pi and OMP register the same [read-only tools](./src/tools.ts), and `socials mcp` serves them over stdio. Set `SOCIALS_TELEGRAM_EXPORT` only if the host may read messages from that file with `socials_telegram_messages`.

To combine the same definitions with other `@agntn/tools` packages, import the array directly:

```ts
import { socialsTools } from "@agntn/socials/tools";
```

For the AI SDK, install the `ai` peer dependency:

```ts
import { socialsAiTools } from "@agntn/socials/ai";
```

### Follow a conversation

Let the client do the refreshing. With MCP Events, subscribe to `socials.thread.replied` with `{"provider":"hnalgolia","target":"8863"}`. For `socials.account.posted`, use an account as the target. For `socials.post.created`, use your search text.

The first check sets your starting point. A pinned post moving up the page isn't news. Keep the event cursor, not a page number. If the server restarts or loses sight of your place, `truncated` tells you to check what you missed.

A reply doesn't need a server of its own. Mix `...createSocialsEvents()` with your other events. Keep the same definitions between requests so cursors still work.

```ts
import { createSocialsEvents } from "@agntn/socials/events";
import { createEventExtensions, type EventDefinition } from "@agntn/tools/events";

function hostEvents(otherEvents: readonly EventDefinition[]) {
  return createEventExtensions([...otherEvents, ...createSocialsEvents()], {
    maxSubscriptions: 50,
  });
}
```

## 🚫 What this does not do

It reads. Posting, replying and liking need a logged-in account, and none of these sources takes one. Searching the web is [@agntn/web](https://github.com/agntn/web). Old snapshots of a deleted post are [@agntn/archives](https://github.com/agntn/archives).

## 🧩 Adding a provider

A provider is one class and one entry in the [built-in list](./src/providers/index.ts). Copy the smallest one, [`syndication.ts`](./src/providers/syndication.ts), and record a real response for its test.

## 🛠️ Development

```bash
pnpm install
pnpm test        # recorded responses, no network
pnpm lint        # builds first, then oxlint and oxfmt
pnpm typecheck   # src, extensions and tests
pnpm build       # dist/ through obuild
```

## 💛 Thanks

Built with help from [Claude for Open Source](https://claude.com/contact-sales/claude-for-oss) and [Codex for Open Source](https://developers.openai.com/community/codex-for-oss). And thanks to the people who run FxTwitter, VxTwitter, Arctic Shift, PullPush, Ninjastic, HN Search and tg.i-c-a.su for free.

## 📄 License

[MIT](./LICENSE)
