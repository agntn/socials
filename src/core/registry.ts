/** Provider registry, filled from the built-in list on first use. Provider code loads on `create`. */

import { builtins } from "../providers/index.ts";
import { UnknownProviderError } from "./errors.ts";
import type { Provider, ProviderConstructor, ProviderEntry, ProviderMeta } from "./provider.ts";
import type { ProviderConfig } from "./types.ts";

interface RegistryEntry {
  readonly meta: ProviderMeta;
  readonly load: () => Promise<ProviderConstructor>;
  loaded?: Promise<ProviderConstructor>;
}

let registry: Map<string, RegistryEntry> | undefined;

/**
 * The registry map, seeded with built-in metadata on the first call. Only metadata lands here, so
 * listing or routing never pulls in a provider's parser.
 *
 * @returns {Map<string, RegistryEntry>} Entries in registration order.
 */
function entries(): Map<string, RegistryEntry> {
  registry ??= new Map(
    builtins.map(({ load, ...meta }: ProviderEntry): [string, RegistryEntry] => [
      meta.key,
      { meta, load },
    ]),
  );
  return registry;
}

/**
 * Registers a provider class from outside the package, or replaces a built-in under the same key.
 *
 * @param meta - Key, platforms, capabilities and endpoint.
 * @param providerClass - The class to instantiate.
 */
export function register(meta: ProviderMeta, providerClass: ProviderConstructor): void {
  const loaded = Promise.resolve(providerClass);
  entries().set(meta.key, { meta, load: () => loaded, loaded });
}

/**
 * Reads a provider's key from its environment variable, where there is an environment.
 *
 * @param envKey - Variable name from the provider's metadata.
 * @returns {string | undefined} The key, or nothing.
 */
export function environmentKey(envKey: string | undefined): string | undefined {
  if (envKey === undefined || typeof process === "undefined") return undefined;
  return process.env[envKey] || undefined;
}

/**
 * Tells whether a call can reach a provider with the environment as it is.
 *
 * @param meta - The provider's metadata.
 * @returns {boolean} True without a key, with an optional one, or with the key set.
 */
export function isReady(meta: ProviderMeta): boolean {
  return (
    meta.envKey === undefined ||
    meta.keyOptional === true ||
    environmentKey(meta.envKey) !== undefined
  );
}

/**
 * Creates a provider. The first call for a built-in imports its module.
 *
 * @example
 *   ```ts
 *   const forum = await create("bitcointalk");
 *   const topic = await forum.getThread?.({ platform: "bitcointalk", id: "5218972" });
 *   ```
 *
 * @param name - Registry key.
 * @param config - Key, endpoint override, default deadline.
 * @returns {Promise<Provider>} The instance.
 * @throws {UnknownProviderError} When nothing is registered under `name`.
 */
export async function create(
  name: string,
  config: Readonly<ProviderConfig> = {},
): Promise<Provider> {
  const entry = entries().get(name);
  if (!entry) throw new UnknownProviderError(name, providers());
  entry.loaded ??= entry.load().catch((error: unknown) => {
    entry.loaded = undefined;
    throw error;
  });
  const providerClass = await entry.loaded;
  return new providerClass(entry.meta, {
    ...config,
    apiKey: config.apiKey ?? environmentKey(entry.meta.envKey),
  });
}

/**
 * Lists registered provider keys, including sources that only answer by name.
 *
 * @returns {string[]} The keys.
 */
export function providers(): string[] {
  return [...entries().keys()];
}

/**
 * Describes every registered provider without loading any of them.
 *
 * @returns {ProviderMeta[]} Metadata in registration order.
 */
export function listProviders(): ProviderMeta[] {
  return [...entries().values()].map(({ meta }) => meta);
}

/**
 * Looks one provider's metadata up.
 *
 * @param name - Registry key.
 * @returns {ProviderMeta | undefined} The metadata, or nothing for an unknown key.
 */
export function describeProvider(name: string): ProviderMeta | undefined {
  return entries().get(name)?.meta;
}
