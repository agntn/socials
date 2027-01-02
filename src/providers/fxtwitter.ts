/** FxTwitter (FixTweet): a public proxy that answers X reads as JSON, no key needed. */

import { query } from "../core/client.ts";
import { cutToDates } from "../core/date-window.ts";
import {
  HTTPError,
  InvalidReferenceError,
  isAbort,
  NotFoundError,
  ResponseError,
  SearchUnavailableError,
} from "../core/errors.ts";
import { getAccount } from "../core/operations.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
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
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostAuthor,
  PostMedia,
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";
import { articleFields } from "./x-article.ts";
import { requestedPost } from "./x-post.ts";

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

/**
 * Tells this proxy's passing 404 from a 410, which means gone for good.
 *
 * @param error - Anything a request threw.
 * @returns {boolean} True for a `NotFoundError` from a 404.
 */
function flapped(error: unknown): error is NotFoundError {
  return error instanceof NotFoundError && error.statusCode === 404;
}

function isExplicitMarker(marker: string, suffix: string) {
  return (
    suffix.startsWith(":") ||
    (marker.startsWith("(") && suffix.startsWith(")")) ||
    (marker.startsWith("[") && suffix.startsWith("]"))
  );
}

function partNumber(value: string) {
  const markers = /(?:^|[\s([])([1-9]\d*)\/([1-9]\d*)(?=$|[\s)\].,:;!?])/gu;
  const text = value.trim();
  let fallback: { part: number; total: number } | undefined;
  for (const match of text.matchAll(markers)) {
    const part = Number(match[1]);
    const total = Number(match[2]);
    if (!Number.isSafeInteger(total) || part > total) continue;
    const end = match.index + match[0].length;
    const suffix = text.slice(end);
    if (isExplicitMarker(match[0], suffix)) return { part, total };
    if (match.index === 0 || /[([]/u.test(match[0]) || /^(?:[)\]]|[.!?]?$)/u.test(suffix)) {
      fallback ??= { part, total };
    }
  }
  return fallback;
}

type NumberedPost = { readonly author: Readonly<PostAuthor>; readonly text: string };

function gaps(posts: readonly NumberedPost[]): Thread["incomplete"] {
  let expected = 0;
  let author = "";
  const seen = new Set<number>();
  for (const post of posts) {
    const marker = partNumber(post.text);
    if (!marker || marker.total < expected) continue;
    const handle = post.author.handle.toLowerCase();
    if (marker.total > expected) {
      expected = marker.total;
      author = handle;
      seen.clear();
    }
    if (handle === author) seen.add(marker.part);
  }
  return seen.size < expected ? { expected, seen: [...seen].sort((a, b) => a - b) } : undefined;
}

function toAuthor(user: unknown): PostAuthor {
  return compact({
    handle: text(at(user, "screen_name")),
    id: string(at(user, "id")),
    name: string(at(user, "name")),
    url: string(at(user, "url")),
  });
}

type TimelineFilter = Readonly<
  Pick<AccountRef, "handle" | "id"> & Pick<AccountPostsOptions, "includeReplies">
>;

const REPLIES_CURSOR = "x:replies:";

function timelineQuery(options: Readonly<AccountPostsOptions>) {
  const continued = options.cursor?.startsWith(REPLIES_CURSOR);
  const cursor = continued ? options.cursor?.slice(REPLIES_CURSOR.length) : options.cursor;
  /** FxTwitter returns 500 unless we ask for replies too. */
  const params = query({ with_replies: "true", cursor });
  return { params, includeReplies: continued ? true : options.includeReplies };
}

type Status = Readonly<Record<string, unknown>>;

function isOwner(user: unknown, owner: TimelineFilter): boolean {
  if (owner.id) return string(at(user, "id")) === owner.id;
  return text(at(user, "screen_name")).toLowerCase() === owner.handle?.toLowerCase();
}

function onTimeline(status: Status, owner: TimelineFilter): boolean {
  const repost = status["reposted_by"];
  if (!owner.includeReplies && !repost && status["replying_to"]) return false;
  return isOwner(repost ?? status["author"], owner);
}

/**
 * Dates the end of a page by the last status the account wrote. Reposts keep the original's date.
 *
 * @param sent - Every status, hidden replies too.
 * @param owner - The account, and `first` when a pin may open the page.
 * @returns {string | undefined} The date, unless only a pin could tell.
 */
function reach(
  sent: readonly Status[],
  owner: TimelineFilter & { readonly first: boolean },
): string | undefined {
  const last = sent.findLastIndex(
    (status) => !status["reposted_by"] && isOwner(status["author"], owner),
  );
  return last > 0 || !owner.first ? isoFromSeconds(sent[last]?.["created_timestamp"]) : undefined;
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
    const author = toAuthor(at(status, "author"));
    const repost = at(status, "reposted_by");
    return compact({
      platform: "x",
      provider: this.name,
      id,
      url: string(at(status, "url")) ?? `https://x.com/${author.handle}/status/${id}`,
      author,
      repostedBy: repost ? toAuthor(repost) : undefined,
      ...articleFields(status, toMedia(records(at(status, "media", "all")))),
      createdAt: isoFromSeconds(at(status, "created_timestamp")),
      replyToId: string(at(status, "replying_to", "status")),
      replies: number(at(status, "replies")),
      reposts: number(at(status, "reposts")),
      likes: number(at(status, "likes")),
      quotes: number(at(status, "quotes")),
      views: number(at(status, "views")),
      raw: when(raw, status),
    });
  }

  /**
   * Maps a timeline or search answer: `results` plus a cursor pair.
   *
   * @param body - The parsed answer.
   * @param options - Keep raw statuses and, for timelines, pick out the account's posts.
   * @returns {PostPage} The posts and the cursor for older ones.
   */
  private toPage(
    body: unknown,
    options: {
      readonly raw?: boolean;
      readonly owner?: TimelineFilter;
    },
  ): PostPage {
    const { owner, raw } = options;
    const sent = records(at(body, "results"));
    const posts: Post[] = [];
    for (const status of sent) {
      if (owner && !onTimeline(status, owner)) continue;
      posts.push(this.toPost(status, raw));
    }
    const cursor = when(sent.length > 0, string(at(body, "cursor", "bottom")));
    return compact({
      posts,
      nextCursor: cursor && owner?.includeReplies ? REPLIES_CURSOR + cursor : cursor,
    });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const body = await this.json(`${this.baseURL}/2/status/${encodeURIComponent(ref.id)}`, options);
    return requestedPost(ref.id, this.toPost(at(body, "status"), options.raw));
  }

  /**
   * Fetches the chain and the replies FxTwitter returns. Even an empty page can carry a cursor.
   *
   * @param ref - Any status of the thread.
   * @param options - `cursor` for more replies, `newestFirst` to rank them by time, not likes.
   * @returns {Promise<Thread>} The status, with the chain's first post as root on the first page.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const params = {
      ranking_mode: when(options.newestFirst === true, "recency"),
      cursor: options.cursor,
    };
    const path = `/2/conversation/${encodeURIComponent(ref.id)}${query(params)}`;
    const body = await this.json(`${this.baseURL}${path}`, options);
    const focal = this.toPost(at(body, "status"), options.raw);
    const sent = records(at(body, "replies"));
    const replies = this.statuses(sent, options.raw);
    const posts = options.cursor ? replies : this.chain(body, focal, options.raw).concat(replies);
    const incomplete = gaps(posts);
    const root = options.cursor ? undefined : posts.shift();
    return compact({
      platform: "x",
      provider: this.name,
      id: focal.id,
      url: focal.url,
      root,
      posts,
      incomplete,
      nextCursor: when(sent.length > 0, string(at(body, "cursor", "bottom"))),
    });
  }

  /**
   * Takes the chain from the first post down to the status.
   *
   * @param body - The conversation answer.
   * @param focal - The status, for an answer without a chain.
   * @param raw - Whether to keep each status on its post.
   * @returns {Post[]} The chain, at least the status itself.
   */
  private chain(body: unknown, focal: Post, raw?: boolean): Post[] {
    const chain = this.statuses(at(body, "thread"), raw);
    return chain.length > 0 ? chain : [focal];
  }

  /**
   * Maps a list of statuses, leaving out the placeholders for deleted or withheld ones.
   *
   * @param list - The list as the API sent it.
   * @param raw - Whether to keep each status on its post.
   * @returns {Post[]} The posts.
   */
  private statuses(list: unknown, raw?: boolean): Post[] {
    return records(list)
      .filter((status) => status["type"] !== "tombstone")
      .map((status) => this.toPost(status, raw));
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

  /**
   * A timeline 404 doesn't mean the account has no posts.
   *
   * @param ref - Handle or numeric account id.
   * @param options - Window, deadline, signal and `raw`.
   * @returns {Promise<PostPage>} A timeline slice, without replies by default.
   * @throws {NotFoundError} When neither proxy knows the handle.
   * @throws {ResponseError} When the timeline is unavailable.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const { params, includeReplies } = timelineQuery(options);
    const answer = (body: unknown, account: Pick<AccountRef, "handle" | "id">) => {
      const owner = { ...account, includeReplies, first: options.cursor === undefined };
      const oldest = reach(records(at(body, "results")), owner);
      return cutToDates(this.toPage(body, { raw: options.raw, owner }), { ...dates, oldest });
    };
    const key = this.timelineKey(ref);
    const first = await this.timeline(`/${key}/statuses${params}`, options);
    if (!(first instanceof NotFoundError)) {
      return answer(first, ref.handle ? { handle: ref.handle } : { id: ref.id });
    }
    if (!ref.handle) {
      throw new ResponseError(`fxtwitter answered HTTP 404 for the timeline of ${key}. Try again`, {
        provider: this.name,
        cause: first,
      });
    }
    const { id } = await this.lookup(ref, options);
    const byId = id
      ? await this.timeline(`/id:${encodeURIComponent(id)}/statuses${params}`, options)
      : first;
    if (!(byId instanceof NotFoundError)) {
      return answer(byId, { id });
    }
    throw new ResponseError(
      `@${ref.handle} exists, but fxtwitter answered HTTP 404 for its timeline. Try again`,
      { provider: this.name, cause: byId },
    );
  }

  /**
   * Finds the account behind a handle. This proxy's profiles 404 for real accounts too, so
   * VxTwitter gets the second ask.
   *
   * @param ref - The account reference.
   * @param options - Deadline and signal.
   * @returns {Promise<Account>} The account, from whichever proxy found it.
   * @throws {NotFoundError} When neither proxy finds it, or VxTwitter fails to say.
   */
  private async lookup(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions>,
  ): Promise<Account> {
    try {
      return await this.getAccount(ref, options);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
    /** An endpoint override belongs to FxTwitter; the deadline and both signals carry over. */
    const pinned = {
      signal: options.signal,
      timeout: options.timeout,
      provider: "vxtwitter",
      config: { signal: this.signal, timeout: this.timeout },
    };
    return getAccount(ref, pinned).catch((error: unknown) => {
      if (isAbort(error)) throw error;
      const message =
        error instanceof NotFoundError
          ? `Neither fxtwitter nor vxtwitter knows an account @${ref.handle}`
          : `fxtwitter knows no account @${ref.handle}, though it says that of real ones too. Try again`;
      throw new NotFoundError(message, { provider: this.name, cause: error });
    });
  }

  /**
   * Requests a timeline, handing a 404 back instead of throwing it.
   *
   * @param path - Path and query under `/2/profile`.
   * @param options - Deadline and signal.
   * @returns {Promise<unknown>} The parsed body, or the 404 as a `NotFoundError`.
   */
  private async timeline(path: string, options: Readonly<RequestOptions>): Promise<unknown> {
    try {
      return await this.json(`${this.baseURL}/2/profile${path}`, options);
    } catch (error) {
      if (flapped(error)) return error;
      throw error;
    }
  }

  /**
   * Searches statuses. No matches is a 200, so a 404 means the search broke.
   *
   * @param search - The text.
   * @param options - Window, deadline, signal and `raw`.
   * @returns {Promise<PostPage>} A slice of the matches.
   * @throws {ResponseError} On a 404.
   * @throws {SearchUnavailableError} When FxTwitter says search is off.
   */
  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const url = `${this.baseURL}/2/search${query({ q: search.text, cursor: options.cursor })}`;
    const body = await this.json(url, options).catch((error: unknown) => {
      if (
        error instanceof HTTPError &&
        error.statusCode === 503 &&
        error.reason === "X/Twitter search is unavailable due to current API limitations."
      ) {
        throw new SearchUnavailableError(error.statusCode, error.url, error);
      }
      if (!flapped(error)) throw error;
      throw new ResponseError("fxtwitter answered HTTP 404 for a search, so it failed. Try again", {
        provider: this.name,
        cause: error,
      });
    });
    return this.toPage(body, { raw: options.raw });
  }

  /**
   * Bare digits still name a handle.
   *
   * @param ref - The account reference.
   * @returns {string} A handle or an explicit id.
   */
  private timelineKey(ref: Readonly<AccountRef>): string {
    if (ref.handle) return this.handle(ref);
    if (!ref.id || !/^\d+$/u.test(ref.id)) {
      throw new InvalidReferenceError("An X account id must contain only digits", {
        provider: this.name,
      });
    }
    return `id:${ref.id}`;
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
