/** Reddit archives share fullnames and second-resolution timestamps, but not cursors. */
import { dateWindow, epochSeconds } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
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
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 25, max: 100 } as const;

export type ArchiveQuery = Readonly<{
  stream: "posts" | "comments";
  ids?: string;
  link_id?: string;
  limit?: number;
  sort?: string;
  before?: number | string;
  after?: number | string;
  author?: string;
  subreddit?: string;
  text?: string;
  field?: SearchQuery["field"];
}>;

/**
 * Strips the `t3_` or `t1_` prefix a fullname carries.
 *
 * @param fullname - A Reddit fullname or a bare id.
 * @returns {string} The bare id.
 */
function bare(fullname: string): string {
  return fullname.replace(/^t\d_/u, "");
}

type Stream = "posts" | "comments";
type Filters = Readonly<
  Pick<SearchQuery, "author" | "community" | "kind" | "field" | "since" | "until"> & {
    text?: string;
    archive: string;
  }
>;

function searchScope(search: Readonly<SearchQuery>) {
  const { community } = search;
  const author = search.author?.trim();
  if (author === "") throw new InvalidReferenceError("Give a Reddit username for author");
  if (!author && !community) {
    throw new InvalidReferenceError("Give a Reddit author or community to search the archive");
  }
  if (community !== undefined && !/^\w{2,21}$/u.test(community)) {
    throw new InvalidReferenceError("Give a subreddit name without r/");
  }
  return { author, community };
}

function searchFilters(search: Readonly<SearchQuery>, archive: string): Filters {
  const { field, kind = "posts", text } = search;
  if (!text.trim())
    throw new InvalidReferenceError("Give the Reddit archive some text to search for");
  if (search.oldestFirst)
    throw new InvalidReferenceError("Reddit archives don't support oldestFirst");
  if (field !== undefined && (kind !== "posts" || !["title", "selftext"].includes(field))) {
    throw new InvalidReferenceError("Choose title or selftext only when searching Reddit posts");
  }
  return { ...searchScope(search), archive, text, field, kind, ...dateWindow(search) };
}

function parameters(filters: Filters) {
  const { author, community, text, field, since, until } = filters;
  return {
    author,
    subreddit: community,
    text,
    field,
    /** Start with strict bounds in whole seconds. */
    after: since ? epochSeconds(since) - 1 : undefined,
    before: until ? epochSeconds(until) : undefined,
  };
}

type Position = Readonly<{ before?: number; from?: string }>;
/** A full response can cut a second in half. Neither stream may pass it yet. */
type Slice = Readonly<{ rows: readonly Post[]; boundary?: number }>;
type Entry = Readonly<Pick<Post, "id" | "createdAt">>;

function seconds(post: Entry): number {
  if (!post.createdAt) throw new ResponseError("Reddit archive returned an entry without a date");
  return Date.parse(post.createdAt) / 1000;
}

function newest(left: Entry, right: Entry): number {
  if (left.createdAt !== right.createdAt) return seconds(right) - seconds(left);
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

function position(value: string, prefix: string) {
  if (value === "-") return undefined;
  const [stamp, from] = value.split(".");
  if (!/^\d{1,11}(?:\.t[13]_[a-z0-9]+)?$/u.test(value) || (from && !from.startsWith(prefix))) {
    throw new InvalidReferenceError("Invalid Reddit archive cursor");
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
  return `${filters.archive}:${new Uint8Array(digest).toHex()}:${kind}:`;
}

function legacyFeed(filters: Filters) {
  return filters.archive === "as" && (filters.kind ?? "posts") === "posts" && plainFeed(filters);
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
  if (legacyFeed(filters) && /^\d{1,11}$/u.test(cursor)) {
    return { prefix: undefined, posts: { before: Number(cursor) }, comments: undefined };
  }
  return resume(cursor, await cursorPrefix(filters), kind);
}

async function readSlice(
  load: (size: number) => Promise<Post[]>,
  start: Position & { readonly limit: number; readonly ascending?: boolean },
): Promise<Slice> {
  let size = Math.min(start.limit + 1, LIMITS.max);
  let rows = await load(size);
  if (rows.length === size && rows[0]?.createdAt === rows.at(-1)?.createdAt && size < LIMITS.max) {
    size = LIMITS.max;
    rows = await load(size);
  }
  return completeRows(rows, { ...start, size });
}

function completeRows(
  rows: readonly Post[],
  start: Position & { readonly size: number; readonly ascending?: boolean },
): Slice {
  const tail = rows.at(-1);
  const boundary = tail && rows.length === start.size ? seconds(tail) : undefined;
  if (boundary !== undefined && rows[0]?.createdAt === tail?.createdAt) {
    throw new ResponseError("Reddit archive filled a page in one second. Can't safely continue.");
  }
  const available = rows.filter((row) => {
    const time = seconds(row);
    if (time === boundary) return false;
    return !start.from || time + 1 !== start.before || row.id >= start.from;
  });
  const compare = (left: Entry, right: Entry) =>
    start.ascending && left.createdAt !== right.createdAt
      ? newest(right, left)
      : newest(left, right);
  return { rows: available.sort(compare), boundary };
}

function threadPage(slice: Slice, limit: number): PostPage {
  const posts = slice.rows.slice(0, limit);
  const last = posts.at(-1);
  const next = slice.rows[limit];
  if (!last || (!next && slice.boundary === undefined)) return { posts };
  const stamp = seconds(last);
  const nextCursor =
    next && next.createdAt === last.createdAt ? `${stamp}.${next.id}` : String(stamp);
  return { posts, nextCursor };
}

function threadWindow(options: Readonly<ThreadOptions>) {
  const { cursor, newestFirst } = options;
  const sort = newestFirst ? "desc" : "asc";
  if (cursor === undefined) return { bounds: { sort } };
  const start = position(cursor, "t1_");
  if (!start) throw new InvalidReferenceError("Invalid Reddit thread cursor");
  const { before: stamp, from } = start;
  const overlap = from ? 1 : 0;
  const bounds = newestFirst ? { sort, before: stamp + overlap } : { sort, after: stamp - overlap };
  return { bounds, from, before: stamp + 1 };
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

export abstract class RedditArchive extends Provider {
  protected abstract readonly archive: "as" | "pp";
  protected abstract request(
    params: ArchiveQuery,
    options: Readonly<RequestOptions>,
  ): Promise<unknown>;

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
          replyToId: when(
            parent.startsWith("t1_") || (this.archive === "pp" && parent === thread),
            parent,
          ),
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

  private async posts(params: ArchiveQuery, options: Readonly<RequestOptions>): Promise<Post[]> {
    const body = await this.request(params, options);
    const data = at(body, "data");
    if (!Array.isArray(data)) {
      throw new ResponseError(`${this.name} returned no data array`, { provider: this.name });
    }
    return records(data).flatMap((item) => this.toPost(item, options.raw));
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const kind = ref.id.startsWith("t1_") ? "comments" : "posts";
    const [post] = await this.posts({ stream: kind, ids: bare(ref.id) }, options);
    if (!post)
      throw new NotFoundError(`${this.name} has no post ${ref.id}`, { provider: this.name });
    return post;
  }

  /**
   * Fetches a submission and a slice of its comments by time, each with the comment it answers.
   *
   * @param ref - The submission.
   * @param options - A timestamp alone skips the whole second. Ties need the next fullname too.
   * @returns {Promise<Thread>} The submission as root and the slice.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const id = bare(ref.id);
    const limit = clampLimit(options.limit, LIMITS);
    const { bounds, from, before } = threadWindow(options);
    const [[root], slice] = await Promise.all([
      this.posts({ stream: "posts", ids: id }, options),
      readSlice(
        (size) => this.posts({ stream: "comments", link_id: id, limit: size, ...bounds }, options),
        { limit, from, before, ascending: !options.newestFirst },
      ),
    ]);
    if (!root) {
      throw new NotFoundError(`${this.name} has no thread ${ref.id}`, { provider: this.name });
    }
    return compact({
      platform: "reddit",
      provider: this.name,
      id: root.id,
      url: root.url,
      title: root.title,
      root,
      ...threadPage(slice, limit),
      total: root.replies,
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
    const bounds = parameters(filters);
    const before =
      start.before === undefined
        ? bounds.before
        : Math.min(start.before, bounds.before ?? Infinity);
    const load = (size: number) => {
      return this.posts({ stream, ...bounds, limit: size, sort: "desc", before }, options);
    };
    return readSlice(load, { ...start, limit });
  }

  private async page(filters: Filters, options: Readonly<PageOptions>): Promise<PostPage> {
    const limit = clampLimit(options.limit, LIMITS);
    const { prefix, posts, comments } = await pageWindow(filters, options.cursor);
    const request = { filters, limit, options };
    const slices = await Promise.all([
      this.slice("posts", { ...request, start: posts }),
      this.slice("comments", { ...request, start: comments }),
    ]);
    const page = await mergedPage(slices, { prefix, limit, filters });
    if (
      this.archive === "pp" &&
      filters.since &&
      options.cursor === undefined &&
      !page.posts.length
    ) {
      throw new ResponseError(
        "PullPush found nothing. Its archive may not cover these dates yet.",
        {
          provider: this.name,
        },
      );
    }
    return page;
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    return this.page(
      {
        archive: this.archive,
        author: this.handle(ref),
        kind: options.kind,
        ...dateWindow(options),
      },
      options,
    );
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    return this.page(searchFilters(search, this.archive), options);
  }

  /**
   * Takes the name out of a reference; the archive indexes accounts by name.
   *
   * @param ref - The account reference.
   * @returns {string} The name.
   * @throws {InvalidReferenceError} When the reference carries only an id.
   */
  protected handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError(`${this.name} looks accounts up by name`, {
        provider: this.name,
      });
    }
    return ref.handle;
  }
}
