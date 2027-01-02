/** VxTwitter (BetterTwitFix): a second public X proxy, thinner than FxTwitter but independent of it. */

import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
import {
  at,
  compact,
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
  Post,
  PostMedia,
  PostRef,
  RequestOptions,
} from "../core/types.ts";
import { articleFields } from "./x-article.ts";
import { requestedPost } from "./x-post.ts";

const MEDIA: Readonly<Record<string, PostMedia["type"]>> = {
  image: "photo",
  video: "video",
  gif: "gif",
};

/**
 * Maps the `media_extended` list of a status.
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

/**
 * Lets a body that isn't JSON through as "no answer". A status this proxy can't find comes back
 * as an HTML page with a 200, not as an error status.
 *
 * @param error - What the request threw.
 * @returns {undefined} Nothing, for the HTML page.
 * @throws {unknown} Anything else, unchanged.
 */
function htmlPage(error: unknown): undefined {
  if (error instanceof ResponseError && error.cause instanceof SyntaxError) return undefined;
  throw error;
}

export class VxTwitter extends Provider {
  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    // The handle in the path is decoration: the API finds the status by id alone.
    const url = `${this.baseURL}/i/status/${encodeURIComponent(ref.id)}`;
    const body = await this.json(url, options).catch(htmlPage);
    const id = string(at(body, "tweetID"));
    if (!id) throw new NotFoundError("vxtwitter has no such post", { provider: this.name });
    const handle = text(at(body, "user_screen_name"));
    const post = compact({
      platform: "x",
      provider: this.name,
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: compact({
        handle,
        name: string(at(body, "user_name")),
        url: when(handle, `https://x.com/${handle}`),
      }),
      ...articleFields(body, toMedia(records(at(body, "media_extended")))),
      createdAt: isoFromSeconds(at(body, "date_epoch")),
      threadId: string(at(body, "conversationID")),
      replyToId: string(at(body, "replyingToID")),
      replies: number(at(body, "replies")),
      reposts: number(at(body, "retweets")),
      likes: number(at(body, "likes")),
      raw: when(options.raw, body),
    });
    return requestedPost(ref.id, post);
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    if (!ref.handle) {
      throw new InvalidReferenceError("vxtwitter looks accounts up by handle, not by id", {
        provider: this.name,
      });
    }
    const user = await this.json(`${this.baseURL}/${encodeURIComponent(ref.handle)}`, options);
    const handle = string(at(user, "screen_name"));
    if (!handle) {
      throw new NotFoundError(`vxtwitter has no account @${ref.handle}`, { provider: this.name });
    }
    return compact({
      platform: "x",
      provider: this.name,
      handle,
      id: string(at(user, "id")),
      name: string(at(user, "name")),
      url: `https://x.com/${handle}`,
      description: string(at(user, "description")),
      createdAt: isoFromDate(at(user, "created_at")),
      followers: number(at(user, "followers_count")),
      following: number(at(user, "following_count")),
      posts: number(at(user, "tweet_count")),
      raw: when(options.raw, user),
    });
  }
}
