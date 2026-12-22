/** The one place a request leaves the library: deadline, status mapping and a body cap. */

import {
  AuthError,
  HTTPError,
  isAbort,
  NotFoundError,
  RateLimitError,
  ResponseError,
  sanitizeUrl,
  SocialsError,
} from "./errors.ts";
import { at } from "./text.ts";
import { version } from "../version.ts";

export const DEFAULT_TIMEOUT_MS = 15_000;

/** A forum page with a hundred long posts stays under 2 MB; past this something is wrong. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** What one request needs beyond its URL. */
export interface ClientRequest {
  readonly provider?: string;
  readonly timeout?: number;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as JSON with a POST. */
  readonly json?: unknown;
}

/** A successful response, body read. */
export interface ClientResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
}

/**
 * Seconds until the source takes requests again, from `retry-after` or Reddit's reset header.
 *
 * @param headers - Response headers.
 * @returns {number | undefined} Whole seconds, or nothing when the source doesn't say.
 */
function retryAfter(headers: Headers): number | undefined {
  const value = headers.get("retry-after") ?? headers.get("x-ratelimit-reset");
  if (value === null || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return undefined;
  return Math.ceil(Number(value));
}

/** Past this a body is a page, not an error message. */
const MAX_REASON_BODY_BYTES = 64 * 1024;
const MAX_REASON_LENGTH = 200;

/** Terminal escape sequences, then whatever else would break out of one line. */
/* oxlint-disable-next-line no-control-regex */
const ESCAPES = /\u001B\[[0-?]*[ -/]*[@-~]/gu;
const UNPRINTABLE = /[\p{Cc}\p{Cf}\s]+/gu;

/** Where JSON error bodies keep their sentence, most specific first. */
const REASON_PATHS = [
  ["error", "message"],
  ["error"],
  ["message"],
  ["detail"],
  ["error_message"],
] as const;

/**
 * Picks the sentence a JSON error body explains itself with, as one safe line.
 *
 * @param body - The body of a failed answer, as text.
 * @returns {string | undefined} The reason, or nothing when the body has none.
 */
function reason(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const said = REASON_PATHS.map((path) => at(parsed, ...path)).find(
    (field) => typeof field === "string" && field.trim() !== "",
  );
  if (typeof said !== "string") return undefined;
  const line = said.slice(0, MAX_REASON_LENGTH * 8).replaceAll(ESCAPES, "");
  const clean = sanitizeUrl(line.replaceAll(UNPRINTABLE, " ").trim());
  return Array.from(clean).slice(0, MAX_REASON_LENGTH).join("");
}

/** What a failed answer came with besides status and headers. */
interface Failure {
  readonly provider?: string;
  /** The body as text, empty when it was too long to quote. */
  readonly body: string;
}

/** Stack Exchange names throttling in the body and puts the wait in a sentence. */
const THROTTLED = /"error_name":\s*"throttle_violation"/u;
const THROTTLED_WAIT = /available in (\d+) seconds/u;

function waitFor(response: Response, body: string): number | undefined {
  return retryAfter(response.headers) ?? (Number(THROTTLED_WAIT.exec(body)?.[1]) || undefined);
}

function rateLimited(response: Response, { provider, body }: Failure): boolean {
  if (response.status === 429) return true;
  if (provider === "stackexchange") return THROTTLED.test(body);
  return (
    response.status === 403 &&
    provider === "ica" &&
    /\bdetail=ban\b/u.test(response.headers.get("cache-status") ?? "")
  );
}

/**
 * Turns a failed status into the error a caller can branch on.
 *
 * @param response - The response with a 4xx or 5xx status.
 * @param url - The request URL.
 * @param failure - Who sent it, and the body that came back.
 * @returns {SocialsError} The typed error.
 */
function statusError(response: Response, url: string, failure: Failure): SocialsError {
  const { status } = response;
  const { provider } = failure;
  if (rateLimited(response, failure)) {
    return new RateLimitError(provider, { retryAfter: waitFor(response, failure.body) });
  }
  if (status === 404 || status === 410) {
    return new NotFoundError(`${provider ?? "source"} has nothing at ${sanitizeUrl(url)}`, {
      provider,
      statusCode: status,
    });
  }
  if (status === 401 || status === 403) {
    return new AuthError(`${provider ?? "source"} refused the request (HTTP ${status})`, {
      provider,
    });
  }
  return new HTTPError(status, url, {
    provider,
    reason: reason(failure.body),
    retryAfter: retryAfter(response.headers),
  });
}

/**
 * Builds the error for a body past the size limit.
 *
 * @param provider - The provider that asked.
 * @returns {ResponseError} The error.
 */
function tooLarge(provider: string | undefined): ResponseError {
  return new ResponseError(`${provider ?? "source"} sent a body over the size limit`, { provider });
}

/**
 * Reads a body chunk by chunk and gives up once it passes the size limit, so a source that
 * streams without end can't fill the memory.
 *
 * @param response - The response.
 * @param provider - The provider that asked.
 * @returns {Promise<Uint8Array>} The whole body.
 * @throws {ResponseError} When the body is larger than the limit.
 */
async function readBody(response: Response, provider: string | undefined): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge(provider);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw tooLarge(provider);
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Performs the exchange: one fetch, the whole body read, both under the same signal.
 *
 * Redirects aren't followed. Every source is asked at its own address, and an answer that points
 * somewhere else is a failure, not a place to go and read from.
 *
 * @param url - Absolute URL.
 * @param options - Headers and an optional JSON body.
 * @param signal - Aborts on the caller's signal or the deadline.
 * @returns {Promise<{ response: Response; bytes: Uint8Array }>} The response and its body.
 */
async function exchange(
  url: string,
  options: ClientRequest,
  signal: AbortSignal,
): Promise<{ response: Response; bytes: Uint8Array }> {
  const body = options.json === undefined ? undefined : JSON.stringify(options.json);
  const posted: Record<string, string> =
    body === undefined ? {} : { "content-type": "application/json" };
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "user-agent": `agntn-socials/${version}`, ...posted, ...options.headers },
    body,
    signal,
    redirect: "manual",
  });
  if (response.status >= 300 && response.status < 400) {
    throw new ResponseError(
      `${options.provider ?? "source"} redirected ${sanitizeUrl(url)} elsewhere (HTTP ${response.status})`,
      { provider: options.provider },
    );
  }
  return { response, bytes: await readBody(response, options.provider) };
}

/**
 * Sends one request and reads the whole body.
 *
 * @param url - Absolute URL.
 * @param options - Provider name, deadline, headers and an optional JSON body.
 * @returns {Promise<ClientResponse>} Status, headers and body bytes of a 2xx or 3xx answer.
 * @throws {SocialsError} Typed by what went wrong; a caller's abort passes through untouched.
 */
export async function request(url: string, options: ClientRequest = {}): Promise<ClientResponse> {
  const { provider } = options;
  const deadline = AbortSignal.timeout(options.timeout ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const { response, bytes } = await exchange(url, options, signal).catch((error: unknown) => {
    if (error instanceof SocialsError) throw error;
    if (isAbort(error) && options.signal?.aborted === true) throw error;
    const outcome = deadline.aborted ? "timed out" : "failed";
    throw new ResponseError(`${provider ?? "request"} ${outcome} for ${sanitizeUrl(url)}`, {
      provider,
      cause: error,
    });
  });
  if (response.status >= 400) {
    const body = bytes.length > MAX_REASON_BODY_BYTES ? "" : new TextDecoder().decode(bytes);
    throw statusError(response, url, { provider, body });
  }
  return { status: response.status, headers: response.headers, bytes };
}

/**
 * Waits before a second try, unless the caller gives up first.
 *
 * @param ms - How long.
 * @param signal - The caller's signal.
 * @returns {Promise<void>} Settles after the wait, rejects on an abort.
 */
export async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const stop = (): void => {
    reject(signal?.reason as Error);
  };
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Keeps an integer too big for a double as the digits the source sent, since X ids live past 2^53.
 *
 * @param _key - Unused.
 * @param value - What `JSON.parse` made of the token.
 * @param context - The token's source text.
 * @returns {unknown} The value, or the exact digits as a string.
 */
function exact(_key: string, value: unknown, context?: Readonly<{ source?: string }>): unknown {
  const source = context?.source ?? "";
  return typeof value === "number" && !Number.isSafeInteger(value) && /^-?\d+$/u.test(source)
    ? source
    : value;
}

/**
 * Requests a JSON document.
 *
 * @param url - Absolute URL.
 * @param options - Provider name, deadline, headers and an optional JSON body.
 * @returns {Promise<unknown>} The parsed body, for the provider to narrow; integers past 2^53 come
 *   back as strings holding their exact digits.
 * @throws {ResponseError} When the body isn't JSON, which is how a proxy's HTML error page shows up.
 */
export async function requestJSON(url: string, options: ClientRequest = {}): Promise<unknown> {
  const { bytes } = await request(url, {
    ...options,
    headers: { accept: "application/json", ...options.headers },
  });
  try {
    return JSON.parse(new TextDecoder().decode(bytes), exact) as unknown;
  } catch (error) {
    throw new ResponseError(
      `${options.provider ?? "source"} answered ${sanitizeUrl(url)} with something that isn't JSON`,
      { provider: options.provider, cause: error },
    );
  }
}

/**
 * Requests a text document in the charset the source really uses.
 *
 * @param url - Absolute URL.
 * @param options - Request settings plus the charset label, UTF-8 when left out.
 * @returns {Promise<string>} The decoded body.
 */
export async function requestText(
  url: string,
  options: ClientRequest & { readonly charset?: string } = {},
): Promise<string> {
  const { bytes } = await request(url, options);
  return new TextDecoder(options.charset ?? "utf-8").decode(bytes);
}

/**
 * Builds a query string, leaving out parameters that have no value.
 *
 * @param params - Names and values.
 * @returns {string} `?a=1&b=2`, or an empty string.
 */
export function query(params: Readonly<Record<string, string | number | undefined>>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
