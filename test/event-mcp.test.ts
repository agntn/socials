import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { readWindow } from "../src/event-read.ts";
import { createMcpServer } from "../src/mcp.ts";

vi.mock(import("../src/event-read.ts"), () => ({ readWindow: vi.fn() }));

const thread = {
  name: "socials.thread.replied",
  arguments: { provider: "hnalgolia", target: "42" },
};
const reply = {
  platform: "hackernews",
  provider: "hnalgolia",
  id: "44",
  url: "https://news.ycombinator.com/item?id=44",
  author: { handle: "alice", url: "https://news.ycombinator.com/user?id=alice" },
  createdAt: "2026-09-10T12:00:00.000Z",
  replyToId: "42",
} as const;
const previous = {
  ...reply,
  id: "43",
  url: "https://news.ycombinator.com/item?id=43",
  createdAt: "2026-09-10T11:00:00.000Z",
  text: "Already visible",
};

async function connectEvents() {
  /** InMemoryTransport doesn't serve the discovery request that negotiates Events. */
  const handler = createMcpHandler(createMcpServer);
  const events = new EventsClientExtension();
  const client = new Client(
    { name: "socials-test", version: "1.0.0" },
    { extensions: [events], versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  onTestFinished(async () => {
    await Promise.all([client.close(), handler.close()]);
    vi.mocked(readWindow).mockReset();
  });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://socials.test/mcp"), {
      fetch: (input, init) => handler.fetch(new Request(input, init)),
    }),
  );
  return events;
}

describe("socials MCP events", () => {
  it("offers poll and push for all three observed event types", async () => {
    const events = await connectEvents();
    const listing = await events.list();

    expect(listing.events.map(({ name }) => name).sort()).toEqual([
      "socials.account.posted",
      "socials.post.created",
      "socials.thread.replied",
    ]);
    for (const descriptor of listing.events) {
      expect(descriptor.delivery).toEqual(expect.arrayContaining(["poll", "push"]));
      expect(descriptor._meta).toMatchObject({ "dev.agntn/history": "observed" });
    }
  });

  it("delivers the same new reply by poll and push without replaying the baseline", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.mocked(readWindow).mockResolvedValue({ posts: [previous], incomplete: false });
    const events = await connectEvents();
    const poll = await events.subscribe({ ...thread, delivery: "poll" });
    onTestFinished(() => poll.cancel());
    const push = await events.subscribe({ ...thread, delivery: "push" });
    onTestFinished(() => push.cancel());

    vi.mocked(readWindow).mockResolvedValue({
      posts: [{ ...reply, text: "Not part of the notification" }, previous],
      incomplete: false,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    const polled = await poll[Symbol.asyncIterator]().next();
    const pushed = await push[Symbol.asyncIterator]().next();
    if (polled.done || pushed.done) throw new Error("Subscription ended before the new reply");
    expect(polled.value.name).toBe(thread.name);
    expect(polled.value.timestamp).toBe(reply.createdAt);
    expect(polled.value.data).toEqual(reply);
    expect(pushed.value).toMatchObject({
      name: thread.name,
      timestamp: reply.createdAt,
      eventId: polled.value.eventId,
    });
    expect(pushed.value.data).toEqual(polled.value.data);
  });

  it.each(["poll", "push"] as const)("reports a gap for an expired %s cursor", async (delivery) => {
    vi.mocked(readWindow).mockResolvedValue({ posts: [previous], incomplete: false });
    const events = await connectEvents();
    const onGap = vi.fn();
    const resumed = await events.subscribe({ ...thread, delivery, cursor: "expired", onGap });
    onTestFinished(() => resumed.cancel());

    expect(resumed.cursor).toBeTypeOf("string");
    expect(resumed.cursor).not.toBe("expired");
    expect(onGap).toHaveBeenCalledExactlyOnceWith(resumed.cursor);
  });

  it.each(["hackernews", "redditrss"])("rejects %s without a pageable thread", async (provider) => {
    vi.mocked(readWindow).mockResolvedValue({ posts: [], incomplete: false });
    const events = await connectEvents();
    await expect(
      events.subscribe({
        name: thread.name,
        arguments: { provider, target: "42" },
        delivery: "poll",
      }),
    ).rejects.toMatchObject({ kind: "invalidParams" });
    expect(readWindow).not.toHaveBeenCalled();
  });
});
