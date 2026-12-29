/**
 * Tool executors behind the definitions in `tools.ts`, loaded on the first call.
 *
 * Each executor returns the text a model reads plus the structured result under `result`. An MCP
 * client sees only the text, so every fact a follow-up call needs is in it: ids, URLs, the cursor.
 * Post text comes from strangers; it leaves here stripped of control sequences.
 */

import { sanitizeLine, sanitizeText } from "@agntn/tools";
import { SocialsError } from "./core/errors.ts";
import { getAccount, getAccountPosts, getPost, getThread, searchPosts } from "./core/operations.ts";
import { isPlatform, parseAccountRef, parsePostRef, parseThreadRef } from "./core/refs.ts";
import { isReady, listProviders } from "./core/registry.ts";
import type {
  Account,
  AccountPostsOptions,
  Platform,
  Post,
  PostPage,
  ProviderConfig,
  Quota,
  SearchQuery,
  Thread,
} from "./core/types.ts";
import { readTelegramExport, type TelegramMessage } from "./telegram.ts";

/** Text for the model plus the structured result, shared by every tool surface. */
export interface ToolResult<Result> {
  content: Array<{ type: "text"; text: string }>;
  details: { result: Result };
}

/** A lone post is read whole, within reason. */
const POST_TEXT_LIMIT = 20_000;

/** In a list a long post gets a preview; the full text is one `socials_post_get` away. */
const LISTED_TEXT_LIMIT = 1500;

const RULE = "\n\n---\n\n";

/** Arguments every tool shares. Hosts send `""` and `0` for fields the model left out. */
export interface CommonArguments {
  platform?: string;
  provider?: string;
  limit?: number;
  cursor?: string;
  newestFirst?: boolean;
  relays?: readonly string[];
}

/** Options for the library call, with a host's empty placeholders taken out. */
interface Routing {
  platform?: Platform;
  provider?: string;
  limit?: number;
  cursor?: string;
  newestFirst?: boolean;
}

/**
 * Reads an optional argument, taking a host's placeholder for "not given".
 *
 * @param value - The argument as the tool received it.
 * @returns {T | undefined} The value, or nothing for `""`, `0`, `false` and a missing one.
 */
function given<T>(value: T | undefined): T | undefined {
  return value === "" || value === 0 || value === false ? undefined : value;
}

/**
 * Wraps text and a result in the shape every surface takes.
 *
 * @param text - What the model reads.
 * @param result - The structured result.
 * @returns {ToolResult<Result>} The tool result.
 */
function answer<Result>(text: string, result: Result): ToolResult<Result> {
  return { content: [{ type: "text", text }], details: { result } };
}

/**
 * Reads the optional arguments, treating a host's empty placeholders as absent.
 *
 * @param args - Arguments as the tool received them.
 * @returns {Routing} Options for the library call.
 * @throws {Error} When `platform` isn't one the library knows.
 */
function routing(args: Readonly<CommonArguments>): Routing {
  const platform = given(args.platform);
  if (platform !== undefined && !isPlatform(platform)) {
    throw new Error(`Unknown platform ${JSON.stringify(platform)}`);
  }
  return {
    platform,
    provider: given(args.provider),
    limit: given(args.limit),
    cursor: given(args.cursor),
    newestFirst: given(args.newestFirst),
  };
}

/** What a relay list adds to a call and to its `Next:` line. */
interface RelayChoice {
  config?: ProviderConfig;
  /** `, relays ["wss://…"]` with the URLs as sent, since a page without them asks others. */
  more: string;
}

/**
 * Points a call at the caller's relays.
 *
 * @param relays - Relay URLs. A host's empty list counts as none.
 * @param platform - Where the call goes.
 * @returns {RelayChoice} The provider settings and how the next page repeats them.
 * @throws {SocialsError} Outside Nostr, where nothing would read them.
 */
function relayChoice(relays: CommonArguments["relays"], platform: Platform): RelayChoice {
  if (relays === undefined || relays.length === 0) return { more: "" };
  if (platform !== "nostr") throw new SocialsError(`relays only work on nostr, not ${platform}`);
  const urls = relays.map((relay) => URL.parse(relay)?.href ?? relay);
  return { config: { relays }, more: `, relays ${JSON.stringify(urls)}` };
}

/**
 * Joins the facts that are there into one line.
 *
 * @param parts - Facts, absent ones included.
 * @returns {string} The line, sanitized.
 */
function line(parts: readonly (string | undefined)[]): string {
  return sanitizeLine(parts.filter((part) => part !== undefined && part !== "").join(" · "));
}

/**
 * Writes a fact with its label, when there is a value.
 *
 * @param label - What the value is.
 * @param value - The value.
 * @returns {string | undefined} `label value`, or nothing.
 */
function fact(label: string, value: string | number | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : `${label} ${value}`;
}

/**
 * Writes a count with its unit, when the source reported one.
 *
 * @param value - The count.
 * @param unit - What is counted.
 * @returns {string | undefined} `12 replies`, or nothing.
 */
function count(value: number | undefined, unit: string): string | undefined {
  return value === undefined ? undefined : `${value} ${unit}`;
}

/**
 * Says how much of the source's allowance is left, so a caller can stop before it runs out.
 *
 * @param quota - The allowance, when the source reports one.
 * @returns {string | undefined} `280 of 300 requests left`, or nothing.
 */
function allowance(quota: Readonly<Quota> | undefined): string | undefined {
  return quota && `${quota.remaining} of ${quota.max} requests left`;
}

/**
 * Shows a display name beside a handle, when it adds something.
 *
 * @param name - The display name.
 * @param handle - The handle.
 * @returns {string} ` (Name)`, or an empty string.
 */
function alias(name: string | undefined, handle: string): string {
  return name !== undefined && name !== handle ? ` (${name})` : "";
}

/**
 * Cuts text to a limit and says how much is missing.
 *
 * @param text - Post text.
 * @param limit - Characters to keep.
 * @returns {string} The text, with a note when it was cut.
 */
function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[cut, ${text.length - limit} more characters]`;
}

/**
 * Writes the lines above a post's text: who and when, where, and the facts a follow-up call needs.
 *
 * @param post - The post.
 * @returns {string[]} The lines.
 */
function header(post: Post): string[] {
  const { author, repostedBy } = post;
  const who = author.handle
    ? `@${author.handle}${alias(author.name, author.handle)}`
    : "unknown author";
  const thread = post.threadId === post.id ? undefined : post.threadId;
  return [
    line([
      [who, fact("id", author.id)].filter(Boolean).join(" "),
      repostedBy?.handle
        ? `reposted by @${repostedBy.handle}`
        : fact("reposted by id", repostedBy?.id),
      post.createdAt ?? "no date",
      `${post.platform} via ${post.provider}`,
      post.isPreview ? "preview only" : undefined,
      post.unverified ? "unverified event" : undefined,
    ]),
    sanitizeLine(post.url),
    line([
      fact("id", post.id),
      fact("thread", thread),
      fact("reply to", post.replyToId),
      fact("in", post.community),
      fact("edited", post.editedAt),
      count(post.replies, "replies"),
      count(post.reposts, "reposts"),
      count(post.likes, "likes"),
      count(post.quotes, "quotes"),
      count(post.views, "views"),
      allowance(post.quota),
    ]),
  ];
}

/**
 * Writes one post as a block: its header, title, link and media, then the text.
 *
 * @param post - The post.
 * @param limit - How much of its text to show.
 * @returns {string} The block.
 */
function describePost(post: Post, limit: number): string {
  const extras = [
    fact("Title:", post.title),
    fact("Link:", post.link),
    ...(post.media ?? []).map((media) => `Media: ${media.type} ${media.url}`),
  ].flatMap((extra) => (extra === undefined ? [] : [sanitizeLine(extra)]));
  const body = post.text ? [`\n${sanitizeText(clip(post.text, limit))}`] : [];
  return [...header(post), ...extras, ...body].join("\n");
}

/**
 * Writes a list of posts and, when there is more, the cursor that fetches it.
 *
 * @param page - The slice.
 * @param more - How the caller continues, for the `Next:` line.
 * @returns {string} The blocks, separated by rules.
 */
function describePage(page: PostPage, more: string): string {
  const blocks = page.posts.map((post) => describePost(post, LISTED_TEXT_LIMIT));
  const total = page.total === undefined ? "" : ` of ${page.total}`;
  const tail = page.nextCursor
    ? `Next: ${more} with cursor ${JSON.stringify(sanitizeLine(page.nextCursor))}`
    : "End of list.";
  const head = line([`${page.posts.length}${total} posts`, allowance(page.quota)]);
  return [head, ...blocks, tail].join(RULE);
}

/**
 * Names the provider a list came from, for the `Next:` line: a cursor only works where it was issued.
 *
 * @param page - The slice.
 * @param pinned - Source named by the caller, even on a page with no posts.
 * @returns {string} `, provider name,`, or an empty string if unknown.
 */
function issuer(page: PostPage, pinned?: string): string {
  const provider = page.posts[0]?.provider ?? page.provider ?? pinned;
  return provider ? `, provider ${provider},` : "";
}

/**
 * Fetches one post.
 *
 * @param args - The post and where to look for it.
 * @returns {Promise<ToolResult<Post>>} The post as text and as a record.
 */
export async function postGet(
  args: Readonly<CommonArguments & { post: string }>,
): Promise<ToolResult<Post>> {
  const options = routing(args);
  const { platform } = parsePostRef(args.post, options.platform);
  const { config } = relayChoice(args.relays, platform);
  const result = await getPost(args.post, { ...options, config });
  return answer(describePost(result, POST_TEXT_LIMIT), result);
}

/**
 * Fetches a thread.
 *
 * @param args - The thread, the window and where to look for it.
 * @returns {Promise<ToolResult<Thread>>} The root and a slice of the posts under it.
 */
export async function threadGet(
  args: Readonly<CommonArguments & { thread: string }>,
): Promise<ToolResult<Thread>> {
  const options = routing(args);
  const { platform } = parseThreadRef(args.thread, options.platform);
  const relays = relayChoice(args.relays, platform);
  const result = await getThread(args.thread, { ...options, config: relays.config });
  const { incomplete } = result;
  const head = [
    sanitizeLine(`Thread ${result.id}${result.title ? `: ${result.title}` : ""}`),
    sanitizeLine(result.url),
    `${result.platform} via ${result.provider}`,
    incomplete &&
      `Numbering suggests ${incomplete.expected} parts. On this page: ${incomplete.seen.join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n");
  const root = result.root ? [`Root post\n${describePost(result.root, LISTED_TEXT_LIMIT)}`] : [];
  const direction = options.newestFirst ? " and newestFirst" : "";
  const more = `the same thread${direction}${relays.more}, provider ${result.provider},`;
  return answer([head, ...root, describePage(result, more)].join(RULE), result);
}

/**
 * Fetches one account.
 *
 * @param args - The account and where to look for it.
 * @returns {Promise<ToolResult<Account>>} The account as text and as a record.
 */
export async function accountGet(
  args: Readonly<CommonArguments & { account: string }>,
): Promise<ToolResult<Account>> {
  const options = routing(args);
  const { platform } = parseAccountRef(args.account, options.platform);
  const { config } = relayChoice(args.relays, platform);
  const result = await getAccount(args.account, { ...options, config });
  const name = `@${result.handle}${alias(result.name, result.handle)}`;
  const lines = [
    line([name, `${result.platform} via ${result.provider}`]),
    sanitizeLine(result.url),
    line([
      fact("id", result.id),
      fact("joined", result.createdAt),
      count(result.followers, "followers"),
      count(result.following, "following"),
      count(result.posts, "posts"),
      fact("reputation", result.reputation),
      result.verified ? "verified" : undefined,
      result.unverified ? "unverified event" : undefined,
      allowance(result.quota),
    ]),
  ].filter((entry) => entry !== "");
  const about = result.description
    ? [`\n${sanitizeText(clip(result.description, LISTED_TEXT_LIMIT))}`]
    : [];
  return answer([...lines, ...about].join("\n"), result);
}

/**
 * Lists what an account posted.
 *
 * @param args - The account, the window and where to look for it.
 * @returns {Promise<ToolResult<PostPage>>} A slice of the account's posts.
 */
export async function accountPosts(
  args: Readonly<CommonArguments & AccountPostsOptions & { account: string }>,
): Promise<ToolResult<PostPage>> {
  const options = routing(args);
  const { platform } = parseAccountRef(args.account, options.platform);
  const relays = relayChoice(args.relays, platform);
  const result = await getAccountPosts(args.account, {
    ...options,
    config: relays.config,
    kind: given(args.kind),
    since: given(args.since),
    until: given(args.until),
    includeReplies: given(args.includeReplies),
  });
  const next = [
    "the same account",
    fact("kind", args.kind),
    fact("since", args.since),
    fact("until", args.until),
  ]
    .filter(Boolean)
    .join(", ");
  const more = next + relays.more + issuer(result, args.provider);
  return answer(describePage(result, more), result);
}

/**
 * Searches posts on one platform.
 *
 * @param args - The query, the platform and the window.
 * @returns {Promise<ToolResult<PostPage>>} A slice of the matches.
 */
export async function postSearch(
  args: Readonly<
    CommonArguments & { query: string; platform: string } & Omit<SearchQuery, "text" | "platform">
  >,
): Promise<ToolResult<PostPage>> {
  const { platform, ...options } = routing(args);
  if (!platform) throw new Error("Search needs a platform");
  const relays = relayChoice(args.relays, platform);
  const result = await searchPosts(args.query, {
    ...options,
    config: relays.config,
    platform,
    community: given(args.community),
    host: given(args.host),
    kind: given(args.kind),
    field: given(args.field),
    author: given(args.author),
    since: given(args.since),
    until: given(args.until),
    oldestFirst: given(args.oldestFirst),
  });
  return answer(
    describePage(result, `the same query, filters and sort order${relays.more}${issuer(result)}`),
    result,
  );
}

/** One provider as the listing tool reports it. */
export interface ProviderListing {
  name: string;
  platforms: readonly Platform[];
  capabilities: readonly string[];
  url: string;
  /** Environment variable for the key, when the source needs one. */
  envKey?: string;
  keyOptional?: boolean;
  /** Whether a call can reach it now: no key needed, an optional one, or the key is set. */
  ready: boolean;
  explicitOnly?: boolean;
}

/**
 * Says what a provider needs before a call can reach it.
 *
 * @param provider - The listing entry.
 * @returns {string} `no key`, or the variable and whether it is set or optional.
 */
function keyState(provider: Readonly<ProviderListing>): string {
  if (provider.envKey === undefined) return "no key";
  if (provider.keyOptional) return `no key needed, ${provider.envKey} raises the quota`;
  return `key ${provider.envKey} ${provider.ready ? "set" : "missing"}`;
}

/**
 * Lists the providers and marks the ones a call would skip.
 *
 * @param args - An optional platform to keep to.
 * @returns {ToolResult<ProviderListing[]>} One line per provider.
 */
export function providersList(
  args: Readonly<{ platform?: string }>,
): ToolResult<ProviderListing[]> {
  const { platform } = routing(args);
  const result = listProviders()
    .filter((meta) => platform === undefined || meta.platforms.includes(platform))
    .map((meta): ProviderListing => ({
      name: meta.key,
      platforms: meta.platforms,
      capabilities: meta.capabilities,
      url: meta.defaultURL,
      ...(meta.explicitOnly ? { explicitOnly: true } : {}),
      ...(meta.envKey === undefined ? {} : { envKey: meta.envKey }),
      ...(meta.keyOptional ? { keyOptional: true } : {}),
      ready: isReady(meta),
    }));
  const lines = result.map((provider) =>
    line([
      provider.name,
      provider.platforms.join(", "),
      provider.capabilities.join(", "),
      keyState(provider),
      provider.explicitOnly ? "by name only" : undefined,
      provider.url,
    ]),
  );
  return answer(lines.length > 0 ? lines.join("\n") : "No providers for that platform.", result);
}

/**
 * Only the host chooses which file the tool can read.
 * @param args - Chat and message IDs.
 * @returns {Promise<ToolResult<TelegramMessage[]>>} Selected messages.
 */
export async function telegramMessages(
  args: Readonly<{ chatId: string; messageIds: string; chatType?: string }>,
): Promise<ToolResult<TelegramMessage[]>> {
  const file = process.env["SOCIALS_TELEGRAM_EXPORT"];
  if (!file) throw new SocialsError("Set SOCIALS_TELEGRAM_EXPORT to a Telegram Desktop JSON file");
  const messages = await readTelegramExport({
    file,
    chatId: args.chatId,
    chatType: given(args.chatType),
    messageIds: args.messageIds.split(","),
  });
  const result = messages.map((item) => ({ ...item, file: "SOCIALS_TELEGRAM_EXPORT" }));
  return answer(result.map((item) => sanitizeText(JSON.stringify(item))).join("\n"), result);
}
