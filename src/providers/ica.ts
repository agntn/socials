import { query } from "../core/client.ts";
import { cutToDates } from "../core/date-window.ts";
import { InvalidReferenceError, NotFoundError, ResponseError } from "../core/errors.ts";
import { accountDates, Provider } from "../core/provider.ts";
import { telegramChannel, telegramPost } from "../core/refs.ts";
import {
  clampLimit,
  compact,
  htmlToText,
  isoFromSeconds,
  number,
  record,
  records,
} from "../core/text.ts";
import type {
  AccountPostsOptions,
  AccountRef,
  Post,
  PostMedia,
  PostPage,
  PostRef,
  RequestOptions,
} from "../core/types.ts";

const LIMITS = { fallback: 10, max: 100 } as const;

function publicChannel(handle: string): string {
  const channel = telegramChannel(handle);
  if (/bot$/iu.test(channel)) {
    throw new InvalidReferenceError("i-c-a.su refuses names ending in bot", {
      provider: "ica",
    });
  }
  return channel;
}

function pagination(channel: string, options: Readonly<AccountPostsOptions>) {
  const limit = clampLimit(options.limit, LIMITS);
  if (options.cursor === undefined) return { limit, page: 1 };
  const match = /^ica:([a-z0-9_]+):([1-9]\d{0,2}):([1-9]\d{0,8})$/u.exec(options.cursor);
  const size = Number(match?.[2]);
  if (
    !match ||
    match[1] !== channel ||
    size > LIMITS.max ||
    (options.limit !== undefined && size !== limit)
  ) {
    throw new InvalidReferenceError("Keep the i-c-a.su channel and page size with the cursor", {
      provider: "ica",
    });
  }
  return { limit: size, page: Number(match[3]) };
}

function malformed(): ResponseError {
  return new ResponseError("i-c-a.su returned an invalid message list", {
    provider: "ica",
  });
}

function messageId(value: unknown): number {
  const id = number(value);
  if (!id || !Number.isSafeInteger(id) || id < 1) throw malformed();
  return id;
}

type Media = Readonly<Record<string, unknown>>;

function documentType(media: Media): PostMedia["type"] {
  const { attributes, mime_type: mime } = record(media.document) ?? {};
  const flags = records(attributes);
  // Telegram also sends looping GIFs as MP4.
  if (mime === "image/gif" || flags.some((a) => a._ === "documentAttributeAnimated")) return "gif";
  if (
    media.video === true ||
    media.round === true ||
    flags.some((a) => a._ === "documentAttributeVideo")
  )
    return "video";
  if (typeof mime === "string" && mime.startsWith("video/")) return "video";
  return "link";
}

function attachments(
  media: Media | undefined,
  baseURL: string,
  id: string,
): PostMedia[] | undefined {
  if (media?._ !== "messageMediaPhoto" && media?._ !== "messageMediaDocument") return undefined;
  const type = media._ === "messageMediaPhoto" ? "photo" : documentType(media);
  return [{ type, url: `${baseURL}/media/${id}` }];
}

function previewLink(media?: Media): string | undefined {
  if (media?._ !== "messageMediaWebPage") return undefined;
  const url = record(media.webpage)?.url;
  return typeof url === "string" && /^https?:\/\//iu.test(url) && URL.canParse(url)
    ? url
    : undefined;
}

export class Ica extends Provider {
  private post(value: unknown, channel: string, raw?: boolean): Post | undefined {
    const message = record(value);
    if (!message) throw malformed();
    if (message._ === "messageService" || message._ === "messageEmpty") return undefined;
    const createdAt = isoFromSeconds(message.date);
    if (!createdAt || typeof message.message !== "string") throw malformed();
    const id = `${channel}/${messageId(message.id)}`;
    const media = record(message.media);
    return compact({
      platform: "telegram",
      provider: "ica",
      id,
      url: `https://t.me/${id}`,
      author: { handle: channel },
      text: htmlToText(message.message),
      media: attachments(media, this.baseURL, id),
      link: previewLink(media),
      createdAt,
      editedAt: isoFromSeconds(message.edit_date),
      views: number(message.views),
      reposts: number(message.forwards),
      raw: raw ? message : undefined,
    });
  }

  private async messages(url: string, options: Readonly<RequestOptions>) {
    const data = record(await this.json(url, options));
    if (!Array.isArray(data?.messages)) throw malformed();
    return { messages: data.messages as unknown[], total: number(data.count) };
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    const { channel, id } = telegramPost(ref.id);
    const url = `${this.baseURL}/json/${publicChannel(channel)}${query({ id, limit: 1 })}`;
    const { messages } = await this.messages(url, options);
    const result = messages.length ? this.post(messages[0], channel, options.raw) : undefined;
    if (result?.id !== ref.id) {
      throw new NotFoundError(`i-c-a.su couldn't find ${ref.id}`, { provider: this.name });
    }
    return result;
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const channel = publicChannel(ref.handle ?? "");
    const key = channel.toLowerCase();
    const { limit, page } = pagination(key, options);
    const url = `${this.baseURL}/json/${channel}${query({ limit, page })}`;
    const { messages, total } = await this.messages(url, options);
    if (messages.length > limit) throw malformed();
    const posts: Post[] = [];
    for (const message of messages) {
      const entry = this.post(message, channel, options.raw);
      if (entry) posts.push(entry);
    }
    const more = messages.length === limit && (total === undefined || page * limit < total);
    const nextCursor = more ? `ica:${key}:${limit}:${page + 1}` : undefined;
    return cutToDates(compact({ posts, total, nextCursor }), dates);
  }
}
