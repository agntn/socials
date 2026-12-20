/**
 * Ninjastic: a public archive of Bitcointalk posts with an API. It finds a message by id alone,
 * looks accounts up by name and searches post text, three things the forum doesn't do for guests.
 */

import { query } from "../core/client.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { checkAccountKind, checkSearchFilters, Provider } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  htmlToText,
  isoFromDate,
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
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 20, max: 100 } as const;

const ORIGIN = "https://bitcointalk.org/index.php";

type Filter = Readonly<Record<string, string | undefined>>;

function instant(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  const iso = Number.isFinite(time) ? new Date(time).toISOString() : undefined;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value) ||
    !iso?.startsWith(value.slice(0, 19))
  ) {
    throw new InvalidReferenceError(`${field} needs a UTC timestamp like 2010-01-01T00:00:00Z`);
  }
  return iso;
}

function searchFilter(search: Readonly<SearchQuery>): Filter {
  const author = search.author?.trim();
  if (author === "") throw new InvalidReferenceError("Give a Bitcointalk username for author");
  const since = instant(search.since, "since");
  const until = instant(search.until, "until");
  if (since && until && since >= until) throw new InvalidReferenceError("since must precede until");
  return {
    content: search.text,
    author,
    after_date: since,
    /** Ninjastic includes both endpoints. */
    before_date: until && new Date(Date.parse(until) - 1).toISOString(),
    order: search.oldestFirst ? "ASC" : undefined,
  };
}

async function searchPrefix(filter: Filter): Promise<string> {
  const filtered =
    filter["author"] || filter["after_date"] || filter["before_date"] || filter["order"];
  if (!filtered) return "";
  const bytes = new TextEncoder().encode(JSON.stringify(filter));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `njs:${new Uint8Array(digest).toHex()}:`;
}

async function searchPosition(filter: Filter, cursor: string | undefined) {
  const prefix = await searchPrefix(filter);
  if (cursor === undefined) return { prefix, position: undefined };
  const position = cursor.slice(prefix.length);
  if (!cursor.startsWith(prefix) || !validPosition(filter, position)) {
    throw new InvalidReferenceError(
      "Repeat the same Bitcointalk search and filters with this cursor",
    );
  }
  return { prefix, position };
}

const ASCENDING_POSITION = /^(\d{4}-[\d:.TZ-]+)?~(\d+(?:,\d+)*)$/u;

function validPosition(filter: Filter, position: string): boolean {
  if (!filter["order"]) return /^\d+$/u.test(position);
  const match = ASCENDING_POSITION.exec(position);
  if (!match) return false;
  const date = instant(match[1], "cursor");
  if (!date) return true;
  const since = filter["after_date"];
  const before = filter["before_date"];
  return (!since || date >= since) && (!before || date <= before);
}

function windowOf(filter: Filter, options: Readonly<PageOptions>) {
  const limit = clampLimit(options.limit, LIMITS);
  const ascending = filter["order"] === "ASC";
  const { cursor } = options;
  if (!ascending) {
    const last = cursor !== undefined && /^\d+$/u.test(cursor) ? cursor : undefined;
    return { params: { last, limit }, limit, seen: undefined };
  }
  const [, date, ids] = ASCENDING_POSITION.exec(cursor ?? "") ?? [];
  /** after_date includes every post tied at the page boundary. */
  const seen = new Set(ids?.split(","));
  return {
    params: { after_date: date ?? filter["after_date"], limit: limit + seen.size },
    limit,
    seen,
  };
}

function nextPosition(
  posts: readonly Post[],
  seen: ReadonlySet<string> | undefined,
  start?: string,
) {
  const tail = posts.at(-1);
  if (!tail) return undefined;
  if (!seen) return tail.id;
  /** Without a tail date, replay the same window and skip the whole page by id. */
  const boundary = tail.createdAt ?? start;
  const ids = boundary === start ? [...seen] : [];
  for (const post of posts) {
    if (!tail.createdAt || post.createdAt === boundary) ids.push(post.id);
  }
  return `${boundary ?? ""}~${ids.join(",")}`;
}

export class Ninjastic extends Provider {
  /**
   * Maps one archived post.
   *
   * @param item - The record as the API sent it.
   * @param raw - Whether to keep it on the result.
   * @returns {Post[]} The post, or nothing for a record without its ids.
   */
  private toPost(item: Readonly<Record<string, unknown>>, raw?: boolean): Post[] {
    const id = string(item["post_id"]);
    const topic = string(item["topic_id"]);
    if (!id || !topic) return [];
    const uid = string(item["author_uid"]);
    return [
      compact({
        platform: "bitcointalk",
        provider: this.name,
        id,
        url: `${ORIGIN}?topic=${topic}.msg${id}#msg${id}`,
        author: compact({
          handle: text(item["author"]),
          id: uid,
          url: when(uid, `${ORIGIN}?action=profile;u=${uid}`),
        }),
        text: htmlToText(text(item["content"])),
        title: string(item["title"]),
        createdAt: isoFromDate(item["date"]),
        threadId: topic,
        community: string(item["board_name"]),
        raw: when(raw, item),
      }),
    ];
  }

  /**
   * Requests a slice of `/posts` under one filter.
   *
   * @param filter - Match and sort order.
   * @param options - Window; see {@link windowOf} for what the cursor holds.
   * @returns {Promise<PostPage>} The posts, the cursor and the size of the whole match.
   */
  private async list(filter: Filter, options: Readonly<PageOptions>): Promise<PostPage> {
    const { params, seen, limit } = windowOf(filter, options);
    const body = await this.json(
      `${this.baseURL}/posts${query({ ...filter, ...params })}`,
      options,
    );
    const matches = records(at(body, "data", "posts"));
    const fresh = matches
      .flatMap((item) => this.toPost(item, options.raw))
      .filter((post) => !seen?.has(post.id));
    const posts = fresh.length > limit ? fresh.slice(0, limit) : fresh;
    const total = number(at(body, "data", "total_results"));
    const hasMore = fresh.length > limit || (fresh.length === limit && matches.length !== total);
    return compact({
      posts,
      total,
      nextCursor: hasMore ? nextPosition(posts, seen, params.after_date) : undefined,
    });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const body = await this.json(`${this.baseURL}/posts/${encodeURIComponent(ref.id)}`, options);
    const [post] = records(at(body, "data")).flatMap((item) => this.toPost(item, options.raw));
    if (!post) {
      throw new NotFoundError(`ninjastic has no message ${ref.id}`, { provider: this.name });
    }
    return post;
  }

  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const newest = options.newestFirst === true;
    const start = options.cursor === undefined;
    const page = await this.list({ topic_id: ref.id, order: newest ? "DESC" : "ASC" }, options);
    const [first] = page.posts;
    if (!first && start) {
      throw new NotFoundError(`ninjastic has no topic ${ref.id}`, { provider: this.name });
    }
    const root = when(start && !newest, first);
    return compact({
      ...page,
      platform: "bitcointalk",
      provider: this.name,
      id: ref.id,
      url: `${ORIGIN}?topic=${ref.id}.0`,
      title: first?.title?.replace(/^Re: /u, ""),
      root,
      posts: root ? page.posts.slice(1) : page.posts,
    });
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const url = `${this.baseURL}/users/${encodeURIComponent(wanted)}`;
    const user = at(await this.json(url, options), "data");
    const handle = string(at(user, "author"));
    if (!handle) {
      throw new NotFoundError(`ninjastic has no account ${wanted}`, { provider: this.name });
    }
    const id = string(at(user, "author_uid"));
    return compact({
      platform: "bitcointalk",
      provider: this.name,
      handle,
      id,
      url: id ? `${ORIGIN}?action=profile;u=${id}` : ORIGIN,
      posts: number(at(user, "posts_count")),
      raw: when(options.raw, user),
    });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    checkAccountKind(options, this.name);
    return this.list({ author: this.handle(ref) }, options);
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const filter = searchFilter(search);
    const { prefix, position } = await searchPosition(filter, options.cursor);
    const page = await this.list(filter, { ...options, cursor: position });
    if (page.nextCursor) page.nextCursor = prefix + page.nextCursor;
    return page;
  }

  /**
   * Takes the name out of a reference; the archive indexes accounts by name.
   *
   * @param ref - The account reference.
   * @returns {string} The forum name.
   * @throws {InvalidReferenceError} When the reference carries only the `u=` number.
   */
  private handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError(
        "ninjastic looks accounts up by forum name, not by u= number",
        { provider: this.name },
      );
    }
    return ref.handle;
  }
}
