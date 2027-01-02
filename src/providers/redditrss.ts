/**
 * Reddit's Atom feeds: the one live Reddit surface left that answers without OAuth. No scores, no
 * comment tree, and a tight rate limit, but every public listing has one.
 */

import { query } from "../core/client.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
import {
  clampLimit,
  compact,
  decodeEntities,
  htmlToText,
  isoFromDate,
  when,
} from "../core/text.ts";
import type {
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 25, max: 100 } as const;

const BODY_START = "<!-- SC_OFF -->";
const BODY_END = "<!-- SC_ON -->";

/**
 * Reads the text of one element out of an Atom entry.
 *
 * @param entry - The entry's XML.
 * @param tag - Element name.
 * @returns {string | undefined} The text with XML references resolved, or nothing.
 */
function element(entry: string, tag: string): string | undefined {
  const start = entry.indexOf(`<${tag}`);
  const open = start === -1 ? -1 : entry.indexOf(">", start);
  const end = open === -1 ? -1 : entry.indexOf(`</${tag}>`, open);
  return end === -1 ? undefined : decodeEntities(entry.slice(open + 1, end));
}

/**
 * Reads one attribute of the first matching element.
 *
 * @param entry - The entry's XML.
 * @param pattern - Matches the element, capturing the attribute value.
 * @returns {string | undefined} The value with XML references resolved, or nothing.
 */
function attribute(entry: string, pattern: Readonly<RegExp>): string | undefined {
  const value = pattern.exec(entry)?.[1];
  return value === undefined ? undefined : decodeEntities(value);
}

/**
 * Cuts the post body out of an entry's content. It sits between two markers; around it Reddit
 * adds a thumbnail and "submitted by" links.
 *
 * @param content - The entry's `content`, already unescaped to HTML.
 * @returns {string} The body as text, empty for a link post.
 */
function bodyOf(content: string): string {
  const from = content.indexOf(BODY_START);
  const to = from === -1 ? -1 : content.indexOf(BODY_END, from);
  return to === -1 ? "" : htmlToText(content.slice(from + BODY_START.length, to));
}

/**
 * Strips the `t3_` or `t1_` prefix a fullname carries.
 *
 * @param fullname - A Reddit fullname or a bare id.
 * @returns {string} The bare id.
 */
function bare(fullname: string): string {
  return fullname.replace(/^t\d_/u, "");
}

export class RedditRss extends Provider {
  /**
   * Maps one Atom entry: a submission (`t3_`) or a comment (`t1_`).
   *
   * @param entry - The entry's XML.
   * @param raw - Whether to keep the XML on the result.
   * @returns {Post[]} The post, or nothing for an entry without an id.
   */
  private toPost(entry: string, raw?: boolean): Post[] {
    const id = element(entry, "id") ?? "";
    if (!/^t[13]_[a-z\d]+$/u.test(id)) return [];
    const fallback = `https://www.reddit.com/comments/${bare(id)}`;
    const url = attribute(entry, /<link\b[^>]*\bhref="([^"]*)"/u) ?? fallback;
    const handle = (element(entry, "name") ?? "").replace(/^\/u\//u, "");
    const content = element(entry, "content") ?? "";
    const link = attribute(content, /<a href="([^"]*)">\[link\]<\/a>/u);
    const thread = /\/comments\/([a-z\d]+)/u.exec(url)?.[1];
    return [
      compact({
        platform: "reddit",
        provider: this.name,
        id,
        url,
        author: compact({ handle, url: when(handle, `https://www.reddit.com/user/${handle}`) }),
        text: bodyOf(content),
        title: when(id.startsWith("t3_"), element(entry, "title")),
        createdAt: isoFromDate(element(entry, "published") ?? element(entry, "updated")),
        threadId: when(thread, `t3_${thread}`),
        community: attribute(entry, /<category\b[^>]*\bterm="([^"]*)"/u),
        link: when(link !== url, link),
        raw: when(raw, entry),
      }),
    ];
  }

  /**
   * Requests a feed and maps its entries.
   *
   * @param path - Path and query under the Reddit origin.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<Post[]>} The entries, in feed order.
   */
  private async feed(path: string, options: Readonly<RequestOptions>): Promise<Post[]> {
    const xml = await this.text(`${this.baseURL}${path}`, options);
    return xml
      .split("<entry>")
      .slice(1)
      .flatMap((entry) => this.toPost(entry, options.raw));
  }

  /**
   * Pages a listing feed with Reddit's `after` cursor.
   *
   * @param path - Feed path without a query.
   * @param search - Query parameters besides the window, and the window itself.
   * @returns {Promise<PostPage>} The posts and the fullname to continue after.
   */
  private async listing(
    path: string,
    search: Readonly<{
      params: Readonly<Record<string, string | undefined>>;
      options: PageOptions;
    }>,
  ): Promise<PostPage> {
    const { params, options } = search;
    const limit = clampLimit(options.limit, LIMITS);
    const window = query({ ...params, limit, after: options.cursor });
    const posts = await this.feed(`${path}${window}`, options).catch((error: unknown) => {
      if (!(error instanceof NotFoundError) || error.statusCode !== 404) throw error;
      throw new ResponseError("redditrss couldn't read the Reddit feed (HTTP 404)", {
        provider: this.name,
      });
    });
    return compact({ posts, nextCursor: when(posts.length >= limit, posts.at(-1)?.id) });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const comment = ref.id.startsWith("t1_");
    if (comment && !ref.threadId) {
      throw new InvalidReferenceError("redditrss needs the submission to find a comment in", {
        provider: this.name,
      });
    }
    const path = comment
      ? `/comments/${bare(ref.threadId ?? "")}/_/${bare(ref.id)}.rss`
      : `/comments/${bare(ref.id)}.rss?limit=1`;
    const post = (await this.feed(path, options)).find((candidate) => candidate.id === ref.id);
    if (!post) throw new NotFoundError(`redditrss has no post ${ref.id}`, { provider: this.name });
    return post;
  }

  /**
   * Fetches a submission and the comments its feed lists, in Reddit's own order. The feed is flat:
   * it doesn't say which comment answers which.
   *
   * @param ref - The submission.
   * @param options - `limit` caps the comments; the feed has no cursor.
   * @returns {Promise<Thread>} The submission as root and its comments.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<PageOptions> = {},
  ): Promise<Thread> {
    const limit = clampLimit(options.limit, LIMITS);
    const path = `/comments/${bare(ref.id)}.rss${query({ limit: limit + 1 })}`;
    const entries = await this.feed(path, options);
    const root = entries.find((post) => post.id.startsWith("t3_"));
    if (!root)
      throw new NotFoundError(`redditrss has no thread ${ref.id}`, { provider: this.name });
    return compact({
      platform: "reddit",
      provider: this.name,
      id: root.id,
      url: root.url,
      title: root.title,
      root,
      posts: entries.filter((post) => post !== root).slice(0, limit),
    });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const { since, until } = accountDates(options, this.name);
    if (since !== undefined || until !== undefined) {
      throw new InvalidReferenceError("On Reddit, account dates need arcticshift or pullpush", {
        provider: this.name,
      });
    }
    if (!ref.handle) {
      throw new InvalidReferenceError("redditrss looks accounts up by name", {
        provider: this.name,
      });
    }
    return this.listing(`/user/${encodeURIComponent(ref.handle)}.rss`, { params: {}, options });
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const { community, text } = search;
    if (community === undefined)
      return this.listing("/search.rss", { params: { q: text }, options });
    if (!/^\w{2,21}$/u.test(community)) {
      throw new InvalidReferenceError(`${JSON.stringify(community)} isn't a subreddit name`, {
        provider: this.name,
      });
    }
    const params = { q: text, restrict_sr: "1" };
    return this.listing(`/r/${community}/search.rss`, { params, options });
  }
}
