import { query } from "../core/client.ts";
import { InvalidReferenceError, ResponseError } from "../core/errors.ts";
import { at } from "../core/text.ts";
import type { RequestOptions } from "../core/types.ts";
import { RedditArchive, type ArchiveQuery } from "./reddit-archive.ts";

export class PullPush extends RedditArchive {
  protected override readonly archive = "pp";

  protected override async request(params: ArchiveQuery, options: Readonly<RequestOptions>) {
    const { stream, limit, text, field, before, after, ...rest } = params;
    if (field !== undefined) {
      throw new InvalidReferenceError("Search by field needs arcticshift on Reddit");
    }
    const path = stream === "posts" ? "submission" : "comment";
    if ([before, after].some((bound) => typeof bound === "string" && !/^\d{1,11}$/u.test(bound))) {
      throw new InvalidReferenceError("Use the timestamp from the previous PullPush page");
    }
    /** PullPush includes both endpoints. The shared archive window excludes both. */
    const qs = query({
      ...rest,
      q: text,
      size: limit,
      before: before === undefined ? undefined : Number(before) - 1,
      after: after === undefined ? undefined : Number(after) + 1,
    });
    const result = await this.json(`${this.baseURL}/reddit/search/${path}/${qs}`, options);
    if (at(result, "error")) {
      throw new ResponseError("PullPush reported a search error", { provider: this.name });
    }
    return result;
  }
}
