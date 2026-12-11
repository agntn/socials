/** Errors every provider speaks, so a caller can tell a missing post from a blocked request. */

import type { Platform, ProviderCapability } from "./types.ts";

/**
 * Hides credentials a URL carries in its query, so an error message can quote the URL.
 *
 * @param url - The request URL.
 * @returns {string} The URL with key-like parameters redacted.
 */
export function sanitizeUrl(url: string): string {
  return url.replaceAll(
    /([?&;](?:api_?key|key|secret|token|access_token)=)[^&;#]*/giu,
    "$1REDACTED",
  );
}

/** Base of every error the library throws on purpose. */
export class SocialsError extends Error {
  /** The provider that failed, when one was involved. */
  readonly provider: string | undefined;

  constructor(message: string, options?: Readonly<{ provider?: string; cause?: unknown }>) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.provider = options?.provider;
  }
}

/** What a failed answer said besides its status. */
export interface FailureDetails {
  readonly provider?: string;
  /** What went wrong, in the source's own words. */
  readonly reason?: string;
  /** Seconds the source asked the caller to wait. */
  readonly retryAfter?: number;
  readonly cause?: unknown;
}

/** The source answered with a status the provider didn't expect. */
export class HTTPError extends SocialsError {
  readonly statusCode: number;
  readonly url: string;
  readonly reason: string | undefined;
  readonly retryAfter: number | undefined;

  constructor(statusCode: number, url: string, details: FailureDetails = {}) {
    const { provider, reason } = details;
    const clean = sanitizeUrl(url);
    const why = reason === undefined ? "" : `: ${reason}`;
    super(`${provider ?? "request"} answered HTTP ${statusCode} for ${clean}${why}`, { provider });
    this.statusCode = statusCode;
    this.url = clean;
    this.reason = reason;
    this.retryAfter = details.retryAfter;
  }
}

/** The source has switched search off. Changing the query won't help. */
export class SearchUnavailableError extends HTTPError {}

/** The source wants a key, or refused the one it got. */
export class AuthError extends SocialsError {}

/** The source is throttling. `retryAfter` is in seconds, when the source says. */
export class RateLimitError extends SocialsError {
  readonly retryAfter: number | undefined;

  constructor(provider?: string, details: Omit<FailureDetails, "provider"> = {}) {
    const { retryAfter, reason, cause } = details;
    const wait = retryAfter === undefined ? "" : `, retry in ${retryAfter}s`;
    const why = reason === undefined ? "" : `: ${reason}`;
    super(`${provider ?? "provider"} is rate limiting${wait}${why}`, { provider, cause });
    this.retryAfter = retryAfter;
  }
}

/** The post, thread or account doesn't exist, or this source doesn't hold it. */
export class NotFoundError extends SocialsError {
  /** The 404 or 410 behind it, when a status said so. */
  readonly statusCode: number | undefined;

  constructor(
    message: string,
    options?: Readonly<{ provider?: string; cause?: unknown; statusCode?: number }>,
  ) {
    super(message, options);
    this.statusCode = options?.statusCode;
  }
}

/** The request never produced a usable answer: network failure, timeout, or a body that isn't the format expected. */
export class ResponseError extends SocialsError {}

/** The input doesn't name a post, thread or account this provider can look up. */
export class InvalidReferenceError extends SocialsError {}

/** No provider goes by that name. */
export class UnknownProviderError extends SocialsError {
  constructor(name: string, known: readonly string[]) {
    super(`Unknown provider ${JSON.stringify(name)}. Known: ${known.join(", ")}`);
  }
}

/** The provider exists but doesn't serve this operation, or this platform. */
export class UnsupportedOperationError extends SocialsError {
  constructor(provider: string, capability: ProviderCapability, platform: Platform) {
    super(`${provider} doesn't serve ${capability} on ${platform}`, { provider });
  }
}

/** One provider's failure inside a fallback run. */
export interface ProviderAttempt {
  readonly provider: string;
  readonly error: unknown;
}

/** Every candidate provider failed, for different reasons. */
export class ProvidersFailedError extends SocialsError {
  readonly attempts: readonly ProviderAttempt[];

  constructor(attempts: readonly ProviderAttempt[]) {
    const lines = attempts.map(
      ({ provider, error }) =>
        `${provider}: ${error instanceof Error ? error.message : String(error)}`,
    );
    super(`Every provider failed. ${lines.join("; ")}`);
    this.attempts = attempts;
  }
}

/**
 * Whether the caller gave up, as opposed to the request failing. A timeout is a failure.
 *
 * @param error - Anything a request threw.
 * @returns {boolean} True for an abort the caller's signal raised.
 */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
