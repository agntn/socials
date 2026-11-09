/** FxTwitter (FixTweet): a public proxy that answers X reads as JSON, no key needed. */

import { query } from "../core/client.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
import {
  at,
  compact,
  filled,
  isoFromDate,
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
  PostMedia,
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadRef,
} from "../core/types.ts";

const MEDIA: Readonly<Record<string, PostMedia["type"]>> = {
  photo: "photo",
  video: "video",
  gif: "gif",
};

/**
 * Maps the `media.all` list of a status.
 *
 * @param list - The entries as the API sent them.
 * @returns {PostMedia[]} The attachments that carry a URL.
 */
function toMedia(list: readonly Readonly<Record<string, unknown>>[]): PostMedia[] {
  return list.flatMap((media): PostMedia[] => {
    const url = string(media["url"]);
    return url ? [{ type: MEDIA[text(media["type"])] ?? "link", url }] : [];
  });
}

export class FxTwitter extends Provider {
  /**
   * Maps a v2 `status` object.
   *
   * @param status - The object as the API sent it.
   * @param raw - Whether to keep it on the result.
   * @returns {Post} The post.
   * @throws {NotFoundError} When the object has no id, which is how a missing status reads.
   */
  private toPost(status: unknown, raw?: boolean): Post {
    const id = string(at(status, "id"));
    if (!id) throw new NotFoundError("fxtwitter has no such post", { provider: this.name });
    const handle = text(at(status, "author", "screen_name"));
    return compact({
      platform: "x",
      provider: this.name,
      id,
      url: string(at(status, "url")) ?? `https://x.com/${handle}/status/${id}`,
      author: compact({
        handle,
        id: string(at(status, "author", "id")),
        name: string(at(status, "author", "name")),
        url: string(at(status, "author", "url")),
      }),
      text: text(at(status, "text")),
      createdAt: isoFromSeconds(at(status, "created_timestamp")),
      replyToId: string(at(status, "replying_to", "status")),
      replies: number(at(status, "replies")),
      reposts: number(at(status, "reposts")),
      likes: number(at(status, "likes")),
      quotes: number(at(status, "quotes")),
      views: number(at(status, "views")),
      media: filled(toMedia(records(at(status, "media", "all")))),
      raw: when(raw, status),
    });
  }

  /**
   * Maps a timeline or search answer: `results` plus a cursor pair.
   *
   * @param body - The parsed answer.
   * @param raw - Whether to keep each status on its post.
   * @returns {PostPage} The posts and the cursor for older ones.
   */
  private toPage(body: unknown, raw?: boolean): PostPage {
    const posts = records(at(body, "results")).map((status) => this.toPost(status, raw));
    return compact({
      posts,
      nextCursor: when(posts.length > 0, string(at(body, "cursor", "bottom"))),
    });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const body = await this.json(`${this.baseURL}/2/status/${encodeURIComponent(ref.id)}`, options);
    return this.toPost(at(body, "status"), options.raw);
  }

  /**
   * Fetches the author's own chain of replies around a status. Other people's replies aren't in it:
   * no keyless source serves those.
   *
   * @param ref - Any status of the thread.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Thread>} The first status as root and the rest of the chain.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Thread> {
    const body = await this.json(`${this.baseURL}/2/thread/${encodeURIComponent(ref.id)}`, options);
    const chain = records(at(body, "thread")).map((status) => this.toPost(status, options.raw));
    const root = chain[0] ?? this.toPost(at(body, "status"), options.raw);
    return {
      platform: "x",
      provider: this.name,
      id: root.id,
      url: root.url,
      root,
      posts: chain.slice(1),
    };
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const user = at(await this.json(`${this.baseURL}/2/profile/${wanted}`, options), "user");
    const handle = string(at(user, "screen_name"));
    if (!handle) {
      throw new NotFoundError(`fxtwitter has no account @${wanted}`, { provider: this.name });
    }
    return compact({
      platform: "x",
      provider: this.name,
      handle,
      id: string(at(user, "id")),
      name: string(at(user, "name")),
      url: string(at(user, "url")) ?? `https://x.com/${handle}`,
      description: string(at(user, "description")),
      createdAt: isoFromDate(at(user, "joined")),
      followers: number(at(user, "followers")),
      following: number(at(user, "following")),
      posts: number(at(user, "statuses")),
      verified: when(at(user, "verification", "verified") === true, true),
      raw: when(options.raw, user),
    });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    const path = `/2/profile/${this.handle(ref)}/statuses${query({ cursor: options.cursor })}`;
    return this.toPage(await this.json(`${this.baseURL}${path}`, options), options.raw);
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    const url = `${this.baseURL}/2/search${query({ q: search.text, cursor: options.cursor })}`;
    return this.toPage(await this.json(url, options), options.raw);
  }

  /**
   * Takes the handle out of a reference; this proxy looks accounts up by name only.
   *
   * @param ref - The account reference.
   * @returns {string} The handle, safe for a URL path.
   * @throws {InvalidReferenceError} When the reference carries only a numeric id.
   */
  private handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError("fxtwitter looks accounts up by handle, not by id", {
        provider: this.name,
      });
    }
    return encodeURIComponent(ref.handle);
  }
}
