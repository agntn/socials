import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type * as Tools from "../src/tools.ts";
import { serve } from "./helpers.ts";
import { closeTestClients, connectTestClient } from "./mcp-client.ts";

/** Stands in for the ctime scan of `src/`, so a test can land a pull whenever it likes. */
const source = vi.hoisted(() => ({ pulled: false }));

vi.mock("../src/source-change.ts", () => ({ sourceChangeCheck: () => () => source.pulled }));

/** The six tools plus one that reports progress, which none of the real ones does yet. */
vi.mock("../src/tools.ts", async (importOriginal) => {
  /** Hoisted above the imports, so the factory loads what it needs itself. */
  const { defineTool, Type } = await import("@agntn/tools");
  const original = await importOriginal<typeof Tools>();
  const chatty = defineTool({
    name: "socials_chatty",
    title: "Chatty",
    description: "Reports progress, then answers.",
    effect: "read",
    input: Type.Object({}),
    execute: (_input, { progress }) => {
      progress?.("fetching");
      return Promise.resolve({ content: [{ type: "text", text: "done" }], details: undefined });
    },
  });
  return { ...original, socialsTools: [...original.socialsTools, chatty] };
});

const restart = {
  isError: true,
  content: [
    { type: "text", text: "src/ changed under this server, restart it to load the new code" },
  ],
};

afterEach(async () => {
  source.pulled = false;
  vi.unstubAllGlobals();
  await closeTestClients();
});

describe("socials MCP server run from src/", () => {
  it("drops a read that succeeded while a pull landed under it", async () => {
    serve({ "/v0/item/8863.json": "hackernews/story.json" });
    const recorded = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => {
      source.pulled = true;
      return recorded(input, init);
    });
    const client = await connectTestClient();

    expect(
      await client.callTool({
        name: "socials_post_get",
        arguments: { post: "https://news.ycombinator.com/item?id=8863" },
      }),
    ).toMatchObject(restart);
  });

  it("lets progress reach the client while it watches src/", async () => {
    const client = await connectTestClient();
    const messages: unknown[] = [];

    const answer = await client.callTool(
      { name: "socials_chatty", arguments: {} },
      { onprogress: ({ message }) => messages.push(message) },
    );

    expect(answer.isError).not.toBe(true);
    expect(messages).toEqual(["fetching"]);
  });
});
