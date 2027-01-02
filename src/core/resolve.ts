/** Picks the providers for a call and walks them until one answers. */

import {
  InvalidReferenceError,
  isAbort,
  NotFoundError,
  ProvidersFailedError,
  SocialsError,
  UnknownProviderError,
  UnsupportedOperationError,
  type ProviderAttempt,
} from "./errors.ts";
import type { Provider } from "./provider.ts";
import { create, describeProvider, isReady, listProviders, providers } from "./registry.ts";
import type { Platform, ProviderCapability, ProviderConfig } from "./types.ts";

/** What a call needs from a provider. */
export interface Route {
  readonly platform: Platform;
  readonly capability: ProviderCapability;
  /** Pin the call to one provider instead of walking the fallback order. */
  readonly provider?: string;
}

/**
 * Lists the providers that can take a call, in fallback order. A provider that needs a key is left
 * out until its environment variable is set; naming it explicitly still selects it.
 *
 * @param route - Platform, operation and an optional pin.
 * @returns {string[]} Provider keys, best first.
 * @throws {UnknownProviderError} When the pinned provider isn't registered.
 * @throws {UnsupportedOperationError} When the pinned provider doesn't serve the call.
 */
export function candidates(route: Route): string[] {
  const serves = (meta: ReturnType<typeof listProviders>[number]) =>
    meta.platforms.includes(route.platform) && meta.capabilities.includes(route.capability);

  if (route.provider !== undefined) {
    const meta = describeProvider(route.provider);
    if (!meta) throw new UnknownProviderError(route.provider, providers());
    if (!serves(meta)) {
      throw new UnsupportedOperationError(route.provider, route.capability, route.platform);
    }
    return [route.provider];
  }
  return listProviders()
    .filter((meta) => !meta.explicitOnly && serves(meta))
    .filter(isReady)
    .map((meta) => meta.key);
}

/**
 * Sums up a walk in which every provider failed.
 *
 * A source that couldn't use this kind of reference doesn't count: it never looked. When the rest
 * all say "not found", that is the answer; one remaining failure is thrown as it is.
 *
 * @param attempts - Each provider's failure, in the order tried.
 * @returns {unknown} The error to throw.
 */
function verdict(attempts: readonly ProviderAttempt[]): unknown {
  const answered = attempts.filter(({ error }) => !(error instanceof InvalidReferenceError));
  const [first] = answered;
  if (first && answered.every(({ error }) => error instanceof NotFoundError)) return first.error;
  return first && answered.length === 1 ? first.error : new ProvidersFailedError(attempts);
}

/**
 * Runs a call against each candidate until one answers.
 *
 * A caller's abort stops the walk. Anything else moves on to the next provider: a source that
 * doesn't hold the post, one that can't use this kind of reference, one that is throttling.
 *
 * @param route - Platform, operation and an optional pin.
 * @param call - The operation, given a provider instance.
 * @param config - Settings for the instances created along the way.
 * @returns {Promise<T>} The first answer.
 * @throws {SocialsError} The single failure, a `NotFoundError`, or a `ProvidersFailedError`.
 */
export async function run<T>(
  route: Route,
  call: (provider: Provider) => Promise<T>,
  config: Readonly<ProviderConfig> = {},
): Promise<T> {
  return walk({ route, config }, call);
}

/**
 * Restrict a read to sources that understand the same filters and cursor format.
 * An invalid reference for this subset is invalid for all of them.
 *
 * @param request - Route, optional settings and sources that can honor the filters.
 * @param call - The operation to try on each source.
 * @returns {Promise<T>} The first answer.
 */
export async function walk<T>(
  request: {
    readonly route: Route;
    readonly config?: Readonly<ProviderConfig>;
    readonly only?: readonly string[];
  },
  call: (provider: Provider) => Promise<T>,
): Promise<T> {
  const { route, config, only } = request;
  const available = candidates(route);
  const names = only ? available.filter((name) => only.includes(name)) : available;
  if (names.length === 0) {
    throw new SocialsError(`No provider serves ${route.capability} on ${route.platform}`);
  }
  const attempts: ProviderAttempt[] = [];
  for (const name of names) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- A fallback is sequential by definition.
      return await call(await create(name, config));
    } catch (error) {
      if (isAbort(error) || names.length === 1) throw error;
      if (only && error instanceof InvalidReferenceError) throw error;
      attempts.push({ provider: name, error });
    }
  }
  throw verdict(attempts);
}
