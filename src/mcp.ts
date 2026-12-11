import { createMcpServer as createToolServer } from "@agntn/tools/mcp";
import type { Server } from "@modelcontextprotocol/server";
import { sourceChangeCheck } from "./source-change.ts";
import { socialsTools } from "./tools.ts";
import { version } from "./version.ts";

const restart = "src/ changed under this server, restart it to load the new code";

/** Taken as `src/` loads, so a server built later can't adopt a pull its cached modules missed. */
const changed = import.meta.url.endsWith(".ts")
  ? sourceChangeCheck(import.meta.dirname)
  : undefined;

/**
 * Creates an unconnected MCP server exposing the socials tools. Run from `src/`, it answers every
 * call with a restart line once that tree changed, even a call that succeeded while a pull landed.
 *
 * @returns {Server} Unconnected MCP server.
 */
export function createMcpServer(): Server {
  const info = { name: "socials", version };
  if (!changed) return createToolServer(info, socialsTools);
  return createToolServer(info, socialsTools, {
    refuse: () => (changed() ? restart : undefined),
  });
}
