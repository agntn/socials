import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createMcpServer } from "../src/mcp.ts";
import { serve } from "./helpers.ts";

const openConnections: Array<{ close(): Promise<void> }> = [];

async function connectTestClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "socials-test", version: "1.0.0" });
  openConnections.push(client, server);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(openConnections.splice(0).map((connection) => connection.close()));
});

describe("socials MCP server", () => {
  it("advertises the six tools as read-only, with a title a client can show", async () => {
    const client = await connectTestClient();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([
      "socials_post_get",
      "socials_thread_get",
      "socials_account_get",
      "socials_account_posts",
      "socials_post_search",
      "socials_providers",
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((tool) => tool.title)).toEqual([
      "Get Post",
      "Get Thread",
      "Get Account",
      "List Account Posts",
      "Search Posts",
      "List Providers",
    ]);
    expect(tools[4]?.inputSchema).toMatchObject({
      type: "object",
      required: ["query", "platform"],
    });
  });

  it("lists the providers of one platform without touching the network", async () => {
    const seen = serve({});
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "socials_providers",
      arguments: { platform: "bitcointalk" },
    });

    expect(response.isError).not.toBe(true);
    expect((response.content as Array<{ text: string }>)[0]?.text).toBe(
      [
        "bitcointalk · bitcointalk · post, thread, account, accountPosts · no key · https://bitcointalk.org",
        "ninjastic · bitcointalk · post, thread, account, accountPosts, search · no key · https://api.ninjastic.space",
      ].join("\n"),
    );
    expect(seen).toEqual([]);
  });

  it("answers a read with text and the record as structured content", async () => {
    serve({ "/v0/item/8863.json": "hackernews/story.json" });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "socials_post_get",
      arguments: { post: "https://news.ycombinator.com/item?id=8863" },
    });

    expect((response.content as Array<{ text: string }>)[0]?.text).toContain(
      "Title: My YC app: Dropbox - Throw away your USB drive",
    );
  });

  it("turns a library failure into an error result that names the tool", async () => {
    serve({ "/v0/item/": { status: 200, body: "null" }, "hn.algolia.com": { status: 404 } });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "socials_post_get",
      arguments: { post: "999999999999", platform: "hackernews" },
    });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ text: string }>)[0]?.text).toBe(
      "socials_post_get failed: hackernews has no item 999999999999",
    );
  });

  it("rejects arguments that miss the schema", async () => {
    const client = await connectTestClient();

    const response = await client.callTool({ name: "socials_post_get", arguments: { pots: "20" } });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ text: string }>)[0]?.text).toMatch(/Invalid arguments/u);
  });
});
