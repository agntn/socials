/**
 * Ninjastic: a public archive of Bitcointalk posts with an API. It finds a message by id alone,
 * looks accounts up by name and searches post text, three things the forum doesn't do for guests.
 */

import { query } from "../core/client.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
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

/** Where a slice starts, as query parameters, and which post the cursor already returned. */
interface Window {
  readonly params: Readonly<Record<string, string | number | undefined>>;
  readonly seen: string | undefined;
}

/**
 * Translates a cursor into the archive's paging parameters.
 *
 * Newest first pages by `last`, the id to continue below. Oldest first has only `after_date`,
 * which includes the post at that instant, so that cursor carries the post's id to drop it again
 * and the request asks for one more.
 *
 * @param ascending - Whether the list runs oldest first.
 * @param cursor - `nextCursor` of an earlier slice.
 * @param limit - How many posts the caller wants.
 * @returns {Window} The parameters, and the id to skip.
 */
function windowOf(ascending: boolean, cursor: string | undefined, limit: number): Window {
  if (!ascending) {
    const last = cursor !== undefined && /^\d+$/u.test(cursor) ? cursor : undefined;
    return { params: { last, limit }, seen: undefined };
  }
  const [, since, seen] = /^(\d{4}-[\d:.TZ-]+)~(\d+)$/u.exec(cursor ?? "") ?? [];
  return { params: { after_date: since, limit: since ? limit + 1 : limit }, seen };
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
   * @param filter - The filter and, for a topic, the sort order.
   * @param options - Window; see {@link windowOf} for what the cursor holds.
   * @returns {Promise<PostPage>} The posts, the cursor and the size of the whole match.
   */
  private async list(
    filter: Readonly<Record<string, string | undefined>>,
    options: Readonly<PageOptions>,
  ): Promise<PostPage> {
    const limit = clampLimit(options.limit, LIMITS);
    const ascending = filter["order"] === "ASC";
    const { params, seen } = windowOf(ascending, options.cursor, limit);
    const body = await this.json(
      `${this.baseURL}/posts${query({ ...filter, ...params })}`,
      options,
    );
    const posts = records(at(body, "data", "posts"))
      .flatMap((item) => this.toPost(item, options.raw))
      .filter((post) => post.id !== seen)
      .slice(0, limit);
    const tail = posts.at(-1);
    const next = ascending ? `${tail?.createdAt}~${tail?.id}` : tail?.id;
    return compact({
      posts,
      total: number(at(body, "data", "total_results")),
      nextCursor: when(posts.length >= limit, next),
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
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    return this.list({ author: this.handle(ref) }, options);
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    return this.list({ content: search.text }, options);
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
