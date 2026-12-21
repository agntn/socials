import { fileURLToPath } from "node:url";

import { wireSchema } from "@agntn/tools";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { postGetTool } from "../src/tools.ts";
import { serve } from "./helpers.ts";
import { loadPiExtension } from "./fixtures/pi-host.ts";

const extensionPath = fileURLToPath(new URL("../extensions/pi/socials.ts", import.meta.url));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pi socials extension", () => {
  it("registers the tools with the shared schema", async () => {
    const host = await loadPiExtension(extensionPath);

    expect([...host.tools.keys()]).toEqual([
      "socials_post_get",
      "socials_thread_get",
      "socials_account_get",
      "socials_account_posts",
      "socials_post_search",
      "socials_providers",
      "socials_telegram_messages",
    ]);
    expect(host.tool("socials_post_get").parameters).toEqual(wireSchema(postGetTool));
  });

  it("executes through the shared executor and returns the record as details", async () => {
    serve({ "/v0/item/8863.json": "hackernews/story.json" });
    const host = await loadPiExtension(extensionPath);

    const result = await host
      .tool("socials_post_get")
      .execute(
        "call-1",
        { post: "https://news.ycombinator.com/item?id=8863" },
        undefined,
        undefined,
        host.context,
      );

    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(result.details).toMatchObject({ result: { id: "8863", provider: "hackernews" } });
  });

  it("fails the call on arguments the schema rejects and on a library error", async () => {
    serve({ "/v0/item/": { status: 200, body: "null" }, "hn.algolia.com": { status: 404 } });
    const host = await loadPiExtension(extensionPath);
    const tool = host.tool("socials_post_get");

    // Pi records every returned value as a successful call; only a throw fails it.
    await expect(
      tool.execute("call-1", { pots: "20" }, undefined, undefined, host.context),
    ).rejects.toThrow("Invalid arguments");
    await expect(
      tool.execute(
        "call-2",
        { post: "999999999999", platform: "hackernews" },
        undefined,
        undefined,
        host.context,
      ),
    ).rejects.toThrow("hackernews has no item 999999999999");
  });
});
