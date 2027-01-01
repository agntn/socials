/**
 * HN Search, the Algolia index of Hacker News. One request returns a story with its whole comment
 * tree, and it is the only source that searches the site.
 */

import { query } from "../core/client.ts";
import { epochSeconds } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  htmlToText,
  isoFromDate,
  number,
  numericCursor,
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
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 20, max: 100 } as const;

const ORIGIN = "https://news.ycombinator.com";

/**
 * Reads the body of an item node or a search hit; the two name the same field differently.
 *
 * @param item - The record as the API sent it.
 * @returns {string} The body as text, empty for a link story.
 */
function bodyOf(item: Readonly<Record<string, unknown>>): string {
  const html = string(item["text"]) ?? string(item["comment_text"]) ?? text(item["story_text"]);
  return htmlToText(html);
}

export class HnAlgolia extends Provider {
  /**
   * Maps an item node or a search hit.
   *
   * @param item - The record as the API sent it.
   * @param raw - Whether to keep it on the result, without its children.
   * @returns {Post[]} The post, or nothing for a deleted item.
   */
  private toPost(item: Readonly<Record<string, unknown>>, raw?: boolean): Post[] {
    const id = string(item["id"]) ?? string(item["objectID"]);
    const handle = string(item["author"]);
    if (!id || !handle) return [];
    return [
      compact({
        platform: "hackernews",
        provider: this.name,
        id,
        url: `${ORIGIN}/item?id=${id}`,
        author: { handle, url: `${ORIGIN}/user?id=${handle}` },
        text: bodyOf(item),
        title: string(item["title"]),
        createdAt: isoFromDate(item["created_at"]),
        threadId: string(item["story_id"]) ?? id,
        replyToId: string(item["parent_id"]),
        link: string(item["url"]),
        replies: number(item["num_comments"]),
        likes: number(item["points"]),
        raw: when(raw, { ...item, children: undefined }),
      }),
    ];
  }

  /**
   * Flattens a comment tree depth first, so a reply follows the comment it answers.
   *
   * @param children - One level of the tree.
   * @param raw - Whether to keep each node on its post.
   * @returns {Post[]} Every comment at this level and below.
   */
  private flatten(children: readonly Readonly<Record<string, unknown>>[], raw?: boolean): Post[] {
    return children.flatMap((child) => [
      ...this.toPost(child, raw),
      ...this.flatten(records(child["children"]), raw),
    ]);
  }

  /**
   * Runs one search and maps its hits.
   *
   * @param endpoint - `search` for relevance, `search_by_date` for newest first.
   * @param search - Query text and tag filter, and the window; the cursor is the page number.
   * @returns {Promise<PostPage>} The hits, the next page and the size of the match.
   */
  private async search(
    endpoint: "search" | "search_by_date",
    search: Readonly<{
      params: Readonly<Record<string, string | undefined>>;
      options: PageOptions;
    }>,
  ): Promise<PostPage> {
    const { params, options } = search;
    const page = numericCursor(options.cursor) ?? 0;
    const hitsPerPage = clampLimit(options.limit, LIMITS);
    const url = `${this.baseURL}/api/v1/${endpoint}${query({ ...params, hitsPerPage, page })}`;
    const body = await this.json(url, options);
    const pages = number(at(body, "nbPages")) ?? 0;
    return compact({
      posts: records(at(body, "hits")).flatMap((hit) => this.toPost(hit, options.raw)),
      total: number(at(body, "nbHits")),
      nextCursor: when(page + 1 < pages, String(page + 1)),
    });
  }

  /**
   * Requests one item with everything under it.
   *
   * @param id - Item id.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<{ root: Post | undefined; children: Record<string, unknown>[] }>} The item
   *   mapped, absent when deleted, and its child nodes. A missing item is a 404 the client maps.
   */
  private async node(
    id: string,
    options: Readonly<RequestOptions>,
  ): Promise<{ root: Post | undefined; children: Record<string, unknown>[] }> {
    const url = `${this.baseURL}/api/v1/items/${encodeURIComponent(id)}`;
    const [node] = records([await this.json(url, options)]);
    const [root] = node ? this.toPost(node, options.raw) : [];
    return { root, children: records(at(node, "children")) };
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const { root } = await this.node(ref.id, options);
    if (!root) throw new NotFoundError(`hnalgolia has no item ${ref.id}`, { provider: this.name });
    return root;
  }

  /**
   * Fetches a story and its comment tree, flattened depth first. The tree arrives whole, so the
   * cursor is just an offset into it.
   *
   * @param ref - The story, or a comment to read the replies under.
   * @param options - Window; `newestFirst` orders the comments by time instead of by tree.
   * @returns {Promise<Thread>} The root and a slice of everything under it.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const { root, children } = await this.node(ref.id, options);
    const all = this.flatten(children, options.raw);
    if (options.newestFirst === true) {
      all.sort((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""));
    }
    const start = numericCursor(options.cursor) ?? 0;
    const end = start + clampLimit(options.limit, LIMITS);
    return compact({
      platform: "hackernews",
      provider: this.name,
      id: ref.id,
      url: `${ORIGIN}/item?id=${ref.id}`,
      title: root?.title,
      root,
      posts: all.slice(start, end),
      total: all.length,
      nextCursor: when(end < all.length, String(end)),
    });
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const url = `${this.baseURL}/api/v1/users/${encodeURIComponent(wanted)}`;
    const user = await this.json(url, options);
    const handle = string(at(user, "username")) ?? wanted;
    return compact({
      platform: "hackernews",
      provider: this.name,
      handle,
      url: `${ORIGIN}/user?id=${handle}`,
      description: string(htmlToText(text(at(user, "about")))),
      reputation: number(at(user, "karma")),
      raw: when(options.raw, user),
    });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const bounds = [
      dates.since && `created_at_i>=${epochSeconds(dates.since)}`,
      dates.until && `created_at_i<${epochSeconds(dates.until)}`,
    ];
    const params = {
      tags: `author_${this.handle(ref)}`,
      numericFilters: string(bounds.filter(Boolean).join(",")),
    };
    return this.search("search_by_date", { params, options });
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions & { newestFirst?: boolean }> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const params = { query: search.text, tags: "(story,comment)" };
    return this.search(options.newestFirst ? "search_by_date" : "search", { params, options });
  }

  /**
   * Takes the name out of a reference.
   *
   * @param ref - The account reference.
   * @returns {string} The name.
   * @throws {InvalidReferenceError} When the reference carries no name.
   */
  private handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError("hnalgolia accounts go by name", { provider: this.name });
    }
    return ref.handle;
  }
}
