import { createMcpServer as createToolServer } from "@agntn/tools/mcp";
import type { Server } from "@modelcontextprotocol/server";
import { createWatches } from "./events.ts";
import { sourceChangeCheck } from "./source-change.ts";
import { socialsTools } from "./tools.ts";
import { version } from "./version.ts";

const restart = "src/ changed under this server, restart it to load the new code";

/** Counted from process start, so a pull racing the first imports still counts. */
const changed = import.meta.url.endsWith(".ts")
  ? sourceChangeCheck(import.meta.dirname, performance.timeOrigin)
  : undefined;

/** Stdio and HTTP can build a fresh server for each request in one subscription. */
const extensions = createWatches(changed);

/**
 * Creates an unconnected MCP server exposing the socials tools. Run from `src/`, it answers every
 * call with a restart line once that tree changed, even a call that succeeded while a pull landed.
 *
 * @returns {Server} Unconnected MCP server.
 */
export function createMcpServer(): Server {
  const info = { name: "socials", version };
  return createToolServer(info, socialsTools, {
    extensions,
    refuse: changed && (() => (changed() ? restart : undefined)),
  }).server;
}
