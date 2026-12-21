import { InvalidReferenceError } from "./errors.ts";

/** A pasted URL mustn't turn the server into a proxy. */
export const discourseHosts = ["forum.zcashcommunity.com", "forum.arbitrum.foundation"] as const;

/**
 * Only provider configuration can add a forum.
 * @param host - Forum named by the caller.
 * @param baseURL - Configured forum.
 * @returns {string} The forum to query.
 * @throws {InvalidReferenceError} For an unknown host.
 */
export function discourseOrigin(host: string | undefined, baseURL: string): string {
  if (host === undefined) return baseURL;
  if (!discourseHosts.some((known) => known === host)) {
    throw new InvalidReferenceError(`Choose a Discourse forum: ${discourseHosts.join(", ")}`);
  }
  return `https://${host}`;
}
