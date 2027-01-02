import { pause, query } from "../core/client.ts";
import { HTTPError, NotFoundError, RateLimitError } from "../core/errors.ts";
import { at, compact, number, records, string, text, when } from "../core/text.ts";
import type { Account, AccountRef, RequestOptions } from "../core/types.ts";
import { RedditArchive, type ArchiveQuery } from "./reddit-archive.ts";

/** The archive's words for a query that ran out of time. */
const GAVE_UP = /timeout|timed out|slow down/iu;

/** Its docs say a second try often lands. */
const RETRY_PAUSE_MS = 1000;

/**
 * Tells a busy archive from a bad request.
 *
 * @param error - Anything a request threw.
 * @returns {boolean} True for the 422 the archive sends when a query ran out of time.
 */
function gaveUp(error: unknown): error is HTTPError {
  return error instanceof HTTPError && error.statusCode === 422 && GAVE_UP.test(error.reason ?? "");
}

export class ArcticShift extends RedditArchive {
  protected override readonly archive = "as";

  protected override request(params: ArchiveQuery, options: Readonly<RequestOptions>) {
    const { stream, field, text: term, ...rest } = params;
    const key = stream === "comments" ? "body" : (field ?? "query");
    const path = rest.ids === undefined ? "search" : "ids";
    const qs = query({ ...rest, [key]: term });
    return this.ask(`${this.baseURL}/api/${stream}/${path}${qs}`, options);
  }

  /**
   * Asks the archive, and once more when it gave up.
   *
   * @param url - Absolute URL.
   * @param options - Deadline and signal.
   * @returns {Promise<unknown>} The parsed body.
   * @throws {RateLimitError} When the second try ran out of time too.
   */
  private async ask(url: string, options: Readonly<RequestOptions>): Promise<unknown> {
    try {
      return await this.json(url, options);
    } catch (error) {
      if (!gaveUp(error)) throw error;
    }
    const signals = [options.signal, this.signal].filter((signal) => signal !== undefined);
    await pause(RETRY_PAUSE_MS, signals.length > 0 ? AbortSignal.any(signals) : undefined);
    try {
      return await this.json(url, options);
    } catch (error) {
      if (!gaveUp(error)) throw error;
      const { reason, retryAfter } = error;
      throw new RateLimitError(this.name, { reason, retryAfter, cause: error });
    }
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const url = `${this.baseURL}/api/users/search${query({ author: wanted, limit: 10 })}`;
    /** The archive matches by prefix. Only an exact match belongs to this user. */
    const user = records(at(await this.ask(url, options), "data")).find(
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
}
