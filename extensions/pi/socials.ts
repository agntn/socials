import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { registerPiTools } from "@agntn/tools/pi";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type * as SocialsTools from "../../dist/tools.d.mts";

const sourceModuleUrl = new URL("../../src/tools.ts", import.meta.url);
const distributionModuleUrl = new URL("../../dist/tools.mjs", import.meta.url);

/**
 * Loads the tool definitions, from the source in a checkout and the build in the package.
 *
 * @returns {Promise<typeof SocialsTools>} The definitions and the executor loader.
 */
function loadTools(): Promise<typeof SocialsTools> {
  return import(
    existsSync(fileURLToPath(sourceModuleUrl)) ? sourceModuleUrl.href : distributionModuleUrl.href
  ) as Promise<typeof SocialsTools>;
}

/**
 * Registers the socials tools; the executors load on the first call.
 *
 * @param pi - Pi extension API.
 */
export default async function socialsExtension(pi: ExtensionAPI): Promise<void> {
  const { socialsTools } = await loadTools();
  registerPiTools(pi, socialsTools);
}
