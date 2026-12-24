/**
 * Bitcointalk itself, read the way a guest sees it. The forum has no API, so this parses the SMF
 * pages: twenty posts to a topic page, twenty to a page of an account's history.
 */

import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError } from "../core/errors.ts";
import { accountDates, Provider } from "../core/provider.ts";
import { compact, decodeEntities, htmlToText, numericCursor, string, when } from "../core/text.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  Post,
  PostAuthor,
  PostPage,
  PostRef,
  RequestOptions,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";

/** The header says ISO-8859-1; the bytes are Windows-1252, curly quotes and all. */
const CHARSET = "windows-1252";

const PAGE_SIZE = 20;

/** Past the last post the forum clips the offset to the last page. */
const LAST_PAGE = 999_999;

const ORIGIN = "https://bitcointalk.org/index.php";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const TIMESTAMP =
  /(?:([A-Z][a-z]+) (\d{1,2}), (\d{4}),|(Today)(?:<\/b>)? at) (\d{1,2}):(\d{2}):(\d{2}) ([AP]M)/u;

/**
 * Reads a forum timestamp. Guests see UTC; a post from the current day says "Today at" instead of
 * its date.
 *
 * @param text - Text holding `January 19, 2020, 07:08:13 PM` or `Today at 08:09:43 PM`.
 * @param now - The current time, for "Today".
 * @returns {string | undefined} ISO 8601, or nothing when the text holds no timestamp.
 */
export function parseForumDate(text: string, now: Readonly<Date> = new Date()): string | undefined {
  const match = TIMESTAMP.exec(text);
  if (!match) return undefined;
  const [, monthName = "", day, year, today, hour, minute, second, half] = match;
  const [fullYear, month, date] = today
    ? [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()]
    : [Number(year), MONTHS.indexOf(monthName), Number(day)];
  if (month === -1) return undefined;
  const hours = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
  return new Date(
    Date.UTC(fullYear, month, date, hours, Number(minute), Number(second)),
  ).toISOString();
}

/**
 * Cuts the contents of the `<div>` that opens at `start`, counting nested ones: a post holds a
 * `<div>` per quote, so the first closing tag isn't the post's.
 *
 * @param page - The page HTML.
 * @param start - Index of the opening `<div`.
 * @returns {string} The inner HTML, or what is left of the page when the tags don't balance.
 */
function innerDiv(page: string, start: number): string {
  const open = page.indexOf(">", start) + 1;
  const tag = /<(\/?)div\b/giu;
  tag.lastIndex = open;
  let depth = 1;
  for (let match = tag.exec(page); match; match = tag.exec(page)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return page.slice(open, match.index);
  }
  return page.slice(open);
}

/**
 * Reads the largest page offset the navigation links to.
 *
 * @param page - The page HTML.
 * @param pattern - Matches a page link, capturing its offset.
 * @returns {number} The offset of the last page, 0 for a single page.
 */
function lastOffset(page: string, pattern: Readonly<RegExp>): number {
  let last = 0;
  for (const match of page.matchAll(pattern)) last = Math.max(last, Number(match[1]));
  return last;
}

/**
 * Reads who wrote a post from the column beside it.
 *
 * @param block - The post's HTML, from its author column on.
 * @returns {PostAuthor} Name and profile; a deleted account leaves only its name, in bold.
 */
function authorOf(block: string): PostAuthor {
  const [, id, linked] = /action=profile;u=(\d+)"[^>]*>([^<]*)<\/a>/u.exec(block) ?? [];
  const handle = linked ?? /<b>([^<]*)<\/b>/u.exec(block)?.[1] ?? "";
  return compact({
    handle: decodeEntities(handle),
    id,
    url: when(id, `${ORIGIN}?action=profile;u=${id}`),
  });
}

/**
 * Writes the permalink of a message.
 *
 * @param topic - Topic id.
 * @param id - Message id.
 * @returns {string} The URL the forum itself links to.
 */
function permalink(topic: string, id: string): string {
  return `${ORIGIN}?topic=${topic}.msg${id}#msg${id}`;
}

/**
 * Works out which page of a topic the forum served and where the walk goes next.
 *
 * @param page - The page HTML.
 * @param topic - Topic id.
 * @param newest - Whether the walk runs from the end back.
 * @returns {{ current: number; next: string | undefined }} The offset of this page, read from the
 *   bold number in the navigation rather than from the offset asked for, and the next offset.
 */
function pageWindow(
  page: string,
  topic: string,
  newest: boolean,
): { current: number; next: string | undefined } {
  const current = (Number(/\[<b>(\d+)<\/b>\]/u.exec(page)?.[1] ?? 1) - 1) * PAGE_SIZE;
  const last = Math.max(current, lastOffset(page, new RegExp(`topic=${topic}\\.(\\d+)"`, "gu")));
  const next = current + (newest ? -PAGE_SIZE : PAGE_SIZE);
  return { current, next: when(next >= 0 && next <= last, String(next)) };
}

/**
 * Refuses an id that isn't a plain number before it reaches a URL or a pattern.
 *
 * @param id - A topic or message id.
 * @returns {string} The same id.
 * @throws {InvalidReferenceError} When it holds anything but digits.
 */
function numeric(id: string): string {
  if (/^\d{1,12}$/u.test(id)) return id;
  throw new InvalidReferenceError(`${JSON.stringify(id)} isn't a bitcointalk id`);
}

export class Bitcointalk extends Provider {
  /**
   * Maps one post of a topic page.
   *
   * @param block - The post's HTML, from its author column on.
   * @param topic - Topic id.
   * @param raw - Whether to keep the post's HTML on the result.
   * @returns {Post[]} The post, or nothing for a block that isn't one.
   */
  private topicPost(block: string, topic: string, raw?: boolean): Post[] {
    const id = /id="subject_(\d+)"/u.exec(block)?.[1];
    const body = block.indexOf('<div class="post"');
    if (!id || body === -1) return [];
    // A message opened by its own link gets an arrow in a `<span>` before the subject.
    const subject =
      /id="subject_\d+">(?:<span[^>]*>[^<]*<\/span>)?<a [^>]*>([^<]*)<\/a>/u.exec(block)?.[1] ?? "";
    const dates = block.slice(block.indexOf(`id="subject_${id}"`), body);
    const edited = /Last edit: ([^<"]*)/u.exec(dates)?.[1] ?? "";
    const html = innerDiv(block, body);
    return [
      compact({
        platform: "bitcointalk",
        provider: this.name,
        id,
        url: permalink(topic, id),
        author: authorOf(block),
        text: htmlToText(html),
        title: string(decodeEntities(subject)),
        createdAt: parseForumDate(dates.replaceAll(/Last edit:[^<"]*/gu, "")),
        editedAt: parseForumDate(edited),
        threadId: topic,
        raw: when(raw, html),
      }),
    ];
  }

  /**
   * Requests one page of a topic and maps its posts.
   *
   * @param topic - Topic id.
   * @param position - A post offset, or `msg<id>` for the page holding that message.
   * @param options - Deadline, signal and `raw`.
   * @returns {Promise<{ page: string; posts: Post[] }>} The page HTML and its posts, oldest first.
   */
  private async topicPage(
    topic: string,
    position: number | string,
    options: Readonly<RequestOptions>,
  ): Promise<{ page: string; posts: Post[] }> {
    const page = await this.text(
      `${this.baseURL}/index.php?topic=${topic}.${position}`,
      options,
      CHARSET,
    );
    const posts = page
      .split('class="poster_info"')
      .slice(1)
      .flatMap((block) => this.topicPost(block, topic, options.raw));
    return { page, posts };
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const { id, threadId } = ref;
    if (!threadId) {
      throw new InvalidReferenceError("bitcointalk needs the topic to find a message in", {
        provider: this.name,
      });
    }
    const { posts } = await this.topicPage(numeric(threadId), `msg${numeric(id)}`, options);
    const post = posts.find((candidate) => candidate.id === id);
    if (!post) {
      throw new NotFoundError(`bitcointalk has no message ${id} in topic ${threadId}`, {
        provider: this.name,
      });
    }
    return post;
  }

  /**
   * Fetches one page of a topic. Pages hold twenty posts whatever `limit` says, and the cursor is
   * the offset of the next page in the direction the call walks.
   *
   * @param ref - The topic.
   * @param options - `cursor` for a later page, `newestFirst` to start at the end and walk back.
   * @returns {Promise<Thread>} The page; the opening post is `root` when the page starts the topic.
   */
  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const newest = options.newestFirst === true;
    const start = numericCursor(options.cursor) ?? (newest ? LAST_PAGE : 0);
    const { page, posts } = await this.topicPage(numeric(ref.id), start, options);
    if (posts.length === 0) {
      throw new NotFoundError(`bitcointalk has no topic ${ref.id}`, { provider: this.name });
    }
    const { current, next } = pageWindow(page, ref.id, newest);
    const [root, rest] = current === 0 ? [posts[0], posts.slice(1)] : [undefined, posts];
    return compact({
      platform: "bitcointalk",
      provider: this.name,
      id: ref.id,
      url: `${ORIGIN}?topic=${ref.id}.0`,
      title: string(decodeEntities(/<title>([^<]*)<\/title>/u.exec(page)?.[1] ?? "")),
      root,
      posts: newest ? rest.toReversed() : rest,
      nextCursor: next,
    });
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const id = this.accountId(ref);
    const url = `${this.baseURL}/index.php?action=profile;u=${id}`;
    const page = await this.text(url, options, CHARSET);
    const fields = new Map<string, string>();
    const row = /<td><b>(?:<a [^>]*>)?([^<:]+)(?:<\/a>)?:\s*<\/b><\/td>\s*<td>([^<]*)<\/td>/gu;
    for (const [, label = "", value = ""] of page.matchAll(row)) {
      fields.set(label.trim(), decodeEntities(value).trim());
    }
    const handle = fields.get("Name");
    if (!handle) {
      throw new NotFoundError(`bitcointalk has no profile u=${id}`, { provider: this.name });
    }
    const count = (label: string) => numericCursor(fields.get(label));
    return compact({
      platform: "bitcointalk",
      provider: this.name,
      handle,
      id,
      url: `${ORIGIN}?action=profile;u=${id}`,
      description: fields.get("Position"),
      createdAt: parseForumDate(fields.get("Date Registered") ?? ""),
      posts: count("Posts"),
      reputation: count("Merit"),
    });
  }

  /**
   * Maps one entry of an account's post history.
   *
   * @param block - The entry's HTML.
   * @param author - The account, the same for every entry.
   * @param raw - Whether to keep the post's HTML on the result.
   * @returns {Post[]} The post, or nothing for a block that isn't one.
   */
  private historyPost(block: string, author: Readonly<PostAuthor>, raw?: boolean): Post[] {
    const [, topic, id, subject = ""] =
      /topic=(\d+)\.msg(\d+)#msg\d+">([^<]*)<\/a>/u.exec(block) ?? [];
    const body = block.indexOf('<div class="post"');
    if (!topic || !id || body === -1) return [];
    const html = innerDiv(block, body);
    const posted = /\bon: (.*)/u.exec(block.slice(0, body))?.[1] ?? "";
    return [
      compact({
        platform: "bitcointalk",
        provider: this.name,
        id,
        url: permalink(topic, id),
        author: { ...author },
        text: htmlToText(html),
        title: string(decodeEntities(subject)),
        createdAt: parseForumDate(posted),
        threadId: topic,
        raw: when(raw, html),
      }),
    ];
  }

  /**
   * Fetches one page of an account's post history, newest first, twenty to a page.
   *
   * @param ref - The account, by numeric id.
   * @param options - `cursor` for a later page.
   * @returns {Promise<PostPage>} The posts and the offset of the next page.
   */
  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const id = this.accountId(ref);
    const start = numericCursor(options.cursor) ?? 0;
    const url = `${this.baseURL}/index.php?action=profile;u=${id};sa=showPosts;start=${start}`;
    const page = await this.text(url, options, CHARSET);
    const name = /<title>[^<]*?posts of:?\s*([^<]*)<\/title>/iu.exec(page)?.[1] ?? "";
    const author = {
      handle: decodeEntities(name).trim(),
      id,
      url: `${ORIGIN}?action=profile;u=${id}`,
    };
    const posts = page
      .split('class="titlebg2"')
      .slice(1)
      .flatMap((block) => this.historyPost(block, author, options.raw));
    const more = start + PAGE_SIZE <= lastOffset(page, /sa=showPosts;start=(\d+)"/gu);
    const nextCursor = when(posts.length > 0 && more, String(start + PAGE_SIZE));
    return cutToDates(compact({ posts, nextCursor }), dates);
  }

  /**
   * Takes the numeric id out of a reference; the forum has no lookup by name for guests.
   *
   * @param ref - The account reference.
   * @returns {string} The `u=` number.
   * @throws {InvalidReferenceError} When the reference carries only a name.
   */
  private accountId(ref: Readonly<AccountRef>): string {
    if (!ref.id || !/^\d+$/u.test(ref.id)) {
      throw new InvalidReferenceError(
        "bitcointalk looks profiles up by their u= number, not by name",
        { provider: this.name },
      );
    }
    return ref.id;
  }
}
