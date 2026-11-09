import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { registerOmpTools } from "@agntn/tools/omp";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

import type * as SocialsTools from "../../dist/tools.d.mts";

/** Longest argument on the status line, cut before `sanitizeLine`, which is slow on long escapes. */
const PREVIEW_LENGTH = 100;

const sourceModulePath = fileURLToPath(new URL("../../src/tools.ts", import.meta.url));

/**
 * Both specifiers stay literal: compiled OMP resolves bare imports only where it sees them.
 *
 * @returns {Promise<typeof SocialsTools>} The definitions and the executor loader.
 */
function loadTools(): Promise<typeof SocialsTools> {
  return (
    existsSync(sourceModulePath) ? import("../../src/tools.ts") : import("../../dist/tools.mjs")
  ) as Promise<typeof SocialsTools>;
}

/**
 * Builds the status line of a call from the one argument that says what it is about.
 *
 * @param field - Name of that argument.
 * @returns {(args: Record<string, unknown>) => string} The line for a call's arguments.
 */
function preview(field: string): (args: Readonly<Record<string, unknown>>) => string {
  return (args) => {
    const platform =
      typeof args["platform"] === "string" && args["platform"] ? `${args["platform"]} ` : "";
    const value = args[field];
    const shown = typeof value === "string" || typeof value === "number" ? String(value) : "";
    return `${platform}${shown}`.slice(0, PREVIEW_LENGTH);
  };
}

/**
 * Registers the socials tools; the executors load on the first call.
 *
 * @param pi - OMP extension API supplied by the host.
 */
export default async function socialsExtension(pi: ExtensionAPI): Promise<void> {
  pi.setLabel("Socials");
  const { socialsTools } = await loadTools();
  registerOmpTools(pi, socialsTools, {
    // Compiled OMP injects no `/tui`, so the extension imports nothing from the host at runtime.
    Text: pi.pi.Text,
    renderers: {
      socials_post_get: { describeCall: preview("post") },
      socials_thread_get: { describeCall: preview("thread") },
      socials_account_get: { describeCall: preview("account") },
      socials_account_posts: { describeCall: preview("account") },
      socials_post_search: { describeCall: preview("query") },
      socials_providers: { describeCall: preview("platform") },
    },
  });
}
