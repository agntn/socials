/**
 * Arctic Shift: a public archive of Reddit with the fields the feeds leave out, scores and reply
 * parents among them. It trails live Reddit by minutes to hours, so it comes second.
 */

import { query } from "../core/client.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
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
  Account,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  RequestOptions,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 25, max: 100 } as const;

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

export class ArcticShift extends Provider {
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
   * Requests one archive endpoint and maps its `data` list.
   *
   * @param path - Path and query under `/api`.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Post[]>} The posts, in the archive's order.
   */
  private async posts(path: string, options: Readonly<RequestOptions>): Promise<Post[]> {
    const body = await this.json(`${this.baseURL}/api${path}`, options);
    return records(at(body, "data")).flatMap((item) => this.toPost(item, options.raw));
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
    const user = records(at(await this.json(url, options), "data")).find(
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

  /**
   * Lists an account's submissions, newest first. Comments are a separate archive table and aren't
   * mixed in.
   *
   * @param ref - The account.
   * @param options - Window; the cursor is the timestamp of the last submission returned.
   * @returns {Promise<PostPage>} The submissions.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    const limit = clampLimit(options.limit, LIMITS);
    const params = { author: this.handle(ref), limit, sort: "desc", before: options.cursor };
    const posts = await this.posts(`/posts/search${query(params)}`, options);
    return compact({ posts, nextCursor: timeCursor(posts, limit) });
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
