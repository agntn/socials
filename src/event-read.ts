import { InvalidReferenceError, UnknownProviderError } from "./core/errors.ts";
import { getAccountPosts, getThread, redditArchives, searchPosts } from "./core/operations.ts";
import type { Platform, Post, PostPage } from "./core/types.ts";
import { builtins } from "./providers/index.ts";

/** A pinned source and target. Only searches take filters. */
export type Watch = {
  readonly provider: string;
  readonly target: string;
  readonly host?: string;
  readonly community?: string;
  readonly author?: string;
};

/** The provider capability behind each event. */
export type WatchKind = "thread" | "accountPosts" | "search";

type Source = Watch & { readonly kind: WatchKind };

interface Observation {
  readonly posts: Post[];
  readonly incomplete: boolean;
  readonly limited?: boolean;
}

/** Ninjastic needs one of these reads in ascending order to identify the opener. */
const MAX_PAGES = 3;

/** An overlap on a relevance-ranked page says nothing about newer matches below it. */
const chronological = ["hnalgolia", ...redditArchives, "ninjastic", "telegram"];

function platformFor({ provider, target, kind, host, community, author }: Source): Platform {
  const platform = builtins.find((entry) => entry.key === provider)?.platforms[0];
  if (!platform) {
    throw new UnknownProviderError(
      provider,
      builtins.map((entry) => entry.key),
    );
  }
  if (!target.trim()) throw new InvalidReferenceError("Give a target to watch");
  if (
    kind !== "search" &&
    (host !== undefined || community !== undefined || author !== undefined)
  ) {
    throw new InvalidReferenceError("Only searches take host, community or author filters");
  }
  return platform;
}

/**
 * Reads a fresh window without switching sources or treating a failed request as an empty page.
 *
 * @param watch - The event target and its pinned provider.
 * @param signal - Cancels the current request and any remaining pages.
 * @returns {Promise<Observation>} Distinct posts and the limits of this observation.
 */
export async function readWindow(watch: Source, signal: AbortSignal): Promise<Observation> {
  signal.throwIfAborted();
  const { provider, target, kind, host, community, author } = watch;
  const route = { provider, platform: platformFor(watch), signal };
  const posts = new Map<string, Post>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let rootId: string | undefined;
  let total: number | undefined;
  let incomplete = false;
  let remaining = MAX_PAGES;

  async function nextPage(): Promise<PostPage> {
    signal.throwIfAborted();
    const options = { ...route, cursor };
    if (kind === "accountPosts") return getAccountPosts(target, options);
    if (kind === "search") {
      const search = { ...options, host, community, author, newestFirst: true };
      return searchPosts(target, search);
    }
    const limit = provider === "discourse" ? 20 : undefined;
    const thread = await getThread(target, { ...options, limit, newestFirst: true });
    rootId ??= thread.root?.id;
    incomplete ||= thread.incomplete !== undefined;
    return thread;
  }

  function partial() {
    if (incomplete) return true;
    if (!cursor) {
      if (total === undefined) return false;
      if (kind === "thread" && redditArchives.includes(provider) && cursors.size > 0) {
        return posts.size !== total;
      }
      return posts.size < total;
    }
    if (kind === "thread") return true;
    return kind === "search" && !chronological.includes(provider);
  }

  function finish() {
    if (rootId !== undefined) {
      posts.delete(rootId);
      if (total !== undefined && (provider === "discourse" || provider === "ninjastic")) total--;
    }
    return {
      posts: [...posts.values()],
      incomplete: partial(),
      limited: Boolean(cursor),
    };
  }

  async function identifyOpener() {
    if (kind === "thread" && provider === "ninjastic") {
      const opening = await getThread(target, { ...route, limit: 1 });
      rootId = opening.root?.id;
      remaining--;
    }
  }

  function recordTotal(count: number | undefined) {
    if (count === undefined) return;
    if (total !== undefined && count !== total) incomplete = true;
    total = count;
  }

  await identifyOpener();
  for (let index = 0; index < remaining; index++) {
    const page = await nextPage();
    recordTotal(page.total);
    for (const post of page.posts) {
      if (!posts.has(post.id)) posts.set(post.id, post);
    }
    cursor = page.nextCursor;
    if (!cursor) break;
    if (cursors.has(cursor)) {
      incomplete = true;
      break;
    }
    cursors.add(cursor);
  }
  return finish();
}
