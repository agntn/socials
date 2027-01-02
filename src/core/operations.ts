/** The five reads, each routed to the first provider that can answer for the platform. */

import { checkAccountPage, dateWindow } from "./date-window.ts";
import { OPERATIONS } from "./provider.ts";
import { parseAccountRef, parsePostRef, parseThreadRef } from "./refs.ts";
import { run, walk } from "./resolve.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Platform,
  Post,
  PostPage,
  PostRef,
  ProviderConfig,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "./types.ts";
import { InvalidReferenceError, SocialsError, UnsupportedOperationError } from "./errors.ts";

/** Reddit sources that page comments by time and accept archive filters. */
export const redditArchives: readonly string[] = ["arcticshift", "pullpush"];

/** Where a call goes, on top of what it asks for. */
export interface RouteOptions {
  /** Platform of a bare id or handle. A URL names its own. */
  platform?: Platform;
  /** Use this provider only, instead of walking the platform's fallback order. */
  provider?: string;
  /** Settings for the provider instance: an endpoint override or a key. */
  config?: ProviderConfig;
}

/**
 * Fetches one post.
 *
 * @example
 *   ```ts
 *   const post = await getPost("https://x.com/jack/status/20");
 *   post.text; // "just setting up my twttr"
 *   ```
 *
 * @param input - Post URL, or a bare id together with `platform`.
 * @param options - Routing, deadline, signal and `raw`.
 * @returns {Promise<Post>} The post.
 */
export async function getPost(
  input: string | Readonly<PostRef>,
  options: Readonly<RequestOptions & RouteOptions> = {},
): Promise<Post> {
  const ref = parsePostRef(input, options.platform);
  return run(
    { platform: ref.platform, capability: "post", provider: options.provider },
    (provider) => {
      const operation = provider[OPERATIONS.post];
      if (!operation) throw new UnsupportedOperationError(provider.name, "post", ref.platform);
      return operation.call(provider, ref, options);
    },
    options.config,
  );
}

/**
 * Fetches a thread: its root and a slice of the posts under it.
 *
 * @param input - URL of the thread or of any post in it, or a bare id together with `platform`.
 * @param options - Routing, window, `newestFirst`, deadline and signal.
 * @returns {Promise<Thread>} The thread.
 */
export async function getThread(
  input: string | Readonly<ThreadRef>,
  options: Readonly<ThreadOptions & RouteOptions> = {},
): Promise<Thread> {
  const ref = parseThreadRef(input, options.platform);
  const { provider: pin, cursor, config } = options;
  const timestamp =
    ref.platform === "reddit" && cursor !== undefined && /^\d+(?:\.t1_[a-z0-9]+)?$/u.test(cursor);
  return walk(
    {
      route: { platform: ref.platform, capability: "thread", provider: pin },
      only: timestamp && pin === undefined ? redditArchives : undefined,
      config,
    },
    (provider) => {
      const operation = provider[OPERATIONS.thread];
      if (!operation) throw new UnsupportedOperationError(provider.name, "thread", ref.platform);
      return operation.call(provider, ref, options);
    },
  );
}

/**
 * Fetches one account.
 *
 * @param input - Profile URL, or a handle together with `platform`.
 * @param options - Routing, deadline, signal and `raw`.
 * @returns {Promise<Account>} The account.
 */
export async function getAccount(
  input: string | Readonly<AccountRef>,
  options: Readonly<RequestOptions & RouteOptions> = {},
): Promise<Account> {
  const ref = parseAccountRef(input, options.platform);
  return run(
    { platform: ref.platform, capability: "account", provider: options.provider },
    (provider) => {
      const operation = provider[OPERATIONS.account];
      if (!operation) throw new UnsupportedOperationError(provider.name, "account", ref.platform);
      return operation.call(provider, ref, options);
    },
    options.config,
  );
}

/**
 * Lists what an account posted, newest first.
 *
 * @param input - Profile URL, handle or account reference. X also takes `id:12`.
 * @param options - Routing, window, dates, deadline and signal.
 * @returns {Promise<PostPage>} A slice of the account's posts. With dates it can be
 *   empty and still carry a cursor.
 */
export async function getAccountPosts(
  input: string | Readonly<AccountRef>,
  options: Readonly<AccountPostsOptions & RouteOptions> = {},
): Promise<PostPage> {
  const ref = parseAccountRef(input, options.platform);
  if (options.includeReplies && ref.platform !== "x") {
    throw new SocialsError("includeReplies is only available on X timelines");
  }
  const dates = dateWindow(options);
  if (options.kind !== undefined && ref.platform !== "reddit") {
    throw new InvalidReferenceError("Account post kind is only available on Reddit");
  }
  return walk(
    listingRoute({ platform: ref.platform, capability: "accountPosts" }, options),
    async (provider) => {
      const operation = provider[OPERATIONS.accountPosts];
      if (!operation) {
        throw new UnsupportedOperationError(provider.name, "accountPosts", ref.platform);
      }
      const page = await operation.call(provider, ref, options);
      return checkAccountPage(page, { ...dates, provider: provider.name });
    },
  );
}

function archiveIssuer(cursor: string | undefined) {
  if (cursor?.startsWith("pp:")) return "pullpush";
  if (cursor?.startsWith("as:")) return "arcticshift";
  return undefined;
}

type ListingOptions = Readonly<
  AccountPostsOptions & RouteOptions & Pick<SearchQuery, "author" | "field">
>;

function redditPin({ provider, cursor, field }: ListingOptions) {
  const issuer = archiveIssuer(cursor);
  if (issuer && provider === "redditrss") {
    throw new InvalidReferenceError(`Use ${issuer} with this Reddit cursor`);
  }
  const pin = provider ?? issuer;
  if (field === undefined) return pin;
  if (pin !== undefined && pin !== "arcticshift") {
    throw new InvalidReferenceError("Search by field needs arcticshift on Reddit");
  }
  return "arcticshift";
}

function listingRoute(
  target: { readonly platform: Platform; readonly capability: "accountPosts" | "search" },
  options: ListingOptions,
) {
  const { provider, config, kind, since, until, author } = options;
  if (target.platform !== "reddit") return { route: { ...target, provider }, config };

  const pin = redditPin(options);
  const filtered = (kind ?? since ?? until ?? author) !== undefined;
  if (filtered && pin !== undefined && !redditArchives.includes(pin)) {
    throw new InvalidReferenceError("These filters need arcticshift or pullpush on Reddit");
  }
  return {
    route: { ...target, provider: pin },
    config,
    only: filtered ? redditArchives : undefined,
  };
}

/** Search needs its platform spelled out: text alone doesn't say where to look. */
export interface SearchOptions
  extends PageOptions, Omit<RouteOptions, "platform">, Omit<SearchQuery, "text"> {}

/**
 * Searches posts by text on one platform.
 *
 * @param text - What to look for.
 * @param options - The platform, routing, window, deadline and signal.
 * @returns {Promise<PostPage>} A slice of the matches.
 */
export async function searchPosts(
  text: string,
  options: Readonly<SearchOptions>,
): Promise<PostPage> {
  const { platform, host, community, author, since, until, oldestFirst, kind, field } = options;
  if (host !== undefined && platform !== "discourse" && platform !== "stackexchange") {
    throw new InvalidReferenceError("Only Discourse and Stack Exchange searches take a host");
  }
  return walk(listingRoute({ platform, capability: "search" }, options), (provider) => {
    const operation = provider[OPERATIONS.search];
    if (!operation) throw new UnsupportedOperationError(provider.name, "search", platform);
    return operation.call(
      provider,
      { platform, text, host, community, author, since, until, oldestFirst, kind, field },
      options,
    );
  });
}
