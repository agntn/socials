/** Stacker News through its own GraphQL endpoint, the one the site itself calls. No key for reads. */

import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
import {
  at,
  clampLimit,
  compact,
  isoFromDate,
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
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

const LIMITS = { fallback: 21, max: 100 } as const;

const ITEM =
  "id parentId root{id title} title text url createdAt sats ncomments user{id name} sub{name}";

/** Replies come nested; three levels cover most threads without asking for the whole tree. */
const COMMENTS = `comments{ ${ITEM} comments{ comments{ ${ITEM} comments{ comments{ ${ITEM} } } } } }`;

const QUERIES = {
  item: `query($id:ID!){ item(id:$id){ ${ITEM} } }`,
  thread: `query($id:ID!,$sort:String,$cursor:String){ item(id:$id){ ${ITEM} comments(sort:$sort,cursor:$cursor){ cursor ${COMMENTS} } } }`,
  user: "query($name:String!){ user(name:$name){ id name createdAt nitems bio{ text } } }",
  items: `query($name:String,$cursor:String,$limit:Limit){ items(name:$name,sort:"user",type:"all",cursor:$cursor,limit:$limit){ cursor items{ ${ITEM} } } }`,
  search: `query($q:String,$cursor:String){ search(q:$q,cursor:$cursor){ cursor items{ ${ITEM} } } }`,
} as const;

export class StackerNews extends Provider {
  /**
   * Runs one GraphQL query.
   *
   * @param name - Which of the queries above.
   * @param request - Its variables, and the call's deadline and signal.
   * @returns {Promise<unknown>} The `data` object.
   * @throws {ResponseError} When the endpoint reports errors instead of data.
   */
  private async graphql(
    name: keyof typeof QUERIES,
    request: Readonly<{
      variables: Readonly<Record<string, unknown>>;
      options: RequestOptions;
    }>,
  ): Promise<unknown> {
    const body = await this.json(`${this.baseURL}/api/graphql`, request.options, {
      json: { query: QUERIES[name], variables: request.variables },
    });
    const data = at(body, "data");
    if (data === undefined || data === null) {
      const message = string(records(at(body, "errors"))[0]?.["message"]) ?? "no data";
      throw new ResponseError(`stackernews refused the ${name} query: ${message}`, {
        provider: this.name,
      });
    }
    return data;
  }

  /**
   * Maps one item: a post, or a comment when it has a parent.
   *
   * @param item - The item as the API sent it.
   * @param raw - Whether to keep it on the result.
   * @returns {Post[]} The post, or nothing for an item without an id.
   */
  private toPost(item: unknown, raw?: boolean): Post[] {
    const id = string(at(item, "id"));
    if (!id) return [];
    const handle = text(at(item, "user", "name"));
    return [
      compact({
        platform: "stackernews",
        provider: this.name,
        id,
        url: `https://stacker.news/items/${id}`,
        author: compact({
          handle,
          id: string(at(item, "user", "id")),
          url: when(handle, `https://stacker.news/${handle}`),
        }),
        text: text(at(item, "text")),
        title: string(at(item, "title")),
        createdAt: isoFromDate(at(item, "createdAt")),
        threadId: string(at(item, "root", "id")) ?? id,
        replyToId: string(at(item, "parentId")),
        community: string(at(item, "sub", "name")),
        link: string(at(item, "url")),
        replies: number(at(item, "ncomments")),
        likes: number(at(item, "sats")),
        raw: when(raw, item),
      }),
    ];
  }

  /**
   * Flattens nested comments depth first, so a reply follows the comment it answers.
   *
   * @param comments - One level of the tree.
   * @param raw - Whether to keep each item on its post.
   * @returns {Post[]} Every comment at this level and below.
   */
  private flatten(comments: readonly Readonly<Record<string, unknown>>[], raw?: boolean): Post[] {
    return comments.flatMap((comment) => [
      ...this.toPost(comment, raw),
      ...this.flatten(records(at(comment, "comments", "comments")), raw),
    ]);
  }

  /**
   * Maps an `items` or `search` answer.
   *
   * @param list - The object holding `items` and `cursor`.
   * @param raw - Whether to keep each item on its post.
   * @returns {PostPage} The posts and the cursor.
   */
  private toPage(list: unknown, raw?: boolean): PostPage {
    const posts = records(at(list, "items")).flatMap((item) => this.toPost(item, raw));
    return compact({ posts, nextCursor: when(posts.length > 0, string(at(list, "cursor"))) });
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const data = await this.graphql("item", { variables: { id: ref.id }, options });
    const [post] = this.toPost(at(data, "item"), options.raw);
    if (!post)
      throw new NotFoundError(`stackernews has no item ${ref.id}`, { provider: this.name });
    return post;
  }

  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const sort = when(options.newestFirst === true, "recent");
    const variables = { id: ref.id, sort, cursor: options.cursor };
    const item = at(await this.graphql("thread", { variables, options }), "item");
    const [root] = this.toPost(item, options.raw);
    if (!root)
      throw new NotFoundError(`stackernews has no item ${ref.id}`, { provider: this.name });
    return compact({
      platform: "stackernews",
      provider: this.name,
      id: root.id,
      url: root.url,
      title: root.title ?? string(at(item, "root", "title")),
      root,
      posts: this.flatten(records(at(item, "comments", "comments")), options.raw),
      total: root.replies,
      nextCursor: string(at(item, "comments", "cursor")),
    });
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const wanted = this.handle(ref);
    const user = at(await this.graphql("user", { variables: { name: wanted }, options }), "user");
    const handle = string(at(user, "name"));
    if (!handle) {
      throw new NotFoundError(`stackernews has no account ${wanted}`, { provider: this.name });
    }
    return compact({
      platform: "stackernews",
      provider: this.name,
      handle,
      id: string(at(user, "id")),
      url: `https://stacker.news/${handle}`,
      description: string(at(user, "bio", "text")),
      createdAt: isoFromDate(at(user, "createdAt")),
      posts: number(at(user, "nitems")),
      raw: when(options.raw, user),
    });
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const limit = clampLimit(options.limit, LIMITS);
    const variables = { name: this.handle(ref), cursor: options.cursor, limit };
    const data = await this.graphql("items", { variables, options });
    return cutToDates(this.toPage(at(data, "items"), options.raw), dates);
  }

  override async searchPosts(
    search: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(search, this.name);
    const variables = { q: search.text, cursor: options.cursor };
    const data = await this.graphql("search", { variables, options });
    return this.toPage(at(data, "search"), options.raw);
  }

  /**
   * Takes the name out of a reference; the API looks stackers up by name.
   *
   * @param ref - The account reference.
   * @returns {string} The name.
   * @throws {InvalidReferenceError} When the reference carries only an id.
   */
  private handle(ref: Readonly<AccountRef>): string {
    if (!ref.handle) {
      throw new InvalidReferenceError("stackernews looks accounts up by name", {
        provider: this.name,
      });
    }
    return ref.handle;
  }
}
