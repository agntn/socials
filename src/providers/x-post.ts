import { ResponseError } from "../core/errors.ts";
import type { Post } from "../core/types.ts";

/**
 * A repost lookup can return the original, right down to its id.
 *
 * @param requested - Post id from the lookup.
 * @param post - Post the source sent back.
 * @returns {Post} The same post if the ids match.
 * @throws {ResponseError} On a different id, so the next source gets a turn.
 */
export function requestedPost(requested: string, post: Post): Post {
  if (post.id !== requested) {
    throw new ResponseError(`${post.provider} returned X post ${post.id} instead of ${requested}`, {
      provider: post.provider,
    });
  }
  return post;
}
