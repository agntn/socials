import { cutToDates, epochSeconds } from "../core/date-window.ts";
import {
  InvalidReferenceError,
  NotFoundError,
  ResponseError,
  UnsupportedOperationError,
} from "../core/errors.ts";
import { decodeNostr, nostrURI, parseNip05 } from "../core/nostr.ts";
import { accountDates, checkSearchFilters, joinSignals, Provider } from "../core/provider.ts";
import type { ProviderMeta } from "../core/provider.ts";
import { clampLimit, compact, isoFromSeconds, record, string } from "../core/text.ts";
import type {
  Account,
  AccountPostsOptions,
  AccountRef,
  PageOptions,
  Post,
  PostPage,
  PostRef,
  ProviderConfig,
  RequestOptions,
  SearchQuery,
  Thread,
  ThreadOptions,
  ThreadRef,
} from "../core/types.ts";
import { subscribe } from "./nostr-relay.ts";
import type { RelayEvent, RelayFilter } from "./nostr-relay.ts";

const DOMAINS = [
  "nostr.com",
  "nostr.band",
  "nostrplebs.com",
  "primal.net",
  "snort.social",
  "iris.to",
];
const SOURCE = { platform: "nostr", provider: "nostr", unverified: true } as const;

interface Selection {
  readonly filter: Omit<RelayFilter, "limit">;
  readonly hints?: readonly string[];
}

function relayURL(value: string): string {
  const url = URL.parse(value);
  if (!url || url.protocol !== "wss:" || url.username || url.password || url.hash) {
    throw new InvalidReferenceError(
      "Nostr needs a wss:// relay URL without credentials or a fragment",
    );
  }
  return url.href;
}

function parents(event: RelayEvent) {
  const tags = event.tags.filter(([key, id = ""]) => key === "e" && /^[a-f0-9]{64}$/u.test(id));
  const root = tags.find((tag) => tag[3] === "root")?.[1];
  const reply = tags.find((tag) => tag[3] === "reply")?.[1];
  if (root) return { threadId: root, replyToId: reply ?? root };
  if (reply) return { threadId: reply, replyToId: reply };
  const positional = tags.filter((tag) => !tag[3]);
  return { threadId: positional[0]?.[1] ?? event.id, replyToId: positional.at(-1)?.[1] };
}

function toPost(event: RelayEvent, raw?: boolean): Post {
  const { id, pubkey } = event;
  return compact({
    ...SOURCE,
    id,
    url: nostrURI(id, "post"),
    text: event.content,
    author: { id: pubkey, handle: nostrURI(pubkey, "account").slice(6) },
    ...parents(event),
    createdAt: isoFromSeconds(event.created_at),
    raw: raw ? event : undefined,
  });
}

function metadata(content: string) {
  try {
    const fields = record(JSON.parse(content));
    if (fields) return fields;
  } catch (cause) {
    throw new ResponseError("Invalid JSON in Nostr profile", { provider: "nostr", cause });
  }
  throw new ResponseError("Expected a Nostr profile object", { provider: "nostr" });
}

function boundary(cursor?: string) {
  if (cursor === undefined) return { until: undefined, id: "", skipped: 0 };
  const match = /^(\d{1,13}):([a-f0-9]{64}):([1-9]\d{0,3})$/u.exec(cursor);
  if (!match) throw new InvalidReferenceError("Expected a Nostr cursor from the previous page");
  return { until: Number(match[1]), id: match[2] ?? "", skipped: Number(match[3]) };
}

function searchBoundary(cursor?: string) {
  if (cursor === undefined) return { start: 0 };
  const match = /^rank:([1-9]\d{0,3}):([a-f0-9]{64})$/u.exec(cursor);
  if (!match) throw new InvalidReferenceError("Expected a Nostr search cursor");
  return { start: Number(match[1]), previous: match[2] };
}

function newest(a: RelayEvent, b: RelayEvent): number {
  return b.created_at - a.created_at || a.id.localeCompare(b.id);
}

export class Nostr extends Provider {
  private readonly relays: readonly string[];
  private readonly searchRelays: readonly string[];
  private readonly domains: readonly string[];

  constructor(meta: ProviderMeta, config: Readonly<ProviderConfig>) {
    super(meta, config);
    const configured = config.relays ?? (config.baseURL ? [config.baseURL] : undefined);
    this.relays = (configured ?? [meta.defaultURL, "wss://relay.primal.net"]).map(relayURL);
    if (!this.relays.length) throw new InvalidReferenceError("Nostr needs at least one relay");
    this.searchRelays = configured ? this.relays : ["wss://search.nos.today/"];
    this.domains = config.nip05Domains ?? DOMAINS;
  }

  private async identity(ref: Readonly<AccountRef>, options: Readonly<RequestOptions>) {
    const value = ref.id ?? ref.handle ?? "";
    const address = parseNip05(value);
    if (!address) return decodeNostr(value, "account");
    const { name, domain } = address;
    if (!this.domains.includes(domain)) {
      throw new InvalidReferenceError("This NIP-05 host isn't in config.nip05Domains");
    }
    const info = record(
      await this.json(
        `https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name)}`,
        options,
      ),
    );
    const id = record(info?.names)?.[name];
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/u.test(id)) {
      throw new NotFoundError("No public key for this NIP-05 address", { provider: this.name });
    }
    return { id, relays: [] };
  }

  private async searchable(url: string, options: Readonly<RequestOptions>) {
    const info = record(
      await this.json(url.replace(/^wss:/u, "https:"), options, {
        headers: { accept: "application/nostr+json" },
      }),
    );
    return Array.isArray(info?.supported_nips) && info.supported_nips.includes(50);
  }

  private targets({ filter, hints = [] }: Selection) {
    const targets = filter.search === undefined ? this.relays : this.searchRelays;
    const preferred = hints
      .map((hint) => URL.parse(hint)?.href)
      .filter((url): url is string => !!url && targets.includes(url));
    return new Set([...preferred, ...targets]);
  }

  private subscription(filter: RelayFilter, options: Readonly<RequestOptions>) {
    return {
      filter,
      timeout: options.timeout ?? this.timeout,
      signal: joinSignals(this.signal, options.signal),
    };
  }

  private async read(
    selection: Selection & { readonly limit: number },
    options: Readonly<RequestOptions>,
  ) {
    const { filter, limit } = selection;
    const request = this.subscription({ ...filter, limit }, options);
    let failure: unknown;
    let supported = false;
    for (const url of this.targets(selection)) {
      try {
        if (filter.search !== undefined && !(await this.searchable(url, options))) continue;
        supported = true;
        const events = await subscribe(url, request);
        if (events.length) return events;
      } catch (error) {
        request.signal?.throwIfAborted();
        failure = error;
      }
    }
    if (failure) throw failure;
    if (!supported) throw new UnsupportedOperationError(this.name, "search", "nostr");
    return [];
  }

  private async note(value: string, options: Readonly<RequestOptions>) {
    const { id, relays } = decodeNostr(value, "post");
    const [event] = await this.read(
      { filter: { kinds: [1], ids: [id] }, hints: relays, limit: 1 },
      options,
    );
    if (!event)
      throw new NotFoundError("No configured relay returned this note", { provider: this.name });
    return event;
  }

  override async getPost(
    ref: Readonly<PostRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Post> {
    return toPost(await this.note(ref.id, options), options.raw);
  }

  override async getAccount(
    ref: Readonly<AccountRef>,
    options: Readonly<RequestOptions> = {},
  ): Promise<Account> {
    const { id, relays } = await this.identity(ref, options);
    const [event] = await this.read(
      { filter: { kinds: [0], authors: [id] }, hints: relays, limit: 1 },
      options,
    );
    if (!event)
      throw new NotFoundError("No configured relay returned this profile", { provider: this.name });
    const fields = metadata(event.content);
    const url = nostrURI(id, "account");
    return compact({
      ...SOURCE,
      id,
      url,
      handle: url.slice(6),
      name: string(fields.display_name) ?? string(fields.name),
      description: string(fields.about),
      raw: options.raw ? event : undefined,
    });
  }

  private async page(selection: Selection, options: Readonly<PageOptions>): Promise<PostPage> {
    const size = clampLimit(options.limit, { fallback: 20, max: 100 });
    const { until, id, skipped } = boundary(options.cursor);
    const filter = { ...selection.filter, until: until ?? selection.filter.until };
    const events = await this.read({ ...selection, filter, limit: size + skipped + 1 }, options);
    const remaining = events
      .sort(newest)
      .filter((event) => event.created_at !== until || event.id > id);
    const slice = remaining.slice(0, size);
    const last = slice.at(-1);
    const posts = slice.map((event) => toPost(event, options.raw));
    if (!last || remaining.length <= size) return { posts };
    const count = slice.filter((event) => event.created_at === last.created_at).length;
    const offset = last.created_at === until ? skipped + count : count;
    return { posts, nextCursor: `${last.created_at}:${last.id}:${offset}` };
  }

  override async getAccountPosts(
    ref: Readonly<AccountRef>,
    options: Readonly<AccountPostsOptions> = {},
  ): Promise<PostPage> {
    const dates = accountDates(options, this.name);
    const { id, relays } = await this.identity(ref, options);
    const filter = {
      kinds: [1],
      authors: [id],
      since: dates.since === undefined ? undefined : epochSeconds(dates.since),
      /** A relay includes the second it's given. */
      until: dates.until === undefined ? undefined : epochSeconds(dates.until) - 1,
    };
    return cutToDates(await this.page({ filter, hints: relays }, options), dates);
  }

  override async searchPosts(
    query: Readonly<SearchQuery>,
    options: Readonly<PageOptions> = {},
  ): Promise<PostPage> {
    checkSearchFilters(query, this.name);
    const size = clampLimit(options.limit, { fallback: 20, max: 100 });
    const { start, previous } = searchBoundary(options.cursor);
    const end = start + size;
    const filter = { kinds: [1], search: query.text };
    const events = await this.read({ filter, limit: end + 1 }, options);
    if (start && events[start - 1]?.id !== previous) {
      throw new ResponseError("Nostr search results changed. Start again without the cursor.", {
        provider: this.name,
      });
    }
    const posts = events.slice(start, end).map((event) => toPost(event, options.raw));
    const last = events[end - 1];
    if (!last || events.length <= end) return { posts };
    return { posts, nextCursor: `rank:${end}:${last.id}` };
  }

  override async getThread(
    ref: Readonly<ThreadRef>,
    options: Readonly<ThreadOptions> = {},
  ): Promise<Thread> {
    const event = await this.note(ref.id, options);
    const id = parents(event).threadId ?? event.id;
    let root: Post | undefined;
    if (options.cursor === undefined) {
      try {
        root = toPost(id === event.id ? event : await this.note(id, options), options.raw);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
      }
    }
    const page = await this.page(
      { filter: { kinds: [1], "#e": [id] }, hints: decodeNostr(ref.id, "post").relays },
      options,
    );
    return compact({
      platform: "nostr",
      provider: this.name,
      id,
      url: nostrURI(id, "post"),
      root,
      ...page,
      posts: page.posts.filter((post) => post.threadId === id && post.id !== id),
    });
  }
}
