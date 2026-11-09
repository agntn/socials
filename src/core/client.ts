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
import { version } from "../version.ts";

const DEFAULT_TIMEOUT_MS = 15_000;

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

/**
 * Turns a failed status into the error a caller can branch on.
 *
 * @param response - The response with a 4xx or 5xx status.
 * @param url - The request URL.
 * @param provider - The provider that sent it.
 * @returns {SocialsError} The typed error.
 */
function statusError(response: Response, url: string, provider?: string): SocialsError {
  const { status } = response;
  if (status === 429) return new RateLimitError(provider, retryAfter(response.headers));
  if (status === 404 || status === 410) {
    return new NotFoundError(`${provider ?? "source"} has nothing at ${sanitizeUrl(url)}`, {
      provider,
    });
  }
  if (status === 401 || status === 403) {
    return new AuthError(`${provider ?? "source"} refused the request (HTTP ${status})`, {
      provider,
    });
  }
  return new HTTPError(status, url, provider);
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
  if (response.status >= 400) throw statusError(response, url, provider);
  return { status: response.status, headers: response.headers, bytes };
}

/**
 * Requests a JSON document.
 *
 * @param url - Absolute URL.
 * @param options - Provider name, deadline, headers and an optional JSON body.
 * @returns {Promise<unknown>} The parsed body, for the provider to narrow.
 * @throws {ResponseError} When the body isn't JSON, which is how a proxy's HTML error page shows up.
 */
export async function requestJSON(url: string, options: ClientRequest = {}): Promise<unknown> {
  const { bytes } = await request(url, {
    ...options,
    headers: { accept: "application/json", ...options.headers },
  });
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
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
