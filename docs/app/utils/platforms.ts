import { capabilities, listProviders, platforms, type Platform, type ProviderCapability } from "@agntn/socials";

/** How the site shows a platform: its name, its glyph and the page that covers it. */
export interface PlatformView {
  readonly key: Platform;
  readonly name: string;
  /** Monochrome glyph. Stacker News has no brand icon in the set, so it gets the bolt it pays in. */
  readonly icon: string;
  readonly to: string;
  /** One sentence on what reading this platform is like. */
  readonly note: string;
}

const VIEWS: Readonly<Record<Platform, Omit<PlatformView, "key" | "to">>> = {
  x: {
    name: "X",
    icon: "i-simple-icons-x",
    note: "No free API, so two public proxies and X's own embed CDN take turns.",
  },
  reddit: {
    name: "Reddit",
    icon: "i-simple-icons-reddit",
    note: "JSON says 403. The Atom feeds still answer, and an archive covers for them.",
  },
  bitcointalk: {
    name: "Bitcointalk",
    icon: "i-simple-icons-bitcoin",
    note: "No API, ever. The forum's own pages, and an archive that searches them.",
  },
  stackernews: {
    name: "Stacker News",
    icon: "i-lucide-zap",
    note: "The GraphQL endpoint the site itself calls. One source, and it is enough.",
  },
  hackernews: {
    name: "Hacker News",
    icon: "i-simple-icons-ycombinator",
    note: "The official API for single items, the Algolia index for whole trees.",
  },
  telegram: {
    name: "Telegram",
    icon: "i-simple-icons-telegram",
    note: "A post can have a widget even when the channel hides its history. The JSON feed reads history only when you name it.",
  },
  discourse: {
    name: "Discourse",
    icon: "i-simple-icons-discourse",
    note: "Public forums over their own JSON. A URL picks the host, and a Cloudflare challenge ends the call.",
  },
  stackexchange: {
    name: "Stack Exchange",
    icon: "i-simple-icons-stackexchange",
    note: "The official API, 300 requests a day. Every answer says how many you have left.",
  },
  nostr: {
    name: "Nostr",
    icon: "i-lucide-antenna",
    note: "No website, just relays. Nobody rechecks the signatures, and the answer admits it.",
  },
};

/**
 * Page of each platform. X can't be `/providers/x`: Nuxt Content reads a file named `01.x.md` as
 * a version number and keeps the prefix in the path.
 */
const PAGES: Readonly<Record<Platform, string>> = {
  x: "/providers/x-twitter",
  reddit: "/providers/reddit",
  bitcointalk: "/providers/bitcointalk",
  stackernews: "/providers/stackernews",
  hackernews: "/providers/hackernews",
  telegram: "/providers/telegram",
  discourse: "/providers/discourse",
  stackexchange: "/providers/stackexchange",
  nostr: "/providers/nostr",
};

/** Every platform the library knows, in its order, with how the site shows it. */
export const PLATFORMS: readonly PlatformView[] = platforms.map((key) => ({
  key,
  to: PAGES[key],
  ...VIEWS[key],
}));

/**
 * Looks a platform's view up.
 *
 * @param {Platform} key - The platform.
 * @returns {PlatformView} How the site shows it.
 */
export function platformView(key: Platform): PlatformView {
  return PLATFORMS.find((platform) => platform.key === key) ?? PLATFORMS[0]!;
}

/** One registered provider as the roster and the registry grid show it. */
export interface ProviderView {
  readonly key: string;
  readonly platform: PlatformView;
  readonly operations: readonly ProviderCapability[];
  /** Host of the public endpoint, without the scheme. */
  readonly host: string;
  readonly keyless: boolean;
  /** Only runs when named, never in automatic fallback. */
  readonly explicitOnly: boolean;
}

/** The registry includes sources outside the fallback queue. */
export const PROVIDERS: readonly ProviderView[] = listProviders().map((meta) => ({
  key: meta.key,
  platform: platformView(meta.platforms[0]!),
  operations: capabilities.filter((capability) => meta.capabilities.includes(capability)),
  host: new URL(meta.defaultURL).host,
  keyless: meta.envKey === undefined || meta.keyOptional === true,
  explicitOnly: meta.explicitOnly === true,
}));

/** The operations a provider can declare, in the library's order. */
export const OPERATIONS: readonly ProviderCapability[] = capabilities;

/** Operation names as a person says them. */
export const OPERATION_LABELS: Readonly<Record<ProviderCapability, string>> = {
  post: "post",
  thread: "thread",
  account: "account",
  accountPosts: "account posts",
  search: "search",
};
