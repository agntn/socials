/**
 * Discourse forums through their public JSON. Topics carry the first twenty posts and a stream of
 * every post id, so a whole thread is read in batches without a key.
 */

import { query } from "../core/client.ts";
import { discourseOrigin } from "../core/discourse.ts";
import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  htmlToText,
  isoFromDate,
  number,
  numericCursor,
  record,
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
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 30, max: 100 } as const;

const SEARCH_PAGE_SIZE = 50;

const DEFAULT_BATCH_SIZE = 20;

const LIKE_ACTION = "2";

type RawPost = Readonly<Record<string, unknown>>;

interface PostContext {
  readonly origin: string;
  readonly keepRaw?: boolean;
  readonly id?: string;
  readonly title?: string;
  readonly replyToId?: string;
  readonly slug?: string;
  readonly topicId?: string;
  readonly isPreview?: boolean;
  readonly authorFallback?: string;
}

function numericId(value: string, what: string, provider: string): string {
  if (/^\d{1,15}$/u.test(value)) return value;
  throw new InvalidReferenceError(`${JSON.stringify(value)} isn't a discourse ${what}`, {
    provider,
  });
}

function accountHandle(ref: Readonly<AccountRef>, provider: string): string {
  if (ref.handle !== undefined) return ref.handle;
  throw new InvalidReferenceError("discourse looks accounts up by username", { provider });
}

function topicPath(
  origin: string,
  topic: Readonly<{ id: string; slug?: string }>,
  postNumber?: string,
): string {
  const base =
    topic.slug === undefined
      ? `${origin}/t/${topic.id}`
      : `${origin}/t/${encodeURIComponent(topic.slug)}/${topic.id}`;
  return postNumber === undefined ? base : `${base}/${postNumber}`;
}

function postPermalink(origin: string, raw: RawPost, context: PostContext): string {
  const slug = string(raw.topic_slug) ?? context.slug;
  const topicId = string(raw.topic_id) ?? context.topicId;
  const postNumber = string(raw.post_number);
  if (topicId !== undefined && postNumber !== undefined) {
    return topicPath(origin, { id: topicId, slug }, postNumber);
  }
  const relative = string(raw.post_url);
  return relative?.startsWith("/") === true ? `${origin}${relative}` : origin;
}

function authorOf(raw: RawPost, origin: string, fallback?: string): PostAuthor {
  const handle =
    text(raw.username) || text(raw.display_username) || text(raw.acting_username) || fallback || "";
  return compact({
    handle,
    id: string(raw.user_id) ?? string(raw.acting_user_id),
    name: string(raw.name) ?? string(raw.acting_name),
    url: when(handle !== "", `${origin}/u/${encodeURIComponent(handle)}`),
  });
}

function likesOf(raw: RawPost): number | undefined {
  if (Array.isArray(raw.actions_summary)) {
    const like = records(raw.actions_summary).find((action) => string(action.id) === LIKE_ACTION);
    return number(like?.count) ?? 0;
  }
  return number(raw.like_count);
}

function editedAt(raw: RawPost): string | undefined {
  const created = string(raw.created_at);
  const updated = string(raw.updated_at);
  return updated !== undefined && updated !== created ? isoFromDate(updated) : undefined;
}

function postNumbers(posts: Iterable<RawPost>): Map<string, string> {
  const numbers = new Map<string, string>();
  for (const post of posts) {
    const number = string(post.post_number);
    const id = string(post.id);
    if (number !== undefined && id !== undefined) numbers.set(number, id);
  }
  return numbers;
}

function postsById(rows: readonly RawPost[]): Map<string, RawPost> {
  const byId = new Map<string, RawPost>();
  for (const row of rows) {
    const id = string(row.id);
    if (id !== undefined) byId.set(id, row);
  }
  return byId;
}

export class Discourse extends Provider {
  private toPost(raw: RawPost, context: PostContext): Post {
    return compact({
      platform: "discourse",
      provider: this.name,
      id: context.id ?? string(raw.id) ?? "",
      url: postPermalink(context.origin, raw, context),
      author: authorOf(raw, context.origin, context.authorFallback),
      text: htmlToText(text(raw.cooked) || text(raw.blurb) || text(raw.excerpt)),
      isPreview: context.isPreview,
      title: context.title,
      createdAt: isoFromDate(raw.created_at),
      editedAt: editedAt(raw),
      threadId: string(raw.topic_id) ?? context.topicId,
      replyToId: context.replyToId,
      replies: number(raw.reply_count),
      likes: likesOf(raw),
      raw: when(context.keepRaw, raw),
    });
  }

  private replyTo(raw: RawPost, topicId: string, known?: ReadonlyMap<string, string>) {
    const number = string(raw.reply_to_post_number);
    if (number === undefined || topicId === "") return undefined;
    return known?.get(number) ?? `${topicId}/${number}`;
  }

  private async postByNumber(
    origin: string,
    pair: Readonly<{ topicId: string; postNumber: string }>,
    options: Readonly<RequestOptions>,
  ): Promise<Post> {
    const url = `${origin}/t/${pair.topicId}/${pair.postNumber}.json`;
    const topic = record(await this.json(url, options));
    const posts = records(at(topic, "post_stream", "posts"));
    const raw = posts.find((post) => string(post.post_number) === pair.postNumber);
    if (!raw) {
      throw new NotFoundError(`discourse has no post ${pair.postNumber} in topic ${pair.topicId}`, {
        provider: this.name,
      });
    }
    return this.toPost(raw, {
      origin,
      keepRaw: options.raw,
      title: when(pair.postNumber === "1", string(at(topic, "title"))),
      slug: string(at(topic, "slug")),
      topicId: pair.topicId,
      replyToId: this.replyTo(raw, pair.topicId, postNumbers(posts)),
    });
  }

  private async postById(
    origin: string,
    id: string,
    options: Readonly<RequestOptions>,
  ): Promise<Post> {
    const raw = record(await this.json(`${origin}/posts/${id}.json`, options));
    if (!raw || string(raw.id) === undefined) {
      throw new NotFoundError(`discourse has no post ${id}`, { provider: this.name });
    }
    const topicId = string(raw.topic_id) ?? "";
    return this.toPost(raw, {
      origin,
      keepRaw: options.raw,
      replyToId: this.replyTo(raw, topicId),
    });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const origin = discourseOrigin(ref.host, this.baseURL);
    const pair = /^(\d+)\/(\d+)$/u.exec(ref.id);
    if (pair) {
      return this.postByNumber(
        origin,
        { topicId: pair[1] ?? "", postNumber: pair[2] ?? "" },
        options,
      );
    }
    return this.postById(origin, numericId(ref.id, "post id", this.name), options);
  }

  private streamOf(topic: RawPost, id: string): string[] {
    const stream = at(topic, "post_stream", "stream");
    if (!Array.isArray(stream)) {
      throw new ResponseError(`discourse answered topic ${id} without a post stream`, {
        provider: this.name,
      });
    }
    return stream.flatMap((value) => {
      const postId = string(value);
      return postId === undefined ? [] : [postId];
    });
  }

  private sliceThread(
    ordered: readonly string[],
    rootId: string | undefined,
    options: Readonly<ThreadOptions>,
  ): { ids: string[]; end: number } {
    const start = numericCursor(options.cursor) ?? 0;
    const limit =
      options.limit === undefined || !Number.isFinite(options.limit)
        ? undefined
        : Math.max(1, Math.trunc(options.limit));
    let end = start;
    let counted = 0;
    while (end < ordered.length) {
      const postId = ordered[end];
      if (postId !== rootId) {
        if (limit !== undefined && counted >= limit) break;
        counted += 1;
      }
      end += 1;
    }
    return { ids: ordered.slice(start, end), end };
  }

  private async fetchPosts(
    topic: RawPost,
    job: Readonly<{
      url: string;
      ids: readonly string[];
      options: Readonly<RequestOptions>;
    }>,
  ): Promise<ReadonlyMap<string, RawPost>> {
    const byId = postsById(records(at(topic, "post_stream", "posts")));
    const missing = job.ids.filter((id) => !byId.has(id));
    const batchSize = Math.min(
      Math.max(1, Math.trunc(number(topic.chunk_size) ?? DEFAULT_BATCH_SIZE)),
      DEFAULT_BATCH_SIZE,
    );
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      const ids = missing.slice(offset, offset + batchSize);
      const params = ids.map((id) => `post_ids[]=${encodeURIComponent(id)}`).join("&");
      // oxlint-disable-next-line no-await-in-loop -- The forum rate-limits guests, so batches go one by one.
      const answer = await this.json(`${job.url}/posts.json?${params}`, job.options);
      for (const post of records(at(answer, "post_stream", "posts"))) {
        const id = string(post.id);
        if (id !== undefined) byId.set(id, post);
      }
      if (ids.some((id) => !byId.has(id))) {
        throw new ResponseError("Discourse omitted posts from the requested batch", {
          provider: this.name,
        });
      }
    }
    return byId;
  }

  private threadPosts(
    job: Readonly<{
      ids: readonly string[];
      byId: ReadonlyMap<string, RawPost>;
      byNumber: ReadonlyMap<string, string>;
      origin: string;
      topicId: string;
      title?: string;
      slug?: string;
      keepRaw?: boolean;
    }>,
  ): { root?: Post; posts: Post[] } {
    const posts: Post[] = [];
    let root: Post | undefined;
    for (const id of job.ids) {
      const raw = job.byId.get(id);
      if (!raw) continue;
      const postNumber = string(raw.post_number);
      const post = this.toPost(raw, {
        origin: job.origin,
        keepRaw: job.keepRaw,
        title: when(postNumber === "1", job.title),
        replyToId: this.replyTo(raw, job.topicId, job.byNumber),
        slug: job.slug,
        topicId: job.topicId,
      });
      if (postNumber === "1") root = post;
      else posts.push(post);
    }
    return compact({ root, posts });
  }

  /**
   * Reads the whole topic unless a limit cuts it short.
   *
   * @param ref - The topic reference.
   * @param options - `limit` caps replies, `cursor` starts at an offset, `newestFirst` reverses.
   * @returns {Promise<Thread>} The topic, its root on the slice that carries it, and its replies.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const id = numericId(ref.id, "topic id", this.name);
    const origin = discourseOrigin(ref.host, this.baseURL);
    const topic = record(await this.json(`${origin}/t/${id}.json`, options));
    if (!topic) {
      throw new ResponseError(`discourse answered topic ${id} with something that isn't a topic`, {
        provider: this.name,
      });
    }
    const stream = this.streamOf(topic, id);
    const ordered = options.newestFirst === true ? stream.toReversed() : stream;
    const { ids, end } = this.sliceThread(ordered, stream[0], options);
    const byId = await this.fetchPosts(topic, { url: `${origin}/t/${id}`, ids, options });
    const topicId = string(topic.id) ?? id;
    const slug = string(topic.slug);
    const title = string(topic.title);
    const { root: opening, posts } = this.threadPosts({
      ids,
      byId,
      byNumber: postNumbers(byId.values()),
      origin,
      topicId,
      title,
      slug,
      keepRaw: options.raw,
    });
    return compact({
      platform: "discourse",
      provider: this.name,
      id: topicId,
      url: topicPath(origin, { id: topicId, slug }),
      title,
      root: opening,
      posts,
      total: stream.length,
      nextCursor: when(end < ordered.length, String(end)),
    });
  }

  /**
   * Fetches a forum profile.
   *
   * @param ref - The account reference, by username.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Account>} The account.
   * @throws {NotFoundError} When the forum has no such user.
   */
  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const handle = accountHandle(ref, this.name);
    const origin = discourseOrigin(ref.host, this.baseURL);
    const body = await this.json(`${origin}/u/${encodeURIComponent(handle)}.json`, options);
    const user = record(at(body, "user"));
    const username = string(user?.username);
    if (!user || username === undefined) {
      throw new NotFoundError(`discourse has no account ${handle}`, { provider: this.name });
    }
    const bio = string(user.bio_cooked) ?? string(user.bio_excerpt);
    return compact({
      platform: "discourse",
      provider: this.name,
      handle: username,
      id: string(user.id),
      name: string(user.name),
      url: `${origin}/u/${encodeURIComponent(username)}`,
      description: bio === undefined ? undefined : htmlToText(bio),
      createdAt: isoFromDate(user.created_at),
      posts: number(user.post_count),
      raw: when(options.raw, user),
    });
  }

  private actionPost(
    action: RawPost,
    job: Readonly<{ origin: string; fallback: string; keepRaw?: boolean }>,
  ): Post[] {
    if (action.deleted === true) return [];
    const topicId = string(action.topic_id);
    const postNumber = string(action.post_number);
    if (topicId === undefined || postNumber === undefined) return [];
    const id = string(action.post_id) ?? `${topicId}/${postNumber}`;
    const title = string(action.title);
    return [
      this.toPost(action, {
        origin: job.origin,
        keepRaw: job.keepRaw,
        id,
        title: postNumber === "1" ? title : undefined,
        replyToId: this.replyTo(action, topicId),
        slug: string(action.slug),
        topicId,
        isPreview: when(action.truncated === true, true),
        authorFallback: job.fallback,
      }),
    ];
  }

  /**
   * Lists an account's topics and replies, newest first, from its action history.
   *
   * @param ref - The account reference, by username.
   * @param options - `limit` and `cursor` for the offset into the history.
   * @returns {Promise<PostPage>} The posts and the offset of the next page.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const handle = accountHandle(ref, this.name);
    const origin = discourseOrigin(ref.host, this.baseURL);
    const limit = clampLimit(options.limit, LIMITS);
    const offset = numericCursor(options.cursor) ?? 0;
    const params = query({ username: handle, filter: "4,5", offset, limit });
    const body = await this.json(`${origin}/user_actions.json${params}`, options);
    const actions = at(body, "user_actions");
    if (!Array.isArray(actions)) {
      throw new ResponseError(`discourse answered ${handle}'s actions without a list`, {
        provider: this.name,
      });
    }
    const posts = records(actions).flatMap((action) =>
      this.actionPost(action, { origin, fallback: handle, keepRaw: options.raw }),
    );
    const nextCursor = when(actions.length >= limit, String(offset + actions.length));
    return cutToDates(compact({ posts, nextCursor }), dates);
  }

  private searchPost(
    post: RawPost,
    job: Readonly<{
      topics: ReadonlyMap<string, RawPost>;
      origin: string;
      keepRaw?: boolean;
    }>,
  ): Post[] {
    const id = string(post.id);
    const topicId = string(post.topic_id);
    const postNumber = string(post.post_number);
    if (id === undefined || topicId === undefined || postNumber === undefined) return [];
    const topic = job.topics.get(topicId);
    return [
      this.toPost(post, {
        origin: job.origin,
        keepRaw: job.keepRaw,
        id,
        title: when(postNumber === "1", string(topic?.title)),
        slug: string(topic?.slug),
        topicId,
        replyToId: this.replyTo(post, topicId),
        isPreview: true,
      }),
    ];
  }

  /**
   * Searches posts by text, fifty hits to a page.
   *
   * @param search - The query and optional forum host.
   * @param options - `cursor` is the page number.
   * @returns {Promise<PostPage>} The matching posts and the next page number.
   */
  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const origin = discourseOrigin(search.host, this.baseURL);
    const page = Math.max(1, numericCursor(options.cursor) ?? 1);
    const params = query({ q: search.text, page: when(page > 1, page) });
    const body = await this.json(`${origin}/search.json${params}`, options);
    const rawPosts = at(body, "posts");
    if (!Array.isArray(rawPosts)) {
      throw new ResponseError("discourse answered a search without posts", { provider: this.name });
    }
    const topics = postsById(records(at(body, "topics")));
    const posts = records(rawPosts).flatMap((post) =>
      this.searchPost(post, { topics, origin, keepRaw: options.raw }),
    );
    const more = at(body, "grouped_search_result", "more_full_page_results");
    const next =
      rawPosts.length > 0 &&
      (typeof more === "boolean" ? more : rawPosts.length >= SEARCH_PAGE_SIZE);
    return compact({ posts, nextCursor: when(next, String(page + 1)) });
  }
}
