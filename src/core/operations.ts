/** The five reads, each routed to the first provider that can answer for the platform. */

import { checkAccountPage, dateWindow } from "./date-window.ts";
import { OPERATIONS } from "./provider.ts";
import { parseAccountRef, parsePostRef, parseThreadRef } from "./refs.ts";
import { run } from "./resolve.ts";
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
  return run(
    { platform: ref.platform, capability: "thread", provider: options.provider },
    (provider) => {
      const operation = provider[OPERATIONS.thread];
      if (!operation) throw new UnsupportedOperationError(provider.name, "thread", ref.platform);
      return operation.call(provider, ref, options);
    },
    options.config,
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
  const providerName = archiveProvider(ref.platform, options);
  return run(
    { platform: ref.platform, capability: "accountPosts", provider: providerName },
    async (provider) => {
      const operation = provider[OPERATIONS.accountPosts];
      if (!operation) {
        throw new UnsupportedOperationError(provider.name, "accountPosts", ref.platform);
      }
      const page = await operation.call(provider, ref, options);
      return checkAccountPage(page, { ...dates, provider: provider.name });
    },
    options.config,
  );
}

function archiveProvider(
  platform: Platform,
  options: Readonly<AccountPostsOptions & RouteOptions>,
): string | undefined {
  const { kind, since, until, provider, cursor } = options;
  const dated = platform === "reddit" && (since !== undefined || until !== undefined);
  if (kind !== undefined || dated) {
    return requireArchive(platform, provider);
  }
  if (provider === undefined && platform === "reddit" && cursor?.startsWith("as:")) {
    return "arcticshift";
  }
  return provider;
}

function searchProvider(options: Readonly<SearchOptions>): string | undefined {
  if (options.platform !== "reddit") return options.provider;
  if (options.author === undefined && options.field === undefined) {
    return archiveProvider(options.platform, options);
  }
  return requireArchive(options.platform, options.provider);
}

function requireArchive(platform: Platform, provider: string | undefined): string {
  if (platform !== "reddit" || (provider !== undefined && provider !== "arcticshift")) {
    throw new InvalidReferenceError("These filters need arcticshift on Reddit");
  }
  return "arcticshift";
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
  const providerName = searchProvider(options);
  return run(
    { platform, capability: "search", provider: providerName },
    (provider) => {
      const operation = provider[OPERATIONS.search];
      if (!operation) throw new UnsupportedOperationError(provider.name, "search", platform);
      return operation.call(
        provider,
        { platform, text, host, community, author, since, until, oldestFirst, kind, field },
        options,
      );
    },
    options.config,
  );
}
