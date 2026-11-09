import { readFileSync } from "node:fs";
import { vi } from "vite-plus/test";

/**
 * Reads a recorded response, byte for byte.
 *
 * @param path - Path under `test/fixtures`.
 * @returns {Uint8Array} The bytes the source sent.
 */
export function fixture(path: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`fixtures/${path}`, import.meta.url)));
}

/** What a route answers with: a fixture path, or a status with optional headers and body. */
export type Answer =
  | string
  | {
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
      readonly fixture?: string;
    };

/** One request the stub saw. */
export interface Seen {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

/**
 * Replaces `fetch` with recorded answers. A route matches when the request URL contains its key;
 * the first match wins, and a request no route covers fails the test.
 *
 * @param routes - URL fragment to answer.
 * @returns {Seen[]} The requests made so far, in order.
 */
export function serve(routes: Readonly<Record<string, Answer>>): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    seen.push({
      url,
      method: init.method ?? "GET",
      body,
      headers: { ...(init.headers as Record<string, string>) },
    });
    const match = Object.entries(routes).find(([fragment]) => url.includes(fragment));
    if (!match) return Promise.reject(new Error(`No recorded answer for ${url}`));
    const answer = typeof match[1] === "string" ? { status: 200, fixture: match[1] } : match[1];
    const bytes = answer.fixture
      ? fixture(answer.fixture)
      : new TextEncoder().encode(answer.body ?? "");
    return Promise.resolve(
      new Response(bytes as BodyInit, { status: answer.status, headers: answer.headers ?? {} }),
    );
  });
  return seen;
}
