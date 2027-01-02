import { Type } from "@agntn/tools";
import {
  createEventExtensions,
  defineEvent,
  type EventCheckContext,
  type EventCheckResult,
} from "@agntn/tools/events";
import { RateLimitError } from "./core/errors.ts";
import type { Post } from "./core/types.ts";
import { readWindow, type Watch, type WatchKind } from "./event-read.ts";
import { builtins } from "./providers/index.ts";

const optionalText = Type.Optional(Type.String());
const payload = Type.Object({
  platform: Type.String(),
  provider: Type.String(),
  id: Type.String(),
  url: Type.String(),
  author: Type.Object({
    handle: Type.String(),
    name: optionalText,
    id: optionalText,
    url: optionalText,
  }),
  createdAt: optionalText,
  replyToId: optionalText,
  unverified: Type.Optional(Type.Literal(true)),
});

type EventPost = Readonly<
  Pick<Post, "platform" | "provider" | "id" | "url" | "createdAt" | "replyToId" | "unverified">
> & { readonly author: Readonly<Post["author"]> };

interface Occurrence {
  readonly eventId: string;
  readonly timestamp?: string;
  readonly data: EventPost;
}

function occurrence(post: Readonly<EventPost>): Occurrence {
  const { platform, provider, id, url, author, createdAt, replyToId, unverified } = post;
  return {
    eventId: JSON.stringify([platform, id, url]),
    timestamp: createdAt,
    data: { platform, provider, id, url, author, createdAt, replyToId, unverified },
  };
}

type Query = Watch & { readonly kind: WatchKind };

interface Position {
  readonly view: string;
  readonly seen: ReadonlySet<string>;
  readonly window: ReadonlySet<string>;
  readonly pending: readonly Occurrence[];
  readonly offset: number;
  readonly truncated: boolean;
}

function lostWindow(
  previous: ReadonlySet<string>,
  current: {
    readonly window: ReadonlySet<string>;
    readonly limited?: boolean;
  },
) {
  if (!current.limited) return previous.size > 0 && current.window.isDisjointFrom(previous);
  /** A pinned post can outlast the entire rest of the window. */
  let shared = 0;
  for (const id of previous) {
    if (current.window.has(id)) shared++;
    if (shared === 2) return false;
  }
  return true;
}

function remember(window: ReadonlySet<string>, previous?: Position) {
  const history = previous ? previous.seen.union(window) : window;
  const reset = history.size > 2048 && history.size > window.size;
  return { seen: reset ? window : history, reset };
}

async function observe(
  watch: Query,
  context: {
    readonly view: string;
    readonly previous?: Position;
    readonly signal: AbortSignal;
    readonly resume: boolean;
  },
): Promise<Position> {
  const { view, previous, signal, resume } = context;
  const { posts, incomplete, limited } = await readWindow(watch, signal);
  const window = new Set(posts.map((post) => post.id));
  const pending = previous
    ? posts.filter((post) => !previous.seen.has(post.id)).map(occurrence)
    : [];
  const { seen, reset } = remember(window, previous);
  const gap = !previous || reset || lostWindow(previous.window, { window, limited });
  return {
    view,
    window,
    seen,
    pending,
    offset: 0,
    truncated: resume && (incomplete || gap),
  };
}

export function createCheck(changed?: () => boolean) {
  /** Retrying an old cursor mustn't consume another subscriber's page. */
  const positions = new Map<string, Position>();

  function page(position: Position, limit: number) {
    const { pending, offset, truncated } = position;
    const end = Math.min(offset + limit, pending.length);
    const events = pending.slice(offset, end);
    const hasMore = end < pending.length;
    const cursor = crypto.randomUUID();
    if (positions.size >= 512) {
      const oldest = positions.keys().next();
      if (!oldest.done) positions.delete(oldest.value);
    }
    positions.set(cursor, {
      ...position,
      pending: hasMore ? pending : [],
      offset: hasMore ? end : 0,
      truncated: false,
    });
    return { cursor, events, hasMore, truncated };
  }

  function requireCurrent() {
    if (changed?.()) throw new Error("Restart the server to resume observations");
  }

  return async function check(
    watch: Query,
    ctx: EventCheckContext,
  ): Promise<EventCheckResult<EventPost>> {
    requireCurrent();
    const { kind, provider, target, host, community, author } = watch;
    const view = JSON.stringify([ctx.principal, kind, provider, target, host, community, author]);
    const previous = ctx.cursor === null ? undefined : positions.get(ctx.cursor);
    if (previous && previous.view !== view) return { forbidden: true };
    if (previous?.pending.length) return page(previous, ctx.maxEvents);
    try {
      const position = await observe(watch, {
        view,
        previous,
        signal: ctx.signal,
        resume: ctx.cursor !== null,
      });
      ctx.signal.throwIfAborted();
      requireCurrent();
      return page(position, ctx.maxEvents);
    } catch (error) {
      if (!(error instanceof RateLimitError)) throw error;
      return { retryAfterMs: Math.max(1000, (error.retryAfter ?? 60) * 1000) };
    }
  };
}

export function watchDefinitions(changed?: () => boolean) {
  const check = createCheck(changed);

  function source(kind: WatchKind, spec: { readonly name: string; readonly description: string }) {
    const providers = builtins
      .filter((entry) => entry.capabilities.includes(kind))
      .filter((entry) => kind !== "thread" || entry.key !== "redditrss")
      .map((entry) => entry.key);
    const fields = { provider: Type.Enum(providers), target: Type.String({ minLength: 1 }) };
    const input =
      kind === "search"
        ? Type.Object(
            { ...fields, host: optionalText, community: optionalText, author: optionalText },
            { additionalProperties: false },
          )
        : Type.Object(fields, { additionalProperties: false });
    return defineEvent({
      ...spec,
      history: "observed",
      input,
      payload,
      share: (args: Watch) => ({
        provider: args.provider,
        target: args.target,
        filters: JSON.stringify([args.host, args.community, args.author]),
        scope: "public",
      }),
      check: (args: Watch, ctx) => check({ ...args, kind }, ctx),
    });
  }

  return [
    source("thread", {
      name: "socials.thread.replied",
      description: "Follow replies to a thread URL or ID. The opening post doesn't count.",
    }),
    source("accountPosts", {
      name: "socials.account.posted",
      description: "Follow posts from an account URL, handle or ID.",
    }),
    source("search", {
      name: "socials.post.created",
      description:
        "Follow search text in target. Set author for Telegram, host for Stack Exchange and community for a subreddit. Reddit archives need author or community.",
    }),
  ] as const;
}

export function createWatches(changed?: () => boolean) {
  return createEventExtensions(watchDefinitions(changed), { checkIntervalMs: 30_000 });
}
