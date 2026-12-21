import { ToolInputError, wireSchema } from "@agntn/tools";
import type { ToolDefinition } from "@oh-my-pi/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

/** Compiled OMP injects no TUI barrel, so loading it has to fail the test. */
vi.mock("@oh-my-pi/pi-coding-agent/tui", () => {
  throw new Error("The OMP host does not inject the TUI barrel");
});

import socialsExtension from "../extensions/omp/socials.ts";
import { threadGetTool } from "../src/tools.ts";
import { serve } from "./helpers.ts";
import {
  ompTestTheme as theme,
  ompToolContext,
  registerOmpExtension,
} from "./fixtures/omp-host.ts";

// oxlint-disable-next-line no-control-regex -- These are the bytes the test looks for.
const CONTROL_BYTES = /[\u0000-\u001F\u007F-\u009F]/u;

/** Wide enough that no call row wraps. */
const WIDTH = 200;

async function registerTool(name: string): Promise<ToolDefinition> {
  return (await registerOmpExtension(socialsExtension)).tool(name);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("omp socials extension", () => {
  it("registers all tools for read approval", async () => {
    const host = await registerOmpExtension(socialsExtension);

    expect([...host.tools.keys()]).toEqual([
      "socials_post_get",
      "socials_thread_get",
      "socials_account_get",
      "socials_account_posts",
      "socials_post_search",
      "socials_providers",
      "socials_telegram_messages",
    ]);
    expect(host.labels).toEqual(["Socials"]);
    expect([...host.tools.values()].map((tool) => tool.approval)).toEqual(
      Array.from({ length: host.tools.size }, () => "read"),
    );
    expect(host.tool("socials_thread_get").parameters).toEqual(wireSchema(threadGetTool));
  });

  /** OMP sends `0` and `""` for optional fields the model left out, past the schema. */
  it("runs a call whose unused fields arrive as empty placeholders", async () => {
    const seen = serve({ "/api/v1/items/8863": "hnalgolia/item.json" });
    const tool = await registerTool("socials_thread_get");

    const result = await tool
      .execute(
        "call-1",
        {
          thread: "https://news.ycombinator.com/item?id=8863",
          platform: "",
          provider: "",
          limit: 0,
          cursor: "",
          newestFirst: false,
        },
        undefined,
        undefined,
        ompToolContext,
      )
      .catch((error: unknown) => error);

    // The core validates before the executor, so a host that enforces the schema refuses `limit: 0`
    // and `platform: ""` itself; one that skips it gets the defaults.
    if (result instanceof ToolInputError) {
      expect(seen).toEqual([]);
    } else {
      expect(result).toMatchObject({ details: { result: { id: "8863", provider: "hnalgolia" } } });
    }
  });

  it("fails the call on arguments the schema rejects", async () => {
    const tool = await registerTool("socials_post_get");

    await expect(
      tool.execute("call-1", { pots: "20" }, undefined, undefined, ompToolContext),
    ).rejects.toThrow("Invalid arguments");
  });

  it("draws the call with the platform and what it is about", async () => {
    const tool = await registerTool("socials_account_get");

    const text = tool
      .renderCall?.(
        { account: "pg", platform: "hackernews" },
        { expanded: false, isPartial: false },
        theme,
      )
      .render(WIDTH)
      .join("\n");

    expect(text).toBe("success(status.done) accent(Get Account): muted(hackernews pg)");
  });

  it("sanitizes model arguments in renderCall and cuts a long one first", async () => {
    const tool = await registerTool("socials_post_search");
    const started = performance.now();

    const text = tool
      .renderCall?.(
        { query: "\u001B]0;evil\u0007bit\u001B[31mcoin\nnext" },
        { expanded: false, isPartial: false },
        theme,
      )
      .render(WIDTH)
      .join("\n");
    tool.renderCall?.(
      { query: "\u001B]".repeat(100_000) },
      { expanded: false, isPartial: true },
      theme,
    );

    expect(text).not.toMatch(CONTROL_BYTES);
    expect(text).toBe("success(status.done) accent(Search Posts): muted(bitcoin next)");
    expect(performance.now() - started).toBeLessThan(500);
  });
});
