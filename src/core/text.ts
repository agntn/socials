/** Reading what a source sent: HTML flattened to text, JSON fields narrowed one at a time. */

import { html } from "@agntn/encodings/html";

const decoder = new TextDecoder();

/** No-break space, which forums use for indentation. Spelled by code point so it stays visible. */
const NBSP = String.fromCodePoint(0xa0);

/**
 * Resolves HTML character references.
 *
 * @param text - Text with references such as `&amp;` or `&#039;`.
 * @returns {string} The text they stand for.
 */
export function decodeEntities(text: string): string {
  return text.includes("&") ? decoder.decode(html.decode(text)) : text;
}

/** An open list. */
interface List {
  /** The list around it. */
  readonly outer: List | undefined;
  /** Capped so deep lists can't balloon the output. */
  readonly indent: string;
  /** Later lines belong under the text, not the marker. */
  readonly continuation: string;
  /** What the next item is numbered, nothing in a list of dashes. */
  readonly next: number | undefined;
}

/** The text built so far, and the link and list being written. */
interface Flat {
  readonly text: string;
  /** Whitespace after the text, held back so a list can still drop it. */
  readonly gap: string;
  readonly link: Readonly<{ href: string; start: number }> | undefined;
  /** The innermost open list. */
  readonly list: List | undefined;
  /** The outermost open list has an item already. */
  readonly listed: boolean;
  /** The last thing written is a bare `- ` or `1. `. */
  readonly marked: boolean;
  /** Spaces in a code block count. */
  readonly pre: boolean;
}

/** One tag as the scanner met it. */
interface Tag {
  /** Lowercase element name, empty for markup that isn't an element. */
  readonly name: string;
  readonly closing: boolean;
  /** Everything between the angle brackets. */
  readonly source: string;
  /** Index right after the tag. */
  readonly end: number;
}

/** What a tag does to the text: returns the state after it. */
type Handler = (flat: Flat, source: string) => Flat;

/**
 * Adds a run of text. Whitespace waits in the gap, and right after an item's marker it's dropped.
 *
 * @param flat - The text so far.
 * @param run - What to add.
 * @returns {Flat} The text with the run.
 */
function add(flat: Flat, run: string): Flat {
  const visible = run.trimEnd();
  if (visible === "") return flat.marked ? flat : { ...flat, gap: flat.gap + run };
  const line = flat.gap + (flat.marked ? visible.trimStart() : visible);
  const indent = flat.list?.indent && flat.list.continuation;
  const aligned = indent
    ? line.replaceAll(flat.pre ? /\n(?!\n)/gu : /\n[ \t]*(?=[^ \t\n])/gu, `\n${indent}`)
    : line;
  return {
    ...flat,
    text: flat.text + aligned,
    gap: run.slice(visible.length),
    marked: false,
  };
}

/**
 * Makes a handler that appends fixed text.
 *
 * @param addition - What the tag stands for in plain text.
 * @returns {Handler} The handler.
 */
function append(addition: string): Handler {
  return (flat) => add(flat, addition);
}

/** One attribute of a tag, or the space before it. */
const ATTRIBUTE =
  /[\t\n\f\r /]+|([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\t\n\f\r "'>][^\t\n\f\r >]*))?)?/guy;

/**
 * Reads an attribute of a tag. Text inside another attribute's value doesn't count.
 *
 * @param source - The tag's source.
 * @param name - Lowercase attribute name.
 * @returns {string | undefined} Its value, empty without one, or nothing when it isn't there.
 */
function attribute(source: string, name: string): string | undefined {
  ATTRIBUTE.lastIndex = 0;
  for (const [, key, double, single, bare] of source.matchAll(ATTRIBUTE)) {
    if (key?.toLowerCase() === name) return decodeEntities(double ?? single ?? bare ?? "");
  }
  return undefined;
}

/**
 * Reads an attribute as a whole number.
 *
 * @param source - The tag's source.
 * @param name - Lowercase attribute name.
 * @returns {number | undefined} The number, or nothing without a usable one.
 */
function integer(source: string, name: string): number | undefined {
  const digits = /^\s*([+-]?\d{1,9})(?!\d)/u.exec(attribute(source, name) ?? "")?.[1];
  return digits === undefined ? undefined : Number(digits);
}

/**
 * Starts a list item: right under the previous one, whatever whitespace came between them.
 *
 * @param flat - The text so far.
 * @param source - The tag's source.
 * @returns {Flat} The text with a number or a dash waiting for its item.
 */
const openItem: Handler = (flat, source) => {
  const { list } = flat;
  const next = list?.next === undefined ? undefined : (integer(source, "value") ?? list.next);
  const indent = list ? list.indent : "";
  const marker = next === undefined ? "-" : `${next}.`;
  return {
    ...flat,
    text: `${flat.text}${flat.listed ? "" : flat.gap}\n${indent}${marker} `,
    gap: "",
    list:
      list && next !== undefined
        ? { ...list, next: next + 1, continuation: indent + " ".repeat(marker.length + 1) }
        : list,
    listed: true,
    marked: true,
  };
};

/**
 * Enters a code block, which keeps its indentation even right after an item's marker.
 *
 * @param flat - The text so far.
 * @returns {Flat} The same text.
 */
const openCode: Handler = (flat) => ({ ...flat, marked: false, pre: true });

/**
 * Enters a list. A nested one carries on the items of the list around it.
 *
 * @param flat - The text so far.
 * @param next - The first item's number, or nothing for dashes.
 * @returns {Flat} The same text, one list deeper.
 */
function openList(flat: Flat, next?: number): Flat {
  const indent = flat.list ? `${flat.list.indent}  `.slice(0, 32) : "";
  return {
    ...flat,
    list: { outer: flat.list, next, indent, continuation: `${indent}  ` },
    listed: flat.list !== undefined && flat.listed,
  };
}

/**
 * Reads where an `<ol>` starts counting. A reversed one gets dashes: it counts down to its last item.
 *
 * @param source - The tag's source.
 * @returns {number | undefined} Its `start`, 1 without a usable one, nothing when reversed.
 */
function firstNumber(source: string): number | undefined {
  return attribute(source, "reversed") === undefined ? (integer(source, "start") ?? 1) : undefined;
}

/**
 * Leaves a list.
 *
 * @param flat - The text so far.
 * @returns {Flat} The text with a line break after the list.
 */
const closeList: Handler = (flat) => add({ ...flat, list: flat.list?.outer, marked: false }, "\n");

/**
 * Ends a link: its address follows the label, unless the label already shows it.
 *
 * @param flat - The text so far.
 * @returns {Flat} The text with the address, and no open link.
 */
const closeLink: Handler = (flat) => {
  const { link, text } = flat;
  if (!link) return flat;
  const label = text.slice(link.start).trim();
  const shown = label === link.href || link.href.startsWith("#");
  const address = label === "" ? link.href : ` (${link.href})`;
  return { ...(shown ? flat : add(flat, address)), link: undefined };
};

const OPENING: Readonly<Record<string, Handler>> = {
  br: append("\n"),
  // Hacker News separates paragraphs with a bare `<p>` and never closes it.
  p: append("\n\n"),
  li: openItem,
  ul: (flat) => openList(flat),
  ol: (flat, source) => openList(flat, firstNumber(source)),
  pre: openCode,
  img: (flat, source) => append(/\balt="([^"]*)"/iu.exec(source)?.[1] ?? "")(flat, source),
  a: (flat, source) => {
    const href = /\bhref="([^"]*)"/iu.exec(source)?.[1];
    return { ...flat, link: href === undefined ? undefined : { href, start: flat.text.length } };
  },
};

const BLOCKS = ["p", "div", "tr", "table", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"];

const CLOSING: Readonly<Record<string, Handler>> = {
  a: closeLink,
  pre: (flat) => add({ ...flat, pre: false }, "\n"),
  ul: closeList,
  ol: closeList,
  ...Object.fromEntries(BLOCKS.map((name): [string, Handler] => [name, append("\n")])),
};

/**
 * Finds where a tag ends. A `>` inside a quoted attribute value doesn't count.
 *
 * @param fragment - The HTML.
 * @param open - Index of a `<`.
 * @returns {number} The index right after the tag, or -1 when it never closes.
 */
function tagEnd(fragment: string, open: number): number {
  const name = /<\/?[A-Za-z][^\t\n\f\r />]*/uy;
  name.lastIndex = open;
  if (!name.test(fragment)) return fragment.indexOf(">", open) + 1 || -1;
  let end = name.lastIndex;
  ATTRIBUTE.lastIndex = end;
  while (ATTRIBUTE.test(fragment)) end = ATTRIBUTE.lastIndex;
  return fragment[end] === ">" ? end + 1 : -1;
}

/**
 * Reads the tag or comment that opens at `open`.
 *
 * @param fragment - The HTML.
 * @param open - Index of a `<`.
 * @returns {Tag | undefined} The tag, or nothing when it never closes.
 */
function readTag(fragment: string, open: number): Tag | undefined {
  if (fragment.startsWith("<!--", open)) {
    const close = fragment.indexOf("-->", open);
    return close === -1 ? undefined : { name: "", closing: false, source: "", end: close + 3 };
  }
  const end = tagEnd(fragment, open);
  if (end === -1) return undefined;
  const source = fragment.slice(open + 1, end - 1);
  const name = /^\/?([A-Za-z][A-Za-z\d]*)(?=[\t\n\f\r /]|$)/u.exec(source)?.[1] ?? "";
  return { name: name.toLowerCase(), closing: source.startsWith("/"), source, end };
}

/**
 * Finds where text resumes after a tag, jumping over the contents of a script or a style.
 *
 * @param fragment - Original HTML. Lowercasing `İ` shifts every offset after it.
 * @param tag - The tag just read.
 * @returns {number} The index to continue from, or -1 when the element never ends.
 */
function resume(fragment: string, tag: Tag): number {
  if (tag.closing || (tag.name !== "script" && tag.name !== "style")) return tag.end;
  const close =
    tag.name === "script" ? /<\/script(?=[\t\n\f\r />])/gi : /<\/style(?=[\t\n\f\r />])/gi;
  close.lastIndex = tag.end;
  const match = close.exec(fragment);
  return match ? tagEnd(fragment, match.index) : -1;
}

/**
 * Flattens an HTML fragment into plain text: line breaks for block ends, a dash or a number for
 * list items, a link's address after its label when the two differ, references resolved last.
 *
 * One pass over the input, tag by tag. The input is whatever a stranger posted, and a pattern
 * that rescans from every `<a` or `<!--` goes quadratic on a post built to make it. An unclosed
 * tag, comment or script swallows the rest, as it would in a browser.
 *
 * @param fragment - HTML of one post.
 * @returns {string} Plain text, trimmed, with at most one blank line in a row.
 */
export function htmlToText(fragment: string): string {
  let flat: Flat = {
    text: "",
    gap: "",
    link: undefined,
    list: undefined,
    listed: false,
    marked: false,
    pre: false,
  };
  let index = 0;
  while (index !== -1 && index < fragment.length) {
    const open = fragment.indexOf("<", index);
    const tag = open === -1 ? undefined : readTag(fragment, open);
    flat = add(flat, fragment.slice(index, open === -1 ? undefined : open));
    if (!tag) break;
    const handler = (tag.closing ? CLOSING : OPENING)[tag.name];
    if (handler) flat = handler(flat, tag.source);
    index = resume(fragment, tag);
  }
  return decodeEntities(flat.text)
    .replaceAll(NBSP, " ")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * Reads a Unix timestamp in seconds as ISO 8601.
 *
 * @param seconds - Seconds since the epoch.
 * @returns {string | undefined} The instant, or nothing for a value that isn't one.
 */
export function isoFromSeconds(seconds: unknown): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Reads a date string in any format `Date` understands as ISO 8601.
 *
 * @param value - A date as the source wrote it.
 * @returns {string | undefined} The instant, or nothing for a value that isn't one.
 */
export function isoFromDate(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Settles how many posts a call asks for.
 *
 * @param limit - The caller's wish.
 * @param bounds - The source's default and its ceiling.
 * @returns {number} A whole number from 1 to the ceiling.
 */
export function clampLimit(
  limit: number | undefined,
  bounds: Readonly<{ fallback: number; max: number }>,
): number {
  if (limit === undefined || !Number.isFinite(limit)) return bounds.fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), bounds.max);
}

/**
 * Reads a cursor that is a plain non-negative whole number: an offset or a page.
 *
 * @param cursor - `nextCursor` of an earlier slice.
 * @returns {number | undefined} The number, or nothing without a usable cursor.
 */
export function numericCursor(cursor: string | undefined): number | undefined {
  return cursor !== undefined && /^\d{1,9}$/u.test(cursor) ? Number(cursor) : undefined;
}

/**
 * Narrows parsed JSON to an object whose fields can be read one by one.
 *
 * @param value - Parsed JSON.
 * @returns {Record<string, unknown> | undefined} The object, or nothing for anything else.
 */
export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Walks parsed JSON down a path of keys.
 *
 * @param value - Parsed JSON.
 * @param path - Keys to follow, outermost first.
 * @returns {unknown} What sits at the end, or `undefined` when the path leaves the objects.
 */
export function at(value: unknown, ...path: readonly string[]): unknown {
  let current = value;
  for (const key of path) current = record(current)?.[key];
  return current;
}

/**
 * Reads a field as a string, taking a number as its decimal form.
 *
 * @param value - A field of parsed JSON.
 * @returns {string | undefined} The string, or nothing for an empty or missing one.
 */
export function string(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  return typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;
}

/**
 * Reads a field as a string that may be empty.
 *
 * @param value - A field of parsed JSON.
 * @returns {string} The string, empty when the field holds none.
 */
export function text(value: unknown): string {
  return string(value) ?? "";
}

/**
 * Reads a field as a finite number.
 *
 * @param value - A field of parsed JSON.
 * @returns {number | undefined} The number, or nothing.
 */
export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Reads a field as a list of objects, dropping anything else in it.
 *
 * @param value - A field of parsed JSON.
 * @returns {Record<string, unknown>[]} The objects, possibly none.
 */
export function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): Record<string, unknown>[] => {
    const entry = record(item);
    return entry ? [entry] : [];
  });
}

/**
 * Keeps a value only under a condition, for optional fields of a result.
 *
 * @param condition - Anything; truthy keeps the value.
 * @param value - The value.
 * @returns {T | undefined} The value, or nothing.
 */
export function when<T>(condition: unknown, value: T): T | undefined {
  return condition ? value : undefined;
}

/**
 * Keeps a list only when it has entries.
 *
 * @param list - The list.
 * @returns {T[] | undefined} The list, or nothing for an empty one.
 */
export function filled<T>(list: readonly T[]): T[] | undefined {
  return list.length > 0 ? [...list] : undefined;
}

/**
 * Drops fields that are `undefined`, so a result reads the same through JSON and through code.
 *
 * @param value - An object with optional fields spelled out.
 * @returns {T} The same object without the empty ones.
 */
export function compact<const T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key];
  }
  return value;
}
