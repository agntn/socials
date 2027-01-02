/** X's own syndication CDN, the endpoint behind embedded posts. One post at a time, no key. */

import { query } from "../core/client.ts";
import { NotFoundError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
import {
  at,
  compact,
  filled,
  isoFromDate,
  number,
  records,
  string,
  text,
  when,
} from "../core/text.ts";
import type { Post, PostMedia, PostRef, RequestOptions } from "../core/types.ts";
import { ARTICLE_LINK } from "./x-article.ts";
import { requestedPost } from "./x-post.ts";

const MEDIA: Readonly<Record<string, PostMedia["type"]>> = {
  photo: "photo",
  video: "video",
  animated_gif: "gif",
};

/**
 * Derives the token the embed widget sends with an id. The CDN answers `{}` without one.
 *
 * @param id - Status id.
 * @returns {string} The token.
 */
export function embedToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replaceAll(/0+|\./gu, "");
}

/**
 * Maps the `mediaDetails` list of a post.
 *
 * @param list - The entries as the CDN sent them.
 * @returns {PostMedia[]} The attachments that carry a URL.
 */
function toMedia(list: readonly Readonly<Record<string, unknown>>[]): PostMedia[] {
  return list.flatMap((media): PostMedia[] => {
    const url = string(media["media_url_https"]);
    return url ? [{ type: MEDIA[text(media["type"])] ?? "link", url }] : [];
  });
}

function articleLink(value: string, source: unknown) {
  const link = value.trim();
  if (ARTICLE_LINK.test(link)) return true;
  return records(at(source, "entities", "urls")).some(
    (entry) => entry["url"] === link && ARTICLE_LINK.test(text(entry["expanded_url"])),
  );
}

export class Syndication extends Provider {
  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const params = { id: ref.id, token: embedToken(ref.id), lang: "en" };
    const body = await this.json(`${this.baseURL}/tweet-result${query(params)}`, options);
    const id = string(at(body, "id_str"));
    // An empty object is a missing or private post; a tombstone is one X withholds.
    if (!id || at(body, "__typename") !== "Tweet") {
      throw new NotFoundError("syndication has no such post", { provider: this.name });
    }
    const handle = text(at(body, "user", "screen_name"));
    const note = at(body, "note_tweet");
    const noteText = string(at(note, "text"));
    const content = noteText ?? text(at(body, "text"));
    const post = compact({
      platform: "x",
      provider: this.name,
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: compact({
        handle,
        id: string(at(body, "user", "id_str")),
        name: string(at(body, "user", "name")),
        url: when(handle, `https://x.com/${handle}`),
      }),
      text: content,
      isPreview: when(
        (!noteText && string(at(note, "id"))) || articleLink(content, noteText ? note : body),
        true,
      ),
      createdAt: isoFromDate(at(body, "created_at")),
      replyToId: string(at(body, "in_reply_to_status_id_str")),
      replies: number(at(body, "conversation_count")),
      likes: number(at(body, "favorite_count")),
      media: filled(toMedia(records(at(body, "mediaDetails")))),
      raw: when(options.raw, body),
    });
    return requestedPost(ref.id, post);
  }
}
