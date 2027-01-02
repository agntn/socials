/** Socials: one shape for posts, threads and accounts, whichever platform they live on. */

/** Every platform the library knows, in the order the docs and tools list them. */
export const platforms = [
  "x",
  "reddit",
  "bitcointalk",
  "stackernews",
  "hackernews",
  "telegram",
  "discourse",
  "stackexchange",
  "nostr",
] as const;

/** A network of accounts and posts. A provider is one source that serves a platform. */
export type Platform = (typeof platforms)[number];

interface ForumScope {
  /** Discourse and Stack Exchange ids belong to one site. Stack Exchange has no default. */
  host?: string;
}

/**
 * Points at one post.
 *
 * `id` is the platform's own: an X status id, a Reddit fullname (`t3_…` for a submission, `t1_…`
 * for a comment), a Bitcointalk message id, a Stacker News or Hacker News item id, or a Telegram
 * `channel/message`. On Discourse, use a post id or `topicId/postNumber`.
 * Stack Exchange numbers questions and answers together; a comment is `comment21`.
 */
export interface PostRef extends ForumScope {
  platform: Platform;
  id: string;
  /** The thread the post sits in. Bitcointalk itself can't find a message without its topic. */
  threadId?: string;
}

/** Points at one thread by the id of its root: a topic, a submission, a story or a status. */
export interface ThreadRef extends ForumScope {
  platform: Platform;
  id: string;
}

/**
 * Points at one account. Which half a provider needs depends on the source: Bitcointalk profiles go
 * by numeric `id`, the Ninjastic archive of the same forum by `handle`; Telegram channels go by
 * their public `handle`.
 */
export interface AccountRef extends ForumScope {
  platform: Platform;
  handle?: string;
  id?: string;
}

/** Who wrote a post, as far as the post itself says. */
export interface PostAuthor {
  /** The name the platform shows in a mention or a profile URL. */
  handle: string;
  id?: string;
  /** Display name, where the platform keeps one apart from the handle. */
  name?: string;
  url?: string;
}

/** One attachment of a post. */
export interface PostMedia {
  type: "photo" | "video" | "gif" | "link";
  url: string;
}

/** What is left of the source's request allowance after this answer. */
export interface Quota {
  max: number;
  remaining: number;
}

/** One post, reply or comment. Counts are absent when the source doesn't report them. */
export interface Post {
  /** Nostr event ids and signatures haven't been checked. */
  unverified?: true;
  platform: Platform;
  /** The provider that answered. */
  provider: string;
  id: string;
  /** Permalink on the platform itself, never on the proxy that served it. */
  url: string;
  author: PostAuthor;
  /** The account that passed the post on. */
  repostedBy?: PostAuthor;
  /** Plain text. HTML sources are flattened, Markdown sources stay as written. */
  text: string;
  /** Set when the source gives us a preview and keeps the rest. */
  isPreview?: boolean;
  /** Title of a submission, story or topic; a reply usually has none. */
  title?: string;
  /** ISO 8601, UTC. */
  createdAt?: string;
  /** ISO 8601, UTC, when the source shows the post was edited. */
  editedAt?: string;
  /** Id of the thread's root post or topic. */
  threadId?: string;
  /** Id of the post this one answers. */
  replyToId?: string;
  /** Subreddit, board, territory or site the post sits in. */
  community?: string;
  /** The link a submission points at, when it isn't a text post. */
  link?: string;
  replies?: number;
  reposts?: number;
  /** Likes, upvote score, points or sats, whatever the platform counts approval in. */
  likes?: number;
  quotes?: number;
  views?: number;
  media?: PostMedia[];
  /** On a post fetched by itself. A page carries its own. */
  quota?: Quota;
  /** The source's own record, kept on request only. */
  raw?: unknown;
}

/** A slice of posts and where the next one starts. */
export interface PostPage {
  /** Who issued the cursor when dates apply or no post is left to say so. */
  provider?: string;
  posts: Post[];
  /** Pass back as `cursor` for the next slice; absent on the last one. */
  nextCursor?: string;
  /** Size of the whole list, when the source reports it. */
  total?: number;
  quota?: Quota;
}

/** A thread: its root, where the source returns one, and a slice of the posts under it. */
export interface Thread extends PostPage {
  platform: Platform;
  provider: string;
  id: string;
  url: string;
  title?: string;
  /** The opening post. Absent when a later slice of a long topic no longer carries it. */
  root?: Post;
  /** The author's numbering suggests gaps on this page. */
  incomplete?: { expected: number; seen: number[] };
}

/** One account. */
export interface Account {
  /** Nostr metadata comes from a relay, not a verified signature. */
  unverified?: true;
  platform: Platform;
  provider: string;
  handle: string;
  id?: string;
  name?: string;
  url: string;
  description?: string;
  /** ISO 8601, UTC. */
  createdAt?: string;
  followers?: number;
  following?: number;
  /** Posts and comments the account has written. */
  posts?: number;
  /** Karma, merit or stacked sats, whatever the platform scores an account in. */
  reputation?: number;
  verified?: boolean;
  quota?: Quota;
  raw?: unknown;
}

interface ArchiveWindow {
  /** Pick a Reddit archive feed. Both archives list submissions by default. */
  kind?: "posts" | "comments" | "both";
  /** Include posts at this UTC instant and later (ISO 8601 with Z). */
  since?: string;
  /** Stop just before this UTC instant (ISO 8601 with Z). */
  until?: string;
}

/** What to search for. */
export interface SearchQuery extends ArchiveWindow, ForumScope {
  platform: Platform;
  text: string;
  /** Keep a Reddit search inside one subreddit. */
  community?: string;
  /** Required on Telegram: the channel handle. On Reddit and Bitcointalk, a username rather than an id. */
  author?: string;
  /** Search just one part of a Reddit submission with Arctic Shift. Omit to search both. */
  field?: "title" | "selftext";
  /** Start with the earliest Bitcointalk match. */
  oldestFirst?: boolean;
}

/** Per-call transport settings. */
export interface RequestOptions {
  signal?: AbortSignal;
  /** Milliseconds before the request is abandoned. Default: the provider's, then 15 000. */
  timeout?: number;
  /** Keep the source's own record on each result as `raw`. */
  raw?: boolean;
}

/** Transport settings plus a window into a list. */
export interface PageOptions extends RequestOptions {
  /** How many posts to return. Sources page in their own sizes, so fewer or more may come back. */
  limit?: number;
  /** `nextCursor` of the previous slice. */
  cursor?: string;
}

/** Page options for an account timeline. */
export interface AccountPostsOptions extends PageOptions, ArchiveWindow {
  /** Include replies the account wrote on X. Off by default. */
  includeReplies?: boolean;
}

/** Page options for a thread. */
export interface ThreadOptions extends PageOptions {
  /** Start from the latest posts and walk back, where the source can. */
  newestFirst?: boolean;
}

/** How a provider instance is set up. */
export interface ProviderConfig {
  /** Nostr relays in fallback order. Hints can reorder this list, never extend it. */
  relays?: readonly string[];
  /** Hosts allowed to answer NIP-05 lookups instead of the built-in list. */
  nip05Domains?: readonly string[];
  /** Key or token for a source that needs one. Falls back to the provider's environment variable. */
  apiKey?: string;
  /** Replaces the source's public endpoint, for a mirror or a self-hosted instance. */
  baseURL?: string;
  timeout?: number;
  signal?: AbortSignal;
}

/** The operations a provider can serve. A `true` flag means the method exists. */
export interface ProviderCapabilities {
  post: boolean;
  thread: boolean;
  account: boolean;
  accountPosts: boolean;
  search: boolean;
}

/** One operation that routing can ask for. */
export type ProviderCapability = keyof ProviderCapabilities;

/** Every capability, in the order listings print them. */
export const capabilities = [
  "post",
  "thread",
  "account",
  "accountPosts",
  "search",
] as const satisfies readonly ProviderCapability[];
