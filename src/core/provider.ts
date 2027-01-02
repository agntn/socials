/** What a provider is: one concrete source serving some operations on some platforms. */

import { requestJSON, requestText, type ClientRequest } from "./client.ts";
import { dateWindow, type AccountDates } from "./date-window.ts";
import { InvalidReferenceError } from "./errors.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Platform,
  Post,
  PostPage,
  PostRef,
  ProviderCapabilities,
  ProviderCapability,
  ProviderConfig,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "./types.ts";

/**
 * A provider that drops a filter answers a different question.
 * @param search - Filters requested by the caller.
 * @param provider - Source about to run the search.
 */
export function checkSearchFilters(search: Readonly<SearchQuery>, provider: string): void {
  if (search.community !== undefined && provider !== "redditrss") {
    throw new InvalidReferenceError(`${provider} can't search by community`, { provider });
  }
  if (search.field !== undefined) {
    throw new InvalidReferenceError("Search by field needs Arctic Shift on Reddit", { provider });
  }
  if (search.kind !== undefined) {
    throw new InvalidReferenceError("Search by kind needs Arctic Shift or PullPush on Reddit", {
      provider,
    });
  }
  if (provider === "ninjastic") return;
  for (const key of ["author", "since", "until", "oldestFirst"] as const) {
    if (search[key] !== undefined && search[key] !== false) {
      throw new InvalidReferenceError(`${provider} doesn't support ${key} in search`, { provider });
    }
  }
}

/**
 * Reads the dates of an account listing and refuses a kind outside Reddit archives.
 *
 * @param options - What the caller asked for.
 * @param provider - Source about to list the posts.
 * @returns {AccountDates} The checked dates, for {@link cutToDates}.
 * @throws {InvalidReferenceError} On a kind or a malformed date.
 */
export function accountDates(
  options: Readonly<AccountPostsOptions>,
  provider: string,
): AccountDates {
  if (options.kind !== undefined) {
    throw new InvalidReferenceError(
      `${provider} can't filter account posts by kind. Use arcticshift or pullpush on Reddit.`,
      { provider },
    );
  }
  return { provider, ...dateWindow(options) };
}

/** What the registry answers about a provider without loading its module. */
export interface ProviderMeta {
  /** Registry key: the name of the source, not of the platform it serves. */
  readonly key: string;
  readonly platforms: readonly Platform[];
  readonly capabilities: readonly ProviderCapability[];
  /** The source's public endpoint. */
  readonly defaultURL: string;
  /** Environment variable holding the key. Absent for a source that needs none. */
  readonly envKey?: string;
  /** The source answers without the key too, just less often. */
  readonly keyOptional?: boolean;
  /** Never send a request here unless the caller names this source. */
  readonly explicitOnly?: boolean;
}

/** A built-in provider: its metadata and the import that brings in the code. */
export interface ProviderEntry extends ProviderMeta {
  readonly load: () => Promise<ProviderConstructor>;
}

/** A provider class the registry can instantiate. */
export type ProviderConstructor = new (
  meta: ProviderMeta,
  config: Readonly<ProviderConfig>,
) => Provider;

/** Provider method behind each capability. */
export const OPERATIONS = {
  post: "getPost",
  thread: "getThread",
  account: "getAccount",
  accountPosts: "getAccountPosts",
  search: "searchPosts",
} as const satisfies Record<ProviderCapability, keyof Provider>;

/**
 * Joins the signals that may stop a call, the caller's and the provider's own.
 *
 * @param signals - The signals, some of them possibly missing.
 * @returns {AbortSignal | undefined} One signal for all, or nothing when there were none.
 */
export function joinSignals(
  ...signals: readonly (AbortSignal | undefined)[]
): AbortSignal | undefined {
  const present = signals.filter((signal) => signal !== undefined);
  return present.length > 1 ? AbortSignal.any(present) : present[0];
}

/**
 * Base of every provider. The registry hands it its own metadata, so the name and the capability
 * flags can't drift from what `providers()` lists.
 */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- Optional methods stay absent at runtime.
export abstract class Provider {
  readonly name: string;
  readonly platforms: readonly Platform[];
  readonly capabilities: Readonly<ProviderCapabilities>;
  protected readonly baseURL: string;
  protected readonly apiKey: string | undefined;
  protected readonly timeout: number | undefined;
  protected readonly signal: AbortSignal | undefined;

  constructor(meta: ProviderMeta, config: Readonly<ProviderConfig> = {}) {
    const has = (capability: ProviderCapability) => meta.capabilities.includes(capability);
    this.name = meta.key;
    this.platforms = meta.platforms;
    this.capabilities = {
      post: has("post"),
      thread: has("thread"),
      account: has("account"),
      accountPosts: has("accountPosts"),
      search: has("search"),
    };
    this.baseURL = (config.baseURL ?? meta.defaultURL).replace(/\/+$/u, "");
    this.apiKey = config.apiKey;
    this.timeout = config.timeout;
    this.signal = config.signal;
  }

  /**
   * Merges the instance's deadline and signal with one call's.
   *
   * @param options - Per-call settings.
   * @param extra - Headers or a JSON body for this request.
   * @returns {ClientRequest} What the client needs.
   */
  private settings(options: Readonly<RequestOptions>, extra: ClientRequest): ClientRequest {
    return {
      ...extra,
      provider: this.name,
      timeout: options.timeout ?? this.timeout,
      signal: joinSignals(options.signal, this.signal),
    };
  }

  /**
   * Requests JSON from the source on this provider's behalf.
   *
   * @param url - Absolute URL.
   * @param options - Per-call deadline and signal.
   * @param extra - Headers or a JSON body.
   * @returns {Promise<unknown>} The parsed body.
   */
  protected json(
    url: string,
    options: Readonly<RequestOptions> = {},
    extra: ClientRequest = {},
  ): Promise<unknown> {
    return requestJSON(url, this.settings(options, extra));
  }

  /**
   * Requests text from the source on this provider's behalf.
   *
   * @param url - Absolute URL.
   * @param options - Per-call deadline and signal.
   * @param charset - Charset label, UTF-8 when left out.
   * @returns {Promise<string>} The decoded body.
   */
  protected text(
    url: string,
    options: Readonly<RequestOptions> = {},
    charset?: string,
  ): Promise<string> {
    return requestText(url, { ...this.settings(options, {}), charset });
  }
}

/**
 * Operations a provider implements only when its capability flag says so.
 * Check `capabilities` before calling; an unsupported method is absent at runtime.
 */
export interface Provider {
  /** Fetch one post. */
  getPost?(ref: Readonly<PostRef>, options?: Readonly<RequestOptions>): Promise<Post>;

  /** Fetch a thread: its root and a slice of the posts under it. */
  getThread?(ref: Readonly<ThreadRef>, options?: Readonly<ThreadOptions>): Promise<Thread>;

  /** Fetch one account. */
  getAccount?(ref: Readonly<AccountRef>, options?: Readonly<RequestOptions>): Promise<Account>;

  /** List what an account posted, newest first. Honors `since` and `until`, or throws. */
  getAccountPosts?(
    ref: Readonly<AccountRef>,
    options?: Readonly<AccountPostsOptions>,
  ): Promise<PostPage>;

  /** Search posts by text. */
  searchPosts?(query: Readonly<SearchQuery>, options?: Readonly<PageOptions>): Promise<PostPage>;
}
