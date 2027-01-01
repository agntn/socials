import { beforeEach, expect, it, vi } from "vite-plus/test";
import { RateLimitError } from "../src/core/errors.ts";
import { readWindow } from "../src/event-read.ts";
import { createCheck } from "../src/events.ts";

vi.mock(import("../src/event-read.ts"), () => ({ readWindow: vi.fn() }));

const watch = { kind: "search", provider: "hnalgolia", target: "sqlite" } as const;
const context = { principal: null, maxEvents: 1, signal: new AbortController().signal };
const read = vi.mocked(readWindow);

function post(id: string, createdAt = "2026-11-09T12:00:00Z") {
  return {
    platform: "hackernews" as const,
    provider: watch.provider,
    id,
    createdAt,
    author: { handle: "sam" },
    url: `https://news.ycombinator.com/item?id=${id}`,
    text: "sqlite",
  };
}

function reader() {
  const check = createCheck();
  return async (cursor: string | null) => {
    const result = await check(watch, { ...context, cursor });
    if (!("events" in result)) throw new Error("Expected a page");
    return result;
  };
}

beforeEach(() => {
  read.mockReset();
});

it("drains one observation across retries, even for equal timestamps and a late post", async () => {
  const next = reader();
  read.mockResolvedValueOnce({ posts: [post("3"), post("1")], incomplete: false });
  const start = await next(null);
  expect(start.events).toEqual([]);
  read.mockResolvedValueOnce({
    posts: [post("1"), post("5"), post("4"), post("3"), post("2", "2026-10-01T12:00:00Z")],
    incomplete: false,
  });
  const a = await next(start.cursor);
  const b = await next(a.cursor);
  const retry = await next(a.cursor);
  expect(retry.events).toEqual(b.events);
  const c = await next(b.cursor);
  expect([a, b, c].map((page) => page.events[0]?.data.id)).toEqual(["5", "4", "2"]);
  expect([a.hasMore, b.hasMore, c.hasMore]).toEqual([true, true, false]);
  expect(read).toHaveBeenCalledTimes(2);
  read.mockResolvedValueOnce({ posts: [post("4"), post("5")], incomplete: false });
  const unpinned = await next(c.cursor);
  read.mockResolvedValueOnce({ posts: [post("1"), post("4")], incomplete: false });
  expect((await next(unpinned.cursor)).events).toEqual([]);
});

it("signals a new baseline before discarding deduplication history", async () => {
  const next = reader();
  const posts = Array.from({ length: 2048 }, (_, index) => post(String(index)));
  read.mockResolvedValueOnce({ posts, incomplete: false });
  const start = await next(null);
  read.mockResolvedValueOnce({ posts: [post("2048"), post("1"), post("2")], incomplete: false });
  const reset = await next(start.cursor);
  expect(reset.truncated).toBe(true);
  expect(reset.events[0]?.data.id).toBe("2048");
  read.mockResolvedValueOnce({ posts: [post("0"), post("1"), post("2048")], incomplete: false });
  const resumed = await next(reset.cursor);
  expect(resumed.events.map(({ data }) => data.id)).toEqual(["0"]);
  expect(resumed.truncated).toBe(false);
});

it("reports a gap when only the pinned post survives in a limited window", async () => {
  const next = reader();
  read.mockResolvedValueOnce({
    posts: [post("1"), post("3"), post("2")],
    incomplete: false,
    limited: true,
  });
  const start = await next(null);
  read.mockResolvedValueOnce({
    posts: [post("1"), post("9"), post("8")],
    incomplete: false,
    limited: true,
  });
  const result = await next(start.cursor);
  expect(result.truncated).toBe(true);
  expect(result.events[0]?.data.id).toBe("9");
});

it("doesn't report a gap just because older pages exist beyond the overlap", async () => {
  const next = reader();
  read.mockResolvedValueOnce({ posts: [post("1"), post("0")], incomplete: false, limited: true });
  const start = await next(null);
  read.mockResolvedValueOnce({
    posts: [post("2"), post("1"), post("0")],
    incomplete: false,
    limited: true,
  });
  const result = await next(start.cursor);
  expect(result.truncated).toBe(false);
  expect(result.events[0]?.data.id).toBe("2");
});

it("reports a lost window and a partial read even when the source still returns posts", async () => {
  const next = reader();
  read.mockResolvedValueOnce({ posts: [post("1")], incomplete: false });
  const start = await next(null);
  read.mockResolvedValueOnce({ posts: [post("9")], incomplete: false });
  const gap = await next(start.cursor);
  expect(gap.truncated).toBe(true);
  expect(gap.events[0]?.data.id).toBe("9");
  read.mockResolvedValueOnce({ posts: [post("9")], incomplete: true });
  expect((await next(gap.cursor)).truncated).toBe(true);
});

it("doesn't use a cursor for another query, provider or subscriber", async () => {
  const check = createCheck();
  read.mockResolvedValueOnce({ posts: [], incomplete: false });
  const start = await check(watch, { ...context, cursor: null });
  if (!("cursor" in start)) throw new Error("Expected a starting position");
  const ctx = { ...context, cursor: start.cursor };
  await expect(check({ ...watch, target: "other" }, ctx)).resolves.toEqual({ forbidden: true });
  await expect(check({ ...watch, provider: "nostr" }, ctx)).resolves.toEqual({ forbidden: true });
  await expect(check(watch, { ...ctx, principal: "other" })).resolves.toEqual({ forbidden: true });
  expect(read).toHaveBeenCalledTimes(1);
});

it("keeps the cursor after throttling and converts the provider wait to milliseconds", async () => {
  const check = createCheck();
  read.mockResolvedValueOnce({ posts: [], incomplete: false });
  const start = await check(watch, { ...context, cursor: null });
  if (!("cursor" in start)) throw new Error("Expected a starting position");
  const ctx = { ...context, cursor: start.cursor };
  read.mockRejectedValueOnce(new RateLimitError(watch.provider, { retryAfter: 17 }));
  await expect(check(watch, ctx)).resolves.toEqual({ retryAfterMs: 17_000 });
  read.mockResolvedValueOnce({ posts: [post("2")], incomplete: false });
  await expect(check(watch, ctx)).resolves.toMatchObject({ events: [{ data: { id: "2" } }] });
});
