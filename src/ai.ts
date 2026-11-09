/** Vercel AI SDK tool surface over the shared socials tool definitions. */

import { toAiTools } from "@agntn/tools/ai";
import type { Tool } from "ai";
import { socialsTools } from "./tools.ts";

/** Every socials tool, keyed by the name MCP, Pi and OMP use for it. */
export const socialsAiTools: Record<(typeof socialsTools)[number]["name"], Tool> = toAiTools(
  socialsTools,
) as Record<(typeof socialsTools)[number]["name"], Tool>;
