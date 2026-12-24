/**
 * Hacker News through its official Firebase API. Every item is its own request, so this serves
 * single posts and accounts; whole threads and search go to the Algolia index.
 */

import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { accountDates, Provider } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  htmlToText,
  isoFromSeconds,
  number,
  numericCursor,
  string,
  text,
  when,
} from "../core/text.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  Post,
  PostPage,
  PostRef,
  RequestOptions,
} from "../core/types.ts";

/** Each post of an account is one request, so a page stays small. */
const LIMITS = { fallback: 10, max: 30 } as const;

const ORIGIN = "https://news.ycombinator.com";

export class HackerNews extends Provider {
  /**
   * Requests one item and maps it.
   *
   * @param id - Item id.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Post[]>} The post, or nothing for a missing or deleted item.
   */
  private async item(id: string, options: Readonly<RequestOptions>): Promise<Post[]> {
    const item = await this.json(`${this.baseURL}/v0/item/${encodeURIComponent(id)}.json`, options);
    const handle = string(at(item, "by"));
    if (!handle || at(item, "deleted") === true) return [];
    return [
      compact({
        platform: "hackernews",
        provider: this.name,
        id,
        url: `${ORIGIN}/item?id=${id}`,
        author: { handle, url: `${ORIGIN}/user?id=${handle}` },
        text: htmlToText(text(at(item, "text"))),
        title: string(at(item, "title")),
        createdAt: isoFromSeconds(at(item, "time")),
        // A comment only names its parent; finding the story means walking up, one request a step.
        threadId: when(at(item, "type") !== "comment", id),
        replyToId: string(at(item, "parent")),
        link: string(at(item, "url")),
        replies: number(at(item, "descendants")),
        likes: number(at(item, "score")),
        raw: when(options.raw, item),
      }),
    ];
  }

  /**
   * Requests an account's record.
   *
   * @param ref - The account reference.
   * @param options - Deadline and signal.
   * @returns {Promise<{ user: unknown; handle: string; submitted: unknown[] }>} The record as the
   *   API sent it, with the name and the list of item ids read out.
   * @throws {NotFoundError} When there is no such account; the API answers `null`.
   */
  private async user(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions>,
  ): Promise<{ user: unknown; handle: string; submitted: unknown[] }> {
    if (!ref.handle) {
      throw new InvalidReferenceError("hackernews accounts go by name", { provider: this.name });
    }
    const url = `${this.baseURL}/v0/user/${encodeURIComponent(ref.handle)}.json`;
    const user = await this.json(url, options);
    const handle = string(at(user, "id"));
    if (!handle) {
      throw new NotFoundError(`hackernews has no account ${ref.handle}`, { provider: this.name });
    }
    const submitted: unknown = at(user, "submitted");
    return { user, handle, submitted: Array.isArray(submitted) ? (submitted as unknown[]) : [] };
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const [post] = await this.item(ref.id, options);
    if (!post) throw new NotFoundError(`hackernews has no item ${ref.id}`, { provider: this.name });
    return post;
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const { user, handle, submitted } = await this.user(ref, options);
    return compact({
      platform: "hackernews",
      provider: this.name,
      handle,
      url: `${ORIGIN}/user?id=${handle}`,
      description: string(htmlToText(text(at(user, "about")))),
      createdAt: isoFromSeconds(at(user, "created")),
      posts: submitted.length,
      reputation: number(at(user, "karma")),
      raw: when(options.raw, user),
    });
  }

  /**
   * Lists what an account submitted, stories and comments, newest first. The cursor is the index
   * into the account's list of item ids.
   *
   * @param ref - The account.
   * @param options - Window; at most 30 items a call, one request each.
   * @returns {Promise<PostPage>} The items that still exist.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const { submitted } = await this.user(ref, options);
    const start = numericCursor(options.cursor) ?? 0;
    const end = start + clampLimit(options.limit, LIMITS);
    const ids = submitted.slice(start, end).flatMap((id) => string(id) ?? []);
    const items = await Promise.all(ids.map(async (id) => this.item(id, options)));
    const nextCursor = when(end < submitted.length, String(end));
    const page = compact({ posts: items.flat(), total: submitted.length, nextCursor });
    return cutToDates(page, dates);
  }
}
