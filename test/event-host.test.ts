import { existsSync } from "node:fs";
import { Type } from "@agntn/tools";
import { createEventExtensions, defineEvent } from "@agntn/tools/events";
import { createMcpServer } from "@agntn/tools/mcp";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { expect, it, onTestFinished } from "vite-plus/test";
import { serve } from "./helpers.ts";

const clock = defineEvent({
  name: "clock.tick",
  description: "Follow the clock.",
  history: "observed",
  input: Type.Object({}),
  payload: Type.Object({}),
  check: () => ({ cursor: "0", events: [] }),
});

const watch = {
  name: "socials.post.created",
  arguments: { provider: "discourse", target: "news", host: "forum.arbitrum.foundation" },
  delivery: "poll",
} as const;

function page(...ids: readonly number[]) {
  const posts = ids.map((id) => ({ id, topic_id: 42, post_number: id, username: "sam" }));
  return { status: 200, body: JSON.stringify({ posts }) };
}

it.skipIf(!existsSync(new URL("../dist/", import.meta.url)))(
  "resumes a scoped search alongside another host event",
  async () => {
    /** A static import fails before the source-only checkout can skip this test. */
    const { createSocialsEvents } = await import("@agntn/socials/events");
    const extensions = createEventExtensions([clock, ...createSocialsEvents()], {
      getPrincipal: () => "reader",
      maxSubscriptions: 2,
    });
    const handler = createMcpHandler(
      () => createMcpServer({ name: "host", version: "1" }, [], { extensions }).server,
    );
    const events = new EventsClientExtension();
    const client = new Client(
      { name: "reader", version: "1" },
      { extensions: [events], versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    onTestFinished(async () => {
      await Promise.all([client.close(), handler.close()]);
    });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("https://host.test/mcp"), {
        fetch: (input, init) => handler.fetch(new Request(input, init)),
      }),
    );
    const listing = await events.list();
    expect(listing.events.map(({ name }) => name).sort()).toEqual([
      "clock.tick",
      "socials.account.posted",
      "socials.post.created",
      "socials.thread.replied",
    ]);

    const url = "https://forum.arbitrum.foundation/search.json?q=news";
    const requests = serve({ [url]: [page(1), page(1, 2)] });
    const initial = await events.subscribe(watch);
    const cursor = initial.cursor;
    await initial.cancel();
    const resumed = await events.subscribe({ ...watch, cursor });
    onTestFinished(() => resumed.cancel());
    const result = await resumed[Symbol.asyncIterator]().next();
    expect(result.value).toMatchObject({ name: watch.name, data: { id: "2" } });
    expect(requests.map((request) => request.url)).toEqual([url, url]);
  },
);
