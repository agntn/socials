/** Turns what a person pastes, a URL or a bare id, into a reference a provider can use. */

import { discourseHosts } from "./discourse.ts";
import { InvalidReferenceError } from "./errors.ts";
import { decodeNostr, parseNip05, stripNostr } from "./nostr.ts";
import { isStackExchangeSite } from "./stackexchange.ts";
import {
  platforms,
  type AccountRef,
  type Platform,
  type PostRef,
  type ThreadRef,
} from "./types.ts";

/** What a URL points at, as far as its shape tells. */
interface Target {
  host?: string;
  post?: { id: string; threadId?: string };
  thread?: string;
  account?: { handle?: string; id?: string };
}

/** A target together with the platform its host belongs to. */
interface Located extends Target {
  platform: Platform;
}

/** Hostnames per platform, proxies included: a link through fxtwitter.com is still an X post. */
const HOSTS: Readonly<Record<string, Platform>> = {
  "x.com": "x",
  "twitter.com": "x",
  "fxtwitter.com": "x",
  "fixupx.com": "x",
  "vxtwitter.com": "x",
  "fixvx.com": "x",
  "reddit.com": "reddit",
  "redd.it": "reddit",
  "bitcointalk.org": "bitcointalk",
  "stacker.news": "stackernews",
  "news.ycombinator.com": "hackernews",
  "t.me": "telegram",
  "telegram.me": "telegram",
};

/** First path segments that are pages of the site, not accounts. */
const RESERVED: readonly string[] = [
  "i",
  "home",
  "explore",
  "search",
  "settings",
  "notifications",
  "messages",
  "hashtag",
  "items",
  "top",
  "recent",
  "random",
  "rewards",
  "territory",
  "stackers",
];

/** Five is the minimum for a basic username. Collectible ones can have four. */
const TELEGRAM_USERNAME = /^[A-Za-z][A-Za-z0-9_]{2,30}[A-Za-z0-9]$/u;
const TELEGRAM_MESSAGE = /^[1-9]\d{0,9}$/u;

/** Input that says it is Nostr: a `nostr:` URI or a NIP-19 entity. `nsec` is here to be refused. */
const NOSTR_ENTITY = /^(?:nostr:|(?:note|nevent|npub|nprofile|nsec)1[\da-z]+$)/iu;

/** t.me paths for pages and private invites; none of them is a public channel. */
const TELEGRAM_ROUTES: readonly string[] = [
  "addemoji",
  "addlist",
  "addproxy",
  "addstickers",
  "addtheme",
  "bg",
  "boost",
  "c",
  "confirmphone",
  "contact",
  "giftcode",
  "invoice",
  "iv",
  "joinchat",
  "login",
  "proxy",
  "s",
  "setlanguage",
  "share",
  "socks",
  "web",
  "z",
];

/** What a handle may look like, so one can go into a URL path without a second look. */
const HANDLE: Readonly<Record<Platform, RegExp>> = {
  x: /^\w{1,15}$/u,
  reddit: /^[\w-]{2,32}$/u,
  /** Forum names carry spaces, dots and non-Latin letters; providers percent-encode them. */
  bitcointalk: /^[^\s/?#][^/?#\n]{0,63}$/u,
  stackernews: /^\w{1,32}$/u,
  hackernews: /^[\w-]{1,32}$/u,
  telegram: TELEGRAM_USERNAME,
  discourse: /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,59}$/u,
  /** Display names, which repeat. The provider asks for the number instead. */
  stackexchange: /^[^/?#\n]{1,64}$/u,
  /** A NIP-05 address, which {@link checkedNostrAccount} checks along with `npub`. */
  nostr: /^[^\s/?#]+$/u,
};

const DIGITS = /^\d+$/u;
const REDDIT_ID = /^[a-z\d]+$/u;

/**
 * Checks a platform name that came from outside.
 *
 * @param value - Anything.
 * @returns {boolean} Whether it names a known platform.
 */
export function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (platforms as readonly string[]).includes(value);
}

function isTelegramChannel(value: string): boolean {
  return (
    TELEGRAM_USERNAME.test(value) &&
    !value.includes("__") &&
    !TELEGRAM_ROUTES.includes(value.toLowerCase())
  );
}

/**
 * Reads the account a single-segment path names, unless the segment is a page of the site.
 *
 * @param segments - Path segments of the URL.
 * @returns {Target} The account, or nothing.
 */
function profilePath(segments: readonly string[]): Target {
  const [first = ""] = segments;
  const handle = first.replace(/^@/u, "");
  if (segments.length !== 1 || first.startsWith("~") || RESERVED.includes(handle.toLowerCase())) {
    return {};
  }
  return { account: { handle } };
}

/**
 * Reads an item id as both the post and the thread it opens.
 *
 * @param id - The id, if the URL had one.
 * @returns {Target | undefined} The target, or nothing for a missing or malformed id.
 */
function item(id: string | null | undefined): Target | undefined {
  return id && DIGITS.test(id) ? { post: { id }, thread: id } : undefined;
}

/**
 * Finds the submission and comment ids in a Reddit path.
 *
 * @param url - The URL.
 * @param segments - Its path segments.
 * @returns {(string | undefined)[]} Submission id, then comment id; either may be absent.
 */
function redditIds(url: URL, segments: readonly string[]): (string | undefined)[] {
  const [first, second, third, fourth, , sixth] = segments;
  if (third === "comments" && (first === "r" || first === "user" || first === "u")) {
    return [fourth, sixth];
  }
  if (first === "comments") return [second, fourth];
  if (url.hostname.endsWith("redd.it")) return [first];
  return first === "gallery" && segments.length === 2 ? [second] : [];
}

function discourseTarget(url: URL): Target {
  const host = url.hostname;
  const path = url.pathname.replace(/\/$/u, "").replace(/\.json$/u, "");
  const handle = /^\/u\/([^/]+)/u.exec(path)?.[1];
  if (handle) return discourseProfile(host, handle);
  const id = /^\/posts\/([1-9]\d*)$/u.exec(path)?.[1];
  if (id) return { host, post: { id } };
  const [, topic, number = "1"] =
    /^\/t\/([1-9]\d*)(?:\/([1-9]\d*))?$/u.exec(path) ??
    /^\/t\/[^/]+\/([1-9]\d*)(?:\/([1-9]\d*))?$/u.exec(path) ??
    [];
  if (!topic) return {};
  return { host, post: { id: `${topic}/${number}`, threadId: topic }, thread: topic };
}

function discourseProfile(host: string, handle: string): Target {
  try {
    return { host, account: { handle: decodeURIComponent(handle) } };
  } catch {
    return {};
  }
}

/* The fragment names a comment or an answer. A long answer link has it in the path too. */
function stackExchangePost(url: URL, id: string): string {
  const [, comment, anchor] = /^#(?:comment(\d+)_\d+|(\d+))$/u.exec(url.hash) ?? [];
  if (comment !== undefined) return `comment${comment}`;
  return anchor ?? /^\/questions\/\d+\/[^/]+\/(\d+)/u.exec(url.pathname)?.[1] ?? id;
}

/* An `/a/<id>` link doesn't say which question it answers. The provider can ask. */
function stackExchangeTarget(url: URL): Target {
  const host = url.hostname;
  const [, kind, id] = /^\/(questions|q|a|users)\/([1-9]\d*)(?:\/|$)/u.exec(url.pathname) ?? [];
  if (id === undefined) return {};
  if (kind === "users") return { host, account: { id } };
  const post = stackExchangePost(url, id);
  return { host, thread: id, post: kind === "a" ? { id: post } : { id: post, threadId: id } };
}

const LOCATORS: Readonly<Record<Platform, (url: URL, segments: readonly string[]) => Target>> = {
  nostr: () => ({}),
  discourse: discourseTarget,
  stackexchange: stackExchangeTarget,
  x: (_, segments) => {
    const index = segments[0] === "i" && segments[1] === "web" ? 2 : 1;
    const id = segments[index + 1];
    if (segments[index] !== "status" || !id || !DIGITS.test(id)) return profilePath(segments);
    return { thread: id, post: { id, threadId: id } };
  },
  reddit: (url, segments) => {
    const [submission = "", comment = ""] = redditIds(url, segments);
    const [first, second] = segments;
    const profile =
      (first === "user" || first === "u") && second ? { account: { handle: second } } : {};
    if (!REDDIT_ID.test(submission)) return profile;
    const threadId = `t3_${submission}`;
    const id = REDDIT_ID.test(comment) ? `t1_${comment}` : threadId;
    return { ...profile, thread: threadId, post: { id, threadId } };
  },
  bitcointalk: (url) => {
    // SMF separates parameters with `;`, which `URLSearchParams` doesn't split on.
    const [, topic, message] = /[?;&]topic=(\d+)(?:\.msg(\d+))?/u.exec(url.search) ?? [];
    const profile = /[?;&]u=(\d+)/u.exec(url.search)?.[1];
    if (!topic) return profile ? { account: { id: profile } } : {};
    return message ? { thread: topic, post: { id: message, threadId: topic } } : { thread: topic };
  },
  stackernews: (_, segments) => {
    const [first, second] = segments;
    return (first === "items" ? item(second) : undefined) ?? profilePath(segments);
  },
  hackernews: (url, segments) => {
    const id = url.searchParams.get("id");
    if (segments[0] === "user" && id) return { account: { handle: id } };
    return (segments[0] === "item" ? item(id) : undefined) ?? {};
  },
  telegram: (_, segments) => {
    const path = segments[0] === "s" ? segments.slice(1) : segments;
    const [handle = "", id = ""] = path;
    if (!isTelegramChannel(handle)) return {};
    if (path.length === 1) return { account: { handle } };
    return path.length === 2 && TELEGRAM_MESSAGE.test(id)
      ? { post: { id: `${handle}/${id}` } }
      : {};
  },
};

function platformOf(host: string): Platform | undefined {
  if (discourseHosts.some((known) => known === host)) return "discourse";
  if (isStackExchangeSite(host)) return "stackexchange";
  return Object.hasOwn(HOSTS, host) ? HOSTS[host] : undefined;
}

/**
 * Parses input as a URL on a known platform.
 *
 * @param input - Whatever the caller passed.
 * @returns {Located | undefined} What the URL points at, or nothing when it isn't such a URL.
 */
function fromUrl(input: string): Located | undefined {
  if (!/^https?:\/\//iu.test(input) || !URL.canParse(input)) return undefined;
  const url = new URL(input);
  const host = url.hostname.toLowerCase().replace(/^(?:www|old|new|mobile|m|api)\./u, "");
  const platform = platformOf(host);
  if (!platform) return undefined;
  if (platform === "discourse" || platform === "stackexchange") url.hostname = host;
  return { platform, ...LOCATORS[platform](url, url.pathname.split("/").filter(Boolean)) };
}

/**
 * Refuses input that is neither a known URL nor accompanied by a platform.
 *
 * @param input - The bare id or handle.
 * @param wanted - What the caller asked for and the platform option.
 * @returns {Platform} The platform.
 * @throws {InvalidReferenceError} When the URL points at something else, or the platform is missing.
 */
function bareInput(
  input: string,
  wanted: Readonly<{ kind: string; found: Platform | undefined; platform: Platform | undefined }>,
): Platform {
  const { kind, found, platform } = wanted;
  if (found) {
    throw new InvalidReferenceError(
      `${input} is on ${found} but doesn't point at ${kind === "account" ? "an" : "a"} ${kind}`,
    );
  }
  if (platform) return platform;
  if (NOSTR_ENTITY.test(input)) return "nostr";
  throw new InvalidReferenceError(
    `${JSON.stringify(input)} isn't ${kind === "account" ? "a profile" : `a ${kind}`} URL on a known platform. Pass a full URL, or the id with \`platform\` (${platforms.join(", ")}).`,
  );
}

/** How each platform writes a bare post id, and what the match yields. */
const BARE_POST: Readonly<
  Record<Platform, (id: string) => { id: string; threadId?: string } | undefined>
> = {
  x: (id) => item(id)?.post,
  stackernews: (id) => item(id)?.post,
  hackernews: (id) => item(id)?.post,
  discourse: (id) => {
    const match = /^([1-9]\d*)(?:\/([1-9]\d*))?$/u.exec(id);
    if (!match) return undefined;
    return match[2] ? { id, threadId: match[1] } : { id };
  },
  reddit: (id) => {
    const [, kind = "t3", bare] = /^(?:(t[13])_)?([a-z\d]+)$/u.exec(id) ?? [];
    return bare ? { id: `${kind}_${bare}` } : undefined;
  },
  stackexchange: (id) => (/^(?:comment)?[1-9]\d*$/u.test(id) ? { id } : undefined),
  // `5218972.msg53649803` as the forum writes it, or the message id alone.
  bitcointalk: (id) => {
    const [, topic, message] = /^(?:(\d+)\.)?(?:msg)?(\d+)$/u.exec(id) ?? [];
    if (!message) return undefined;
    return topic ? { id: message, threadId: topic } : { id: message };
  },
  telegram: (id) => {
    telegramPost(id);
    return { id };
  },
  nostr: (id) => {
    const hex = decodeNostr(id, "post").id;
    const bare = stripNostr(id);
    return { id: bare.length === 64 ? hex : bare };
  },
};

/**
 * Checks a public Telegram channel username.
 *
 * @param value - Channel username, without `@` or a URL.
 * @returns {string} The same username.
 * @throws {InvalidReferenceError} When it isn't a public channel username.
 */
export function telegramChannel(value: string): string {
  if (!isTelegramChannel(value)) {
    throw new InvalidReferenceError(`${JSON.stringify(value)} isn't a public Telegram channel`);
  }
  return value;
}

/**
 * Splits a Telegram post id into its channel and message number.
 *
 * @param value - `channel/message`, as a post reference stores it.
 * @returns {{ channel: string; id: string }} The channel and numeric message id.
 * @throws {InvalidReferenceError} When it isn't a public channel post.
 */
export function telegramPost(value: string): { channel: string; id: string } {
  const [channel = "", id = "", ...rest] = value.split("/");
  if (rest.length || !isTelegramChannel(channel) || !TELEGRAM_MESSAGE.test(id)) {
    throw new InvalidReferenceError(`${JSON.stringify(value)} isn't a post id on telegram`);
  }
  return { channel, id };
}

/**
 * Shapes a bare post id the way the platform writes it.
 *
 * @param id - The id as typed.
 * @param platform - The platform it belongs to.
 * @returns {{ id: string; threadId?: string }} The id, and the thread when the input carried one.
 * @throws {InvalidReferenceError} When the id can't be one of this platform's.
 */
function barePost(id: string, platform: Platform): { id: string; threadId?: string } {
  const post = BARE_POST[platform](id);
  if (!post)
    throw new InvalidReferenceError(`${JSON.stringify(id)} isn't a post id on ${platform}`);
  return post;
}

/**
 * Resolves a post reference from a URL, a bare id or a ready reference.
 *
 * @param input - URL, id or reference.
 * @param platform - Platform of a bare id.
 * @returns {PostRef} The reference.
 * @throws {InvalidReferenceError} When the input doesn't name a post.
 */
export function parsePostRef(input: string | Readonly<PostRef>, platform?: Platform): PostRef {
  if (typeof input !== "string") {
    const post = barePost(input.id, input.platform);
    return { ...post, ...input, id: post.id };
  }
  const text = input.trim();
  const located = fromUrl(text);
  if (located?.post) return { ...scope(located), ...located.post };
  const on = bareInput(text, { kind: "post", found: located?.platform, platform });
  return { platform: on, ...barePost(text, on) };
}

/**
 * Resolves a thread reference. A post URL stands for the thread that post belongs to.
 *
 * @param input - URL, id or reference.
 * @param platform - Platform of a bare id.
 * @returns {ThreadRef} The reference.
 * @throws {InvalidReferenceError} When the input doesn't name a thread.
 */
export function parseThreadRef(
  input: string | Readonly<ThreadRef>,
  platform?: Platform,
): ThreadRef {
  if (typeof input !== "string") {
    const ref = parseThreadRef(input.id, input.platform);
    return input.host === undefined ? ref : { ...ref, host: input.host };
  }
  const text = input.trim();
  const located = fromUrl(text);
  if (located?.thread) return { ...scope(located), id: located.thread };
  const on = bareInput(text, { kind: "thread", found: located?.platform, platform });
  return bareThread(text, on);
}

function bareThread(text: string, on: Platform): ThreadRef {
  if (on === "discourse" && !/^[1-9]\d*$/u.test(text)) {
    throw new InvalidReferenceError("A Discourse thread needs a numeric topic id");
  }
  if (on === "telegram" || (on === "stackexchange" && text.startsWith("comment"))) {
    throw new InvalidReferenceError(`${JSON.stringify(text)} isn't a thread id on ${on}`);
  }
  if (on !== "bitcointalk") return { platform: on, id: barePost(text, on).id };
  // A topic id may carry the page offset the forum appends, `5218972.40`.
  const topic = /^(\d+)(?:\.\d+)?$/u.exec(text)?.[1];
  if (topic) return { platform: on, id: topic };
  throw new InvalidReferenceError(`${JSON.stringify(text)} isn't a topic id on bitcointalk`);
}

/**
 * Checks an account reference before it reaches a URL.
 *
 * @param ref - The reference.
 * @returns {AccountRef} The same reference.
 * @throws {InvalidReferenceError} When it names nothing, or carries a name or id that can't be one.
 */
function checkedAccount(ref: Readonly<AccountRef>): AccountRef {
  const { handle, id, platform } = ref;
  if (handle === undefined && id === undefined) {
    throw new InvalidReferenceError("An account reference needs a handle or an id");
  }
  if (platform === "nostr") return checkedNostrAccount(ref);
  if (platform === "telegram") {
    if (handle === undefined) {
      throw new InvalidReferenceError("A Telegram account reference needs a channel handle");
    }
    telegramChannel(handle);
  }
  return checkedFields(ref);
}

function checkedFields(ref: Readonly<AccountRef>): AccountRef {
  const { handle, id, platform } = ref;
  if (handle !== undefined && !HANDLE[platform].test(handle)) {
    throw new InvalidReferenceError(
      `${JSON.stringify(handle)} isn't an account name on ${platform}`,
    );
  }
  if (id !== undefined && !/^[\w-]{1,32}$/u.test(id)) {
    throw new InvalidReferenceError(`${JSON.stringify(id)} isn't an account id`);
  }
  return { ...ref };
}

/**
 * Checks a Nostr account: `id` holds an `npub`, `nprofile` or hex key, `handle` a NIP-05 address
 * or an `npub`.
 *
 * @param ref - The reference.
 * @returns {AccountRef} The reference, without `nostr:` and with a hex key lowercased.
 * @throws {InvalidReferenceError} When either half is something else.
 */
function checkedNostrAccount(ref: Readonly<AccountRef>): AccountRef {
  const out = { ...ref };
  if (ref.id !== undefined) {
    const hex = decodeNostr(ref.id, "account").id;
    const bare = stripNostr(ref.id);
    out.id = bare.length === 64 ? hex : bare;
  }
  if (ref.handle !== undefined && !parseNip05(ref.handle)) {
    if (!NOSTR_ENTITY.test(ref.handle)) {
      throw new InvalidReferenceError(
        `${JSON.stringify(ref.handle)} isn't a name@domain address or an npub`,
      );
    }
    decodeNostr(ref.handle, "account");
    out.handle = stripNostr(ref.handle);
  }
  return out;
}

/**
 * Resolves an account reference from a profile URL, a handle or a ready reference.
 *
 * @param input - URL, handle (`@name` and `u/name` included) or reference.
 * @param platform - Platform of a bare handle.
 * @returns {AccountRef} The reference.
 * @throws {InvalidReferenceError} When the input doesn't name an account.
 */
export function parseAccountRef(
  input: string | Readonly<AccountRef>,
  platform?: Platform,
): AccountRef {
  if (typeof input !== "string") return checkedAccount(input);
  const text = input.trim();
  const located = fromUrl(text);
  if (located?.account) return checkedAccount({ ...scope(located), ...located.account });
  const on = bareInput(text, { kind: "account", found: located?.platform, platform });
  return bareAccount(text, on);
}

function scope({
  platform,
  host,
}: Readonly<Pick<Located, "platform" | "host">>): Pick<Located, "platform" | "host"> {
  return host === undefined ? { platform } : { platform, host };
}

function bareAccount(text: string, on: Platform): AccountRef {
  if (on === "x" && /^id:\d+$/u.test(text)) {
    return checkedAccount({ platform: on, id: text.slice(3) });
  }
  if (on === "telegram") return checkedAccount({ platform: on, handle: text.replace(/^@/u, "") });
  if (on === "nostr") {
    return checkedAccount(
      text.includes("@") ? { platform: on, handle: text } : { platform: on, id: text },
    );
  }
  const name = text.replace(/^(?:@|\/?u\/)/u, "");
  // A Bitcointalk profile is `u=<number>`; a name there is only good for the archive.
  const numbered = (on === "bitcointalk" || on === "stackexchange") && DIGITS.test(name);
  return checkedAccount(numbered ? { platform: on, id: name } : { platform: on, handle: name });
}
