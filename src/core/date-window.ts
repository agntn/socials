import { InvalidReferenceError } from "./errors.ts";
import { compact, when } from "./text.ts";
import type { PostPage } from "./types.ts";

export function instant(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  const iso = Number.isFinite(time) ? new Date(time).toISOString() : undefined;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value) ||
    !iso?.startsWith(value.slice(0, 19))
  ) {
    throw new InvalidReferenceError(`${field} needs a UTC timestamp like 2010-01-01T00:00:00Z`);
  }
  return iso;
}

/** UTC bounds as `toISOString` writes them, so they compare as text. */
export interface DateWindow {
  readonly since?: string;
  readonly until?: string;
}

/** The window of an account listing and who serves it. */
export interface AccountDates extends DateWindow {
  readonly provider: string;
}

/**
 * Rounds up, so whole seconds from `since` on and before `until` stay on the right side.
 *
 * @param iso - A bound of the window.
 * @returns {number} Seconds since the epoch.
 */
export function epochSeconds(iso: string): number {
  return Math.ceil(Date.parse(iso) / 1000);
}

export function dateWindow(options: DateWindow): DateWindow {
  const since = instant(options.since, "since");
  const until = instant(options.until, "until");
  if (since && until && since >= until) throw new InvalidReferenceError("since must precede until");
  return { since, until };
}

/**
 * Cuts a newest first page to the dates and ends the list once it's past `since`.
 *
 * @param page - The page as the source sent it.
 * @param dates - The window, and `oldest` where the last post is a bad witness.
 * @returns {PostPage} The posts inside the window.
 */
export function cutToDates(
  page: PostPage,
  dates: AccountDates & { readonly oldest?: string | undefined },
): PostPage {
  const { since, until, provider } = dates;
  if (since === undefined && until === undefined) return page;
  const last = page.posts.findLast((post) => post.createdAt !== undefined)?.createdAt;
  const oldest = "oldest" in dates ? dates.oldest : last;
  const done = since !== undefined && oldest !== undefined && oldest < since;
  const inside = ({ createdAt }: Readonly<{ createdAt?: string }>) =>
    createdAt !== undefined &&
    (since === undefined || createdAt >= since) &&
    (until === undefined || createdAt < until);
  return compact({
    provider,
    posts: page.posts.filter(inside),
    nextCursor: when(!done, page.nextCursor),
    quota: page.quota,
  });
}
