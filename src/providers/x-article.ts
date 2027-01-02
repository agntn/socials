import { at, filled, number, records, string, text, when } from "../core/text.ts";
import type { PostMedia } from "../core/types.ts";

type Entry = Readonly<Record<string, unknown>>;

export const ARTICLE_LINK =
  /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/article\/\d+\/?(?:[?#]\S*)?$/iu;

type Attachments = readonly Readonly<PostMedia>[];

function articleImages(article: unknown, media: Attachments) {
  const urls = new Set([string(at(article, "image"))]);
  const images = new Map<string, string>();
  for (const item of [at(article, "cover_media"), ...records(at(article, "media_entities"))]) {
    const url = string(at(item, "media_info", "original_img_url"));
    const id = string(at(item, "media_id"));
    if (url && id) images.set(id, url);
    urls.add(url);
  }
  for (const item of media) urls.delete(item.url);
  const photos = [...urls].flatMap((url): PostMedia[] => (url ? [{ type: "photo", url }] : []));
  return { images, photos };
}

function embed(entity: unknown, images: ReadonlyMap<string, string>) {
  const data = at(entity, "data");
  switch (at(entity, "type")) {
    case "MEDIA":
      return records(at(data, "mediaItems"))
        .map((item) => images.get(text(item["mediaId"])))
        .filter(Boolean)
        .join("\n");
    case "MARKDOWN":
      return text(at(data, "markdown"));
    case "DIVIDER":
      return "---";
    case "TWEET": {
      const id = string(at(data, "tweetId"));
      return id ? `https://x.com/i/status/${id}` : "";
    }
    default:
      return "";
  }
}

function linkSpan(range: Entry, size: number) {
  const start = number(range["offset"]) ?? -1;
  const length = number(range["length"]) ?? 0;
  const end = start + length;
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && length > 0 && end <= size
    ? { start, end }
    : undefined;
}

interface ArticleContext {
  readonly entities: ReadonlyMap<string, unknown>;
  readonly images: ReadonlyMap<string, string>;
}

function blockText(block: Entry, context: ArticleContext) {
  const value = text(block["text"]);
  const ranges = records(block["entityRanges"]);
  if (!ranges.length) return value;
  const entity = (range: Entry) => context.entities.get(text(range["key"]));
  if (block["type"] === "atomic") {
    return (
      ranges
        .map((range) => embed(entity(range), context.images))
        .filter(Boolean)
        .join("\n") || value
    );
  }
  // Draft counts code points, so an astral character before a link takes one place, not two.
  const chars = Array.from(value);
  for (const range of ranges) {
    const url = string(at(entity(range), "data", "url"));
    const span = linkSpan(range, chars.length);
    if (url && span && chars.slice(span.start, span.end).join("") !== url) {
      chars[span.end - 1] += ` (${url})`;
    }
  }
  return chars.join("");
}

function prefix(type: unknown, index: number) {
  switch (type) {
    case "header-one":
      return "# ";
    case "header-two":
      return "## ";
    case "ordered-list-item":
      return `${index}. `;
    case "unordered-list-item":
      return "- ";
    case "blockquote":
      return "> ";
    default:
      return "";
  }
}

function articleBody(content: unknown, images: ReadonlyMap<string, string>) {
  const entities = new Map<string, unknown>();
  for (const entry of records(at(content, "entityMap"))) {
    entities.set(text(entry["key"]), entry["value"]);
  }
  const context = { entities, images };
  const lines: string[] = [];
  let index = 0;
  for (const block of records(at(content, "blocks"))) {
    const type = block["type"];
    index = type === "ordered-list-item" ? index + 1 : 0;
    const line = blockText(block, context);
    if (line.trim()) lines.push(prefix(type, index) + line);
  }
  return lines.join("\n");
}

/**
 * A link to an X Article isn't the article. Keep it when the source has only a preview.
 *
 * @param status - The source post.
 * @param media - Attachments on the post itself.
 * @returns {object} The post text and attachments, with the article when available.
 */
export function articleFields(status: unknown, media: Attachments) {
  const intro = text(at(status, "text"));
  const article = at(status, "article");
  if (!article) {
    return {
      text: intro,
      media: filled(media),
      isPreview: when(ARTICLE_LINK.test(intro.trim()), true),
    };
  }
  const { images, photos } = articleImages(article, media);
  const body = articleBody(at(article, "content"), images);
  const content = body || string(at(article, "preview_text"));
  return {
    title: string(at(article, "title")),
    text: content && intro && intro !== content ? `${intro}\n\n${content}` : intro || content || "",
    media: filled([...media, ...photos]),
    isPreview: when(!body, true),
  };
}
