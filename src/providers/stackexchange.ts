/**
 * Stack Exchange through its official API. Without a key an address gets 300 requests a day, so
 * comments arrive nested in the question and answers instead of costing calls of their own.
 */

import { pause, query } from "../core/client.ts";
import { cutToDates, epochSeconds } from "../core/date-window.ts";
import {
  InvalidReferenceError,
  NotFoundError,
  RateLimitError,
  ResponseError,
} from "../core/errors.ts";
import { accountDates, checkSearchFilters, joinSignals, Provider } from "../core/provider.ts";
import { stackExchangeSite } from "../core/stackexchange.ts";
import {
  at,
  clampLimit,
  compact,
  decodeEntities,
  filled,
  htmlToText,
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
  Quota,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 30, max: 100 } as const;

/** Saved field lists. They never expire, and `/filters/<id>` spells one out. */
const FILTERS = {
  plain:
    "!)grEm9kxsqur-5jO_(Pgkxts0dASSu61hX)tPqCfve1d2FWdq)H45RzpujtW)iV8zVufutMyrhD1NLYl6jEVYNezR8VMNqegtWXxi",
  withComments:
    "!JJO*fwjOfK)LDribXJjJEOtl96ozBtDgkzP*iydEMPU_stdC6h4RXSH474.DMzxKqAVBcQmCTwJsxs9*SNTmaImCLSaYHro57gg(kKi",
} as const;

/** Live answers took from 0.3 to 24 seconds on the same day. */
const TIMEOUT_MS = 30_000;

/** A longer pause is the caller's to schedule. */
const MAX_WAIT_MS = 10_000;

/** When each method of an endpoint may be called again, on any site. Ignoring `backoff` gets a client banned. */
const resting = new Map<string, number>();

type RawItem = Readonly<Record<string, unknown>>;

interface Answer {
  readonly items: readonly RawItem[];
  readonly hasMore: boolean;
  readonly quota: Quota | undefined;
}

interface Call {
  readonly site: string;
  readonly params?: Readonly<Record<string, string | number | undefined>>;
  readonly options: Readonly<PageOptions>;
}

interface Context {
  readonly site: string;
  readonly keepRaw?: boolean;
}

/** What the first page of a thread adds. Later pages know the question by its id alone. */
interface Opening {
  readonly id: string;
  readonly root?: Post;
  readonly comments: readonly Post[];
}

/** Page size travels in the cursor: page 2 of 5 and page 2 of 30 start in different places. */
interface Slice {
  readonly page: number;
  readonly size: number;
}

function readSlice(cursor: string, provider: string): Slice {
  const [, page, size] = /^([1-9]\d{0,5})\/([1-9]\d?|100)$/u.exec(cursor) ?? [];
  if (page !== undefined && size !== undefined) return { page: Number(page), size: Number(size) };
  throw new InvalidReferenceError(`${JSON.stringify(cursor)} isn't a stackexchange cursor`, {
    provider,
  });
}

function sliceOf(options: Readonly<PageOptions>, provider: string): Slice {
  if (options.cursor !== undefined) return readSlice(options.cursor, provider);
  return { page: 1, size: clampLimit(options.limit, LIMITS) };
}

/* The cursor names the question too, since the reference may be one of its answers. */
function threadSlice(options: Readonly<PageOptions>, provider: string) {
  const [, known, cursor = options.cursor] = /^(\d+):(.*)$/u.exec(options.cursor ?? "") ?? [];
  return { known, slice: sliceOf({ ...options, cursor }, provider) };
}

function nextSlice(slice: Slice, hasMore: boolean): string | undefined {
  return when(hasMore, `${slice.page + 1}/${slice.size}`);
}

/* Undefined when the API reported neither count. */
function postCount(user: RawItem): number | undefined {
  const counts = [number(user.question_count), number(user.answer_count)];
  const known = counts.filter((value) => value !== undefined);
  return known.length === 0 ? undefined : known.reduce((sum, value) => sum + value, 0);
}

function quotaOf(body: unknown): Quota | undefined {
  const max = number(at(body, "quota_max"));
  const remaining = number(at(body, "quota_remaining"));
  return max === undefined || remaining === undefined ? undefined : { max, remaining };
}

/* A link to a question names it as its own thread, though an answer's id redirects there too. */
function lookups({ id, threadId }: Readonly<PostRef>): readonly string[] {
  if (threadId === undefined) return ["answers", "questions"];
  return threadId === id ? ["questions", "answers"] : ["answers"];
}

/* A deleted account leaves its display name behind, or nothing at all. */
function authorOf(owner: unknown): PostAuthor {
  return compact({
    handle: decodeEntities(text(at(owner, "display_name"))),
    id: string(at(owner, "user_id")),
    url: string(at(owner, "link")),
  });
}

function imagesIn(body: string): PostMedia[] | undefined {
  const images = [...body.matchAll(/<img\b[^<>]*\bsrc="([^"<>]+)"/giu)];
  return filled(
    images.map(([, url = ""]): PostMedia => ({ type: "photo", url: decodeEntities(url) })),
  );
}

export class StackExchange extends Provider {
  private async rest(method: string, signal: AbortSignal | undefined): Promise<void> {
    const wait = (resting.get(method) ?? 0) - Date.now();
    if (wait <= 0) return;
    if (wait > MAX_WAIT_MS) {
      throw new RateLimitError(this.name, { retryAfter: Math.ceil(wait / 1000) });
    }
    await pause(wait, signal);
    /** An answer that was still on its way may have asked for more. */
    await this.rest(method, signal);
  }

  private async read(path: string, call: Call): Promise<Answer> {
    const { site, params, options } = call;
    const method = `${this.baseURL}${path.replaceAll(/\d+/gu, "{id}")}`;
    await this.rest(method, joinSignals(options.signal, this.signal));
    const search = query({ site, filter: FILTERS.plain, ...params, key: this.apiKey });
    const timeout = options.timeout ?? this.timeout ?? TIMEOUT_MS;
    const body = await this.json(`${this.baseURL}${path}${search}`, { ...options, timeout });
    const backoff = number(at(body, "backoff"));
    if (backoff !== undefined) {
      resting.set(method, Math.max(resting.get(method) ?? 0, Date.now() + backoff * 1000));
    }
    const items = at(body, "items");
    if (!Array.isArray(items)) {
      throw new ResponseError(`stackexchange answered ${path} without items`, {
        provider: this.name,
      });
    }
    return { items: records(items), hasMore: at(body, "has_more") === true, quota: quotaOf(body) };
  }

  private toPost(raw: RawItem, context: Context): Post {
    const answerId = string(raw.answer_id);
    const questionId = string(raw.question_id);
    const id = answerId ?? questionId ?? text(raw.post_id);
    const isAnswer = answerId !== undefined || raw.post_type === "answer";
    const body = text(raw.body);
    return compact({
      platform: "stackexchange",
      provider: this.name,
      id,
      url: string(raw.link) ?? `https://${context.site}/q/${id}`,
      author: authorOf(raw.owner),
      text: htmlToText(body),
      title: when(!isAnswer, decodeEntities(text(raw.title))),
      createdAt: isoFromSeconds(raw.creation_date),
      editedAt: isoFromSeconds(raw.last_edit_date),
      threadId: isAnswer ? questionId : id,
      replyToId: when(isAnswer, questionId),
      community: context.site,
      replies: number(raw.answer_count) ?? number(raw.comment_count),
      likes: number(raw.score),
      views: number(raw.view_count),
      media: imagesIn(body),
      raw: when(context.keepRaw, raw),
    });
  }

  private toComment(raw: RawItem, context: Context): Post {
    const url = text(raw.link);
    return compact({
      platform: "stackexchange",
      provider: this.name,
      id: `comment${text(raw.comment_id)}`,
      url,
      author: authorOf(raw.owner),
      text: htmlToText(text(raw.body)),
      createdAt: isoFromSeconds(raw.creation_date),
      threadId: /\/questions\/(\d+)/u.exec(url)?.[1],
      replyToId: string(raw.post_id),
      community: context.site,
      likes: number(raw.score),
      raw: when(context.keepRaw, raw),
    });
  }

  private commentsOf(raw: RawItem, context: Context): Post[] {
    return records(raw.comments).map((comment) => this.toComment(comment, context));
  }

  private missing(what: string, site: string): NotFoundError {
    return new NotFoundError(`${site} has no ${what}`, { provider: this.name });
  }

  /**
   * Fetches a question, an answer or a comment. Without a thread id the number is looked up among
   * answers first, since that's what an `/a/` link leaves out. A miss costs a second request.
   *
   * @param ref - The reference, with its site in `host`.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Post>} The post.
   * @throws {NotFoundError} When the site has no such post.
   */
  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const site = stackExchangeSite(ref.host);
    const context = { site, keepRaw: options.raw };
    const comment = /^comment(\d+)$/u.exec(ref.id)?.[1];
    if (comment !== undefined) {
      const { items, quota } = await this.read(`/comments/${comment}`, { site, options });
      if (items[0]) return compact({ ...this.toComment(items[0], context), quota });
      throw this.missing(`comment ${comment}`, site);
    }
    for (const kind of lookups(ref)) {
      // oxlint-disable-next-line no-await-in-loop -- The second lookup is only for a miss.
      const { items, quota } = await this.read(`/${kind}/${ref.id}`, { site, options });
      if (items[0]) return compact({ ...this.toPost(items[0], context), quota });
    }
    throw this.missing(`post ${ref.id}`, site);
  }

  private async open(ref: Readonly<ThreadRef>, call: Call): Promise<Opening> {
    const context = { site: call.site, keepRaw: call.options.raw };
    for (const path of [`/questions/${ref.id}`, `/answers/${ref.id}/questions`]) {
      // oxlint-disable-next-line no-await-in-loop -- The second lookup is only for an answer's id.
      const [raw] = (await this.read(path, call)).items;
      if (raw) {
        const root = this.toPost(raw, context);
        return { id: root.id, root, comments: this.commentsOf(raw, context) };
      }
    }
    throw this.missing(`question ${ref.id}`, call.site);
  }

  private answers(id: string, slice: Slice, call: Readonly<Call & { newest?: boolean }>) {
    const sort = call.newest === true ? "creation" : "votes";
    const params = { ...call.params, sort, order: "desc", page: slice.page, pagesize: slice.size };
    return this.read(`/questions/${id}/answers`, { ...call, params });
  }

  /**
   * Reads a question and a page of its answers, best voted first as on the site. Each answer is
   * followed by its comments, so a page holds more posts than its limit of answers.
   *
   * @param ref - The question, or any answer to it.
   * @param options - `limit` counts answers, `newestFirst` sorts them by date.
   * @returns {Promise<Thread>} The question on the first page, and the answers with comments.
   * @throws {NotFoundError} When the site has no such question.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const site = stackExchangeSite(ref.host);
    const context = { site, keepRaw: options.raw };
    const call = { site, options, params: { filter: FILTERS.withComments } };
    const { known, slice } = threadSlice(options, this.name);
    const opening = known === undefined ? await this.open(ref, call) : { id: known, comments: [] };
    const { id, root, comments }: Opening = opening;
    const page = await this.answers(id, slice, { ...call, newest: options.newestFirst });
    const next = nextSlice(slice, page.hasMore);
    return compact({
      platform: "stackexchange",
      provider: this.name,
      id,
      url: root?.url ?? `https://${site}/questions/${id}`,
      title: root?.title ?? string(decodeEntities(text(page.items[0]?.title))),
      root,
      posts: [
        ...comments,
        ...page.items.flatMap((item) => [
          this.toPost(item, context),
          ...this.commentsOf(item, context),
        ]),
      ],
      nextCursor: when(next, `${id}:${next}`),
      quota: page.quota,
    });
  }

  private accountId(ref: Readonly<AccountRef>): string {
    if (ref.id !== undefined && /^\d+$/u.test(ref.id)) return ref.id;
    throw new InvalidReferenceError(
      "stackexchange looks accounts up by the number in the profile link, since names repeat",
      { provider: this.name },
    );
  }

  /**
   * Fetches a profile on one site. The same person has another id on the next one.
   *
   * @param ref - The account, by numeric id, with its site in `host`.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Account>} The account.
   * @throws {NotFoundError} When the site has no such user.
   */
  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const site = stackExchangeSite(ref.host);
    const id = this.accountId(ref);
    const { items, quota } = await this.read(`/users/${id}`, { site, options });
    const [user] = items;
    if (!user) throw this.missing(`account ${id}`, site);
    const { handle, url } = authorOf(user);
    return compact({
      platform: "stackexchange",
      provider: this.name,
      handle,
      id,
      url: url ?? `https://${site}/users/${id}`,
      description: string(htmlToText(text(user.about_me))),
      createdAt: isoFromSeconds(user.creation_date),
      posts: postCount(user),
      reputation: number(user.reputation),
      quota,
      raw: when(options.raw, user),
    });
  }

  private async list(path: string, call: Call): Promise<PostPage> {
    const slice = sliceOf(call.options, this.name);
    const params = { ...call.params, order: "desc", page: slice.page, pagesize: slice.size };
    const { items, hasMore, quota } = await this.read(path, { ...call, params });
    const context = { site: call.site, keepRaw: call.options.raw };
    return compact({
      posts: items.map((item) => this.toPost(item, context)),
      nextCursor: nextSlice(slice, hasMore),
      quota,
    });
  }

  /**
   * Lists an account's questions and answers, newest first. The API leaves the question's id off
   * an answer here. Its link still opens the whole thread.
   *
   * @param ref - The account, by numeric id, with its site in `host`.
   * @param options - `limit`, `cursor`, deadline and signal.
   * @returns {Promise<PostPage>} The posts.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const site = stackExchangeSite(ref.host);
    const path = `/users/${this.accountId(ref)}/posts`;
    const params = {
      sort: "creation",
      fromdate: dates.since && epochSeconds(dates.since),
      /** Inclusive in the docs, exclusive in the answers. The page gets cut either way. */
      todate: dates.until && epochSeconds(dates.until),
    };
    return cutToDates(await this.list(path, { site, options, params }), dates);
  }

  /**
   * Searches the questions of one site, most relevant first.
   *
   * @param search - The text, with the site in `host`.
   * @param options - `limit`, `cursor`, deadline and signal.
   * @returns {Promise<PostPage>} The matching questions.
   */
  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const site = stackExchangeSite(search.host);
    const params = { q: search.text, sort: "relevance" };
    return this.list("/search/advanced", { site, options, params });
  }
}
