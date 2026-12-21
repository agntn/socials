import { InvalidReferenceError } from "./errors.ts";

/** Every site the API lists. Chat, data and the API itself live under the same domain. */
const SITE =
  /^(?:(?!(?:api|chat|data)\.)[a-z\d-]+(?:\.meta)?\.stackexchange\.com|(?:meta\.|(?:agents|es|ja|pt|ru)\.(?:meta\.)?)?stackoverflow\.com|(?:meta\.)?(?:askubuntu|serverfault|superuser)\.com|(?:meta\.)?mathoverflow\.net|stackapps\.com)$/u;

/**
 * Tells a question site from the rest of the web.
 * @param host - Lowercase hostname.
 * @returns {boolean} Whether it belongs to the network.
 */
export function isStackExchangeSite(host: string): boolean {
  return SITE.test(host);
}

/**
 * Question 1 exists on every site, so a guess would answer with somebody else's question.
 * @param host - Site named by the caller.
 * @returns {string} The same site.
 * @throws {InvalidReferenceError} Without a site, or for a host outside the network.
 */
export function stackExchangeSite(host: string | undefined): string {
  if (host !== undefined && isStackExchangeSite(host)) return host;
  const problem = host === undefined ? "needs a site" : `has no site ${JSON.stringify(host)}`;
  throw new InvalidReferenceError(
    `Stack Exchange ${problem}. Pass the full link, or \`host\` such as bitcoin.stackexchange.com`,
    { provider: "stackexchange" },
  );
}
