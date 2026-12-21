/**
 * Arctic Shift: a public archive of Reddit with the fields the feeds leave out, scores and reply
 * parents among them. It trails live Reddit by minutes to hours, so it comes second.
 */

import { pause, query } from "../core/client.ts";
import { dateWindow } from "../core/date-window.ts";
import {
  HTTPError,
  InvalidReferenceError,
  NotFoundError,
  RateLimitError,
  ResponseError,
} from "../core/errors.ts";
import { Provider, type ProviderMeta } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  isoFromSeconds,
  number,
  records,
  string,
  text,
  when,
} from "../core/text.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  ProviderConfig,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 25, max: 100 } as const;

/** The archive's words for a query that ran out of time. */
const GAVE_UP = /timeout|timed out|slow down/iu;

/** Its docs say a second try often lands. */
const RETRY_PAUSE_MS = 1000;

/**
 * Tells a busy archive from a bad request.
 *
 * @param error - Anything a request threw.
 * @returns {boolean} True for the 422 the archive sends when a query ran out of time.
 */
function gaveUp(error: unknown): error is HTTPError {
  return error instanceof HTTPError && error.statusCode === 422 && GAVE_UP.test(error.reason ?? "");
}

/**
 * Strips the `t3_` or `t1_` prefix a fullname carries.
 *
 * @param fullname - A Reddit fullname or a bare id.
 * @returns {string} The bare id.
 */
function bare(fullname: string): string {
  return fullname.replace(/^t\d_/u, "");
}

/**
 * Turns the time of the last post of a slice into the cursor for the next.
 *
 * @param posts - The slice.
 * @param limit - How many were asked for.
 * @returns {string | undefined} Seconds since the epoch, or nothing when the slice came up short.
 */
function timeCursor(posts: readonly Post[], limit: number): string | undefined {
  const last = posts.at(-1)?.createdAt;
  return posts.length >= limit && last ? String(Date.parse(last) / 1000) : undefined;
}

type Stream = "posts" | "comments";
type Filters = Readonly<
  Pick<SearchQuery, "author" | "community" | "kind" | "field" | "since" | "until"> & {
    text?: string;
  }
>;

function searchScope(search: Readonly<SearchQuery>) {
  const { community } = search;
  const author = search.author?.trim();
  if (author === "") throw new InvalidReferenceError("Give a Reddit username for author");
  if (!author && !community) {
    throw new InvalidReferenceError("Arctic Shift needs a Reddit author or community to search");
  }
  if (community !== undefined && !/^\w{2,21}$/u.test(community)) {
    throw new InvalidReferenceError("Give a subreddit name without r/");
  }
  return { author, community };
}

function searchFilters(search: Readonly<SearchQuery>): Filters {
  const { field, kind = "posts", text } = search;
  if (!text.trim()) throw new InvalidReferenceError("Give Arctic Shift some text to search for");
  if (search.oldestFirst)
    throw new InvalidReferenceError("Arctic Shift doesn't support oldestFirst");
  if (field !== undefined && (kind !== "posts" || !["title", "selftext"].includes(field))) {
    throw new InvalidReferenceError("Choose title or selftext only when searching Reddit posts");
  }
  return { ...searchScope(search), text, field, kind, ...dateWindow(search) };
}

function parameters(filters: Filters, stream: Stream) {
  const { author, community, text, field, since, until } = filters;
  const key = stream === "comments" ? "body" : (field ?? "query");
  return {
    author,
    subreddit: community,
    [key]: text,
    /** Both archive bounds are strict and Reddit timestamps are whole seconds. */
    after: since ? Math.ceil(Date.parse(since) / 1000) - 1 : undefined,
    before: until ? Math.ceil(Date.parse(until) / 1000) : undefined,
  };
}

type Position = Readonly<{ before?: number; from?: string }>;
/** A full response can cut a second in half. Neither stream may pass it yet. */
type Slice = Readonly<{ rows: readonly Post[]; boundary?: number }>;
type Entry = Readonly<Pick<Post, "id" | "createdAt">>;

function seconds(post: Entry): number {
  if (!post.createdAt) throw new ResponseError("Arctic Shift returned an entry without a date");
  return Date.parse(post.createdAt) / 1000;
}

function newest(left: Entry, right: Entry): number {
  if (left.createdAt !== right.createdAt) return seconds(right) - seconds(left);
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

function position(value: string, prefix: string): Position | undefined {
  if (value === "-") return undefined;
  const [stamp, from] = value.split(".");
  if (!/^\d{1,11}(?:\.t[13]_[a-z0-9]+)?$/u.test(value) || (from && !from.startsWith(prefix))) {
    throw new InvalidReferenceError("Invalid Arctic Shift cursor");
  }
  return { before: Number(stamp), from };
}

function resume(cursor: string, prefix: string, kind: string) {
  const [posts, comments, extra] = cursor.slice(prefix.length).split(":");
  if (!cursor.startsWith(prefix) || !posts || !comments || extra !== undefined) {
    throw new InvalidReferenceError(
      "Repeat the same Reddit account or search and filters with this cursor",
    );
  }
  if ((kind === "posts" && comments !== "-") || (kind === "comments" && posts !== "-")) {
    throw new InvalidReferenceError("The Reddit cursor doesn't match this kind");
  }
  return { prefix, posts: position(posts, "t3_"), comments: position(comments, "t1_") };
}

function plainFeed(filters: Filters): boolean {
  return filters.text === undefined && !filters.since && !filters.until;
}

async function cursorPrefix(filters: Filters): Promise<string> {
  const { author, kind = "posts", text, community, field, since, until } = filters;
  const name = author?.toLowerCase();
  const key = plainFeed(filters)
    ? name
    : JSON.stringify([name, text, community, field, since, until]);
  const bytes = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `as:${new Uint8Array(digest).toHex()}:${kind}:`;
}

async function pageWindow(filters: Filters, cursor: string | undefined) {
  const { kind = "posts" } = filters;
  if (!["posts", "comments", "both"].includes(kind)) {
    throw new InvalidReferenceError("Choose posts, comments or both for kind");
  }
  if (cursor === undefined) {
    return {
      prefix: undefined,
      posts: kind === "comments" ? undefined : {},
      comments: kind === "posts" ? undefined : {},
    };
  }
  if (kind === "posts" && plainFeed(filters) && /^\d{1,11}$/u.test(cursor)) {
    return { prefix: undefined, posts: { before: Number(cursor) }, comments: undefined };
  }
  return resume(cursor, await cursorPrefix(filters), kind);
}

function completeRows(rows: readonly Post[], start: Position & { readonly size: number }): Slice {
  const tail = rows.at(-1);
  const boundary = tail && rows.length === start.size ? seconds(tail) : undefined;
  if (boundary !== undefined && rows[0]?.createdAt === tail?.createdAt) {
    throw new ResponseError("Arctic Shift filled a page in one second. Can't safely continue.");
  }
  const available = rows.filter((row) => {
    const time = seconds(row);
    if (time === boundary) return false;
    return !start.from || time + 1 !== start.before || row.id >= start.from;
  });
  return { rows: available.sort(newest), boundary };
}

async function mergedPage(
  slices: readonly Slice[],
  window: Readonly<{ prefix?: string; filters: Filters; limit: number }>,
): Promise<PostPage> {
  const boundary = Math.max(...slices.map((slice) => slice.boundary ?? -1));
  const posts = slices
    .flatMap(({ rows }) => rows.filter((row) => seconds(row) > boundary))
    .sort(newest)
    .slice(0, window.limit);
  const last = posts.at(-1);
  const positions = slices.map((slice) => {
    const next = slice.rows.find((row) => !last || newest(row, last) > 0);
    if (!next) return slice.boundary === undefined ? "-" : String(slice.boundary + 1);
    const before = seconds(next) + 1;
    return next.createdAt === last?.createdAt ? `${before}.${next.id}` : String(before);
  });
  if (positions.every((value) => value === "-")) return { posts };
  const prefix = window.prefix ?? (await cursorPrefix(window.filters));
  return { posts, nextCursor: prefix + positions.join(":") };
}

export class ArcticShift extends Provider {
  /** The instance's own signal, so the pause before a second try hears it too. */
  readonly #signal: AbortSignal | undefined;

  constructor(meta: ProviderMeta, config: Readonly<ProviderConfig> = {}) {
    super(meta, config);
    this.#signal = config.signal;
  }

  /**
   * Maps the fields a submission and a comment share.
   *
   * @param item - The record as the archive sent it.
   * @param id - Its fullname.
   * @returns {object} Author, time, score and community.
   */
  private shared(item: Readonly<Record<string, unknown>>, id: string) {
    const handle = text(item["author"]);
    const permalink = string(item["permalink"]);
    return {
      platform: "reddit",
      provider: this.name,
      id,
      url: permalink
        ? `https://www.reddit.com${permalink}`
        : `https://www.reddit.com/comments/${bare(string(item["link_id"]) ?? id)}`,
      author: compact({
        handle,
        id: string(item["author_fullname"]),
        url: when(handle, `https://www.reddit.com/user/${handle}`),
      }),
      createdAt: isoFromSeconds(item["created_utc"]),
      editedAt: isoFromSeconds(item["edited"]),
      community: string(item["subreddit"]),
      likes: number(item["score"]),
    } as const;
  }

  /**
   * Maps an archived submission or comment; a comment is the one with a `link_id`.
   *
   * @param item - The record as the archive sent it.
   * @param raw - Whether to keep it on the result.
   * @returns {Post[]} The post, or nothing for a record without an id.
   */
  private toPost(item: Readonly<Record<string, unknown>>, raw?: boolean): Post[] {
    const id = string(item["id"]);
    if (!id) return [];
    const thread = string(item["link_id"]);
    if (thread) {
      const parent = text(item["parent_id"]);
      return [
        compact({
          ...this.shared(item, `t1_${id}`),
          text: text(item["body"]),
          threadId: thread,
          replyToId: when(parent.startsWith("t1_"), parent),
          raw: when(raw, item),
        }),
      ];
    }
    return [
      compact({
        ...this.shared(item, `t3_${id}`),
        text: text(item["selftext"]),
        title: string(item["title"]),
        threadId: `t3_${id}`,
        link: when(item["is_self"] === false, string(item["url"])),
        replies: number(item["num_comments"]),
        raw: when(raw, item),
      }),
    ];
  }

  /**
   * Asks the archive, and once more when it gave up.
   *
   * @param url - Absolute URL.
   * @param options - Deadline and signal.
   * @returns {Promise<unknown>} The parsed body.
   * @throws {RateLimitError} When the second try ran out of time too.
   */
  private async ask(url: string, options: Readonly<RequestOptions>): Promise<unknown> {
    try {
      return await this.json(url, options);
    } catch (error) {
      if (!gaveUp(error)) throw error;
    }
    const signals = [options.signal, this.#signal].filter((signal) => signal !== undefined);
    await pause(RETRY_PAUSE_MS, signals.length > 0 ? AbortSignal.any(signals) : undefined);
    try {
      return await this.json(url, options);
    } catch (error) {
      if (!gaveUp(error)) throw error;
      const { reason, retryAfter } = error;
      throw new RateLimitError(this.name, { reason, retryAfter, cause: error });
    }
  }

  /**
   * Requests one archive endpoint and maps its `data` list.
   *
   * @param path - Path and query under `/api`.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Post[]>} The posts, in the archive's order.
   */
  private async posts(path: string, options: Readonly<RequestOptions>): Promise<Post[]> {
    const body = await this.ask(`${this.baseURL}/api${path}`, options);
    const data = at(body, "data");
    if (!Array.isArray(data)) {
      throw new ResponseError("Arctic Shift returned no data array", { provider: this.name });
    }
    return records(data).flatMap((item) => this.toPost(item, options.raw));
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const kind = ref.id.startsWith("t1_") ? "comments" : "posts";
    const [post] = await this.posts(`/${kind}/ids${query({ ids: bare(ref.id) })}`, options);
    if (!post)
      throw new NotFoundError(`arcticshift has no post ${ref.id}`, { provider: this.name });
    return post;
  }

  /**
   * Fetches a submission and a slice of its comments by time, each with the comment it answers.
   *
   * @param ref - The submission.
   * @param options - Window; the cursor is the timestamp of the last comment returned.
   * @returns {Promise<Thread>} The submission as root and the slice.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const id = bare(ref.id);
    const limit = clampLimit(options.limit, LIMITS);
    const window =
      options.newestFirst === true
        ? { sort: "desc", before: options.cursor }
        : { sort: "asc", after: options.cursor };
    const [[root], posts] = await Promise.all([
      this.posts(`/posts/ids${query({ ids: id })}`, options),
      this.posts(`/comments/search${query({ link_id: id, limit, ...window })}`, options),
    ]);
    if (!root) {
      throw new NotFoundError(`arcticshift has no thread ${ref.id}`, { provider: this.name });
    }
    return compact({
      platform: "reddit",
      provider: this.name,
      id: root.id,
      url: root.url,
      title: root.title,
      root,
      posts,
      total: root.replies,
      nextCursor: timeCursor(posts, limit),
    });
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const url = `${this.baseURL}/api/users/search${query({ author: wanted, limit: 10 })}`;
    // The endpoint matches by prefix, so the exact name has to be picked out.
    const user = records(at(await this.ask(url, options), "data")).find(
      (item) => text(item["author"]).toLowerCase() === wanted.toLowerCase(),
    );
    const handle = string(at(user, "author"));
    if (!handle) {
      throw new NotFoundError(`arcticshift has no account ${wanted}`, { provider: this.name });
    }
    const written =
      (number(at(user, "_meta", "num_posts")) ?? 0) +
      (number(at(user, "_meta", "num_comments")) ?? 0);
    return compact({
      platform: "reddit",
      provider: this.name,
      handle,
      id: string(at(user, "id")),
      url: `https://www.reddit.com/user/${handle}`,
      posts: when(written > 0, written),
      reputation: number(at(user, "_meta", "total_karma")),
      raw: when(options.raw, user),
    });
  }

  private async slice(
    stream: Stream,
    request: Readonly<{
      start?: Position;
      filters: Filters;
      limit: number;
      options: Readonly<PageOptions>;
    }>,
  ): Promise<Slice> {
    const { start, filters, limit, options } = request;
    if (!start) return { rows: [] };
    const bounds = parameters(filters, stream);
    const before =
      start.before === undefined
        ? bounds.before
        : Math.min(start.before, bounds.before ?? Infinity);
    const load = (size: number) => {
      const params = { ...bounds, limit: size, sort: "desc", before };
      return this.posts(`/${stream}/search${query(params)}`, options);
    };
    let size = Math.min(limit + 1, LIMITS.max);
    let rows = await load(size);
    if (
      rows.length === size &&
      rows[0]?.createdAt === rows.at(-1)?.createdAt &&
      size < LIMITS.max
    ) {
      size = LIMITS.max;
      rows = await load(size);
    }
    return completeRows(rows, { ...start, size });
  }

  private async page(filters: Filters, options: Readonly<PageOptions>): Promise<PostPage> {
    const limit = clampLimit(options.limit, LIMITS);
    const { prefix, posts, comments } = await pageWindow(filters, options.cursor);
    const request = { filters, limit, options };
    const slices = await Promise.all([
      this.slice("posts", { ...request, start: posts }),
      this.slice("comments", { ...request, start: comments }),
    ]);
    return mergedPage(slices, { prefix, limit, filters });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    return this.page(
      { author: this.handle(ref), kind: options.kind, ...dateWindow(options) },
      options,
    );
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    return this.page(searchFilters(search), options);
  }

  /**
   * Takes the name out of a reference; the archive indexes accounts by name.
   *
   * @param ref - The account reference.
   * @returns {string} The name.
   * @throws {InvalidReferenceError} When the reference carries only an id.
   */
  private handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError("arcticshift looks accounts up by name", {
        provider: this.name,
      });
    }
    return ref.handle;
  }
}
