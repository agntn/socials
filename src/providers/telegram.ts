/** Telegram serves a post widget even when it won't show the channel history. */

import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { accountDates, checkSearchFilters, Provider } from "../core/provider.ts";
import { telegramChannel, telegramPost } from "../core/refs.ts";
import { clampLimit, compact, htmlToText, isoFromDate } from "../core/text.ts";
import type {
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  RequestOptions,
  SearchQuery,
} from "../core/types.ts";

const MESSAGE = /<div class="tgme_widget_message [^"]*" data-post="/u;
const TEXT = /<div class="tgme_widget_message_text [^"]*"[^>]*>(.*?)<\/div>/su;
const MISSING = /<div class="tgme_widget_message_error"[^>]*>\s*Post not found\s*<\/div>/u;

function unavailable(channel: string): ResponseError {
  return new ResponseError(`Telegram has no public preview for ${channel}`, {
    provider: "telegram",
  });
}

function identity(fragment: string, channel: string) {
  const [, handle, number] = /^([a-z0-9_]+)\/([1-9]\d{0,9})"/iu.exec(fragment) ?? [];
  if (!handle || handle.toLowerCase() !== channel.toLowerCase() || !number) {
    throw unavailable(channel);
  }
  return { handle, number };
}

function message(fragment: string, channel: string, raw?: boolean): Post {
  const { handle, number } = identity(fragment, channel);
  const id = `${handle}/${number}`;
  const html = TEXT.exec(fragment)?.[1];
  const datetime = /<time datetime="([^"]+)"/u.exec(fragment)?.[1];
  const createdAt = isoFromDate(datetime);
  if (!createdAt && !html) throw unavailable(channel);
  return compact({
    platform: "telegram",
    provider: "telegram",
    id,
    url: `https://t.me/${id}`,
    author: { handle },
    text: htmlToText(html ?? ""),
    createdAt,
    raw: raw ? { "data-post": id, html, datetime } : undefined,
  });
}

function preview(html: string, channel: string, options: Readonly<PageOptions>): PostPage {
  const [header, ...fragments] = html.split(MESSAGE);
  const limit = clampLimit(options.limit, { fallback: 20, max: 100 });
  const posts: Post[] = [];
  let before = Number(options.cursor ?? Infinity);
  for (const fragment of fragments.reverse()) {
    const post = message(fragment, channel, options.raw);
    const number = Number(post.id.split("/")[1]);
    if (number >= before) throw unavailable(channel);
    posts.push(post);
    before = number;
    if (posts.length === limit) break;
  }
  if (!posts.length) throw unavailable(channel);
  const more = posts.length < fragments.length || /data-before="[1-9]\d*"/u.test(String(header));
  return compact({ posts, nextCursor: more ? String(before) : undefined });
}

/** A channel and a message number together identify a Telegram post. */
export class Telegram extends Provider {
  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const { channel, id } = telegramPost(ref.id);
    const html = await this.text(`${this.baseURL}/${channel}/${id}?embed=1&mode=tme`, options);
    if (MISSING.test(html)) {
      throw new NotFoundError(`Telegram couldn't find ${ref.id}`, { provider: this.name });
    }
    const [, fragment] = html.split(MESSAGE, 2);
    if (!fragment) throw unavailable(ref.id);
    const post = message(fragment, channel, options.raw);
    if (post.id.toLowerCase() !== ref.id.toLowerCase()) throw unavailable(ref.id);
    return post;
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const page = await this.channelPage(telegramChannel(ref.handle ?? ""), options);
    return cutToDates(page, dates);
  }

  override async searchPosts(
    { author, ...search }: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    if (!author) {
      throw new InvalidReferenceError("Telegram search needs a public channel handle in author");
    }
    const channel = telegramChannel(author.replace(/^@/u, ""));
    checkSearchFilters(search, this.name);
    if (!search.text.trim()) {
      throw new InvalidReferenceError("Enter text to search for in the Telegram channel");
    }
    return this.channelPage(channel, options, search.text);
  }

  private async channelPage(
    channel: string,
    options: Readonly<PageOptions>,
    query?: string,
  ): Promise<PostPage> {
    const { cursor } = options;
    if (cursor !== undefined && !/^[1-9]\d{0,9}$/u.test(cursor)) {
      throw new InvalidReferenceError("Use the message number from the previous Telegram page", {
        provider: this.name,
      });
    }
    const url = new URL(`${this.baseURL}/s/${channel}`);
    if (query !== undefined) url.searchParams.set("q", query);
    if (cursor) url.searchParams.set("before", cursor);
    const html = await this.text(url.href, options);
    if (query !== undefined && html.includes('<div class="tme_no_messages_found">')) {
      return { posts: [] };
    }
    return preview(html, channel, options);
  }
}
