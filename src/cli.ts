#!/usr/bin/env node

import { existsSync } from "node:fs";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "@agntn/tools/cli";
import { SocialsError } from "./core/errors.ts";
import type { createMcpServer } from "./mcp.ts";
import { socialsTools } from "./tools.ts";
import { version } from "./version.ts";

/** The same file from `src/cli.ts` and `dist/cli.mjs`; the npm package ships only `dist`. */
const sourceMcp = new URL("../src/mcp.ts", import.meta.url);
const sourceMcpPath = fileURLToPath(sourceMcp);

/**
 * Narrows the module a runtime URL import returned, which TypeScript types as `any`.
 * @param value - The imported module namespace.
 * @returns {value is { createMcpServer: typeof createMcpServer }} Whether it exports the server.
 */
function isMcpModule(value: unknown): value is { createMcpServer: typeof createMcpServer } {
  return typeof value === "object" && value !== null && "createMcpServer" in value;
}

/**
 * A checkout serves the live source with its restart guard, so a change needs no `pnpm build`.
 * Node never strips types under `node_modules`; `SOCIALS_DIST=1` keeps the bundle for tests.
 * @param argv - Every argument after the bin.
 * @returns {boolean} Whether the line is a bare `mcp` and the source is there to serve.
 */
function servesSource(argv: readonly string[]): boolean {
  return (
    argv.length === 1 &&
    argv[0] === "mcp" &&
    process.env["SOCIALS_DIST"] !== "1" &&
    !sourceMcpPath.includes(`${sep}node_modules${sep}`) &&
    existsSync(sourceMcpPath)
  );
}

/**
 * Serves `src/mcp.ts` over stdio, to 2025 and 2026 clients alike. The URL is built at runtime, so
 * the bundler leaves `src` out.
 * @returns {Promise<void>} Once the server listens.
 */
async function serveSource(): Promise<void> {
  const module: unknown = await import(sourceMcp.href);
  if (!isMcpModule(module)) throw new TypeError(`${sourceMcpPath} has no createMcpServer`);
  const { serveStdio } = await import("@agntn/tools/stdio");
  serveStdio(() => module.createMcpServer());
}

const argv = process.argv.slice(2);
if (servesSource(argv)) {
  await serveSource();
} else {
  await runCli(
    {
      name: "socials",
      version,
      description:
        "Posts, threads and accounts from X, Reddit, Bitcointalk, Discourse, Stack Exchange, Stacker News, Hacker News and Nostr, plus public Telegram posts",
      tools: socialsTools,
      /** Keep the Events SDK out of ordinary CLI reads. */
      mcp: argv.includes("mcp")
        ? { name: "socials", version, extensions: (await import("./events.ts")).createWatches() }
        : true,
      expected: (error) => error instanceof SocialsError,
    },
    argv,
  );
}
