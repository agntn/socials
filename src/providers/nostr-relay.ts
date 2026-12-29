import { DEFAULT_TIMEOUT_MS } from "../core/client.ts";
import { ResponseError } from "../core/errors.ts";
import { isoFromSeconds, record } from "../core/text.ts";
import type { RequestOptions } from "../core/types.ts";

export interface RelayFilter {
  readonly kinds: readonly number[];
  readonly ids?: readonly string[];
  readonly authors?: readonly string[];
  readonly "#e"?: readonly string[];
  readonly search?: string;
  readonly since?: number;
  readonly until?: number;
  readonly limit: number;
}

export interface RelayEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly content: string;
  readonly tags: readonly (readonly string[])[];
}

const HEX = /^[a-f0-9]{64}$/u;

function isEvent(value: unknown): value is RelayEvent {
  const item = record(value);
  return (
    item !== undefined &&
    typeof item.id === "string" &&
    HEX.test(item.id) &&
    typeof item.pubkey === "string" &&
    HEX.test(item.pubkey) &&
    typeof item.content === "string" &&
    Array.isArray(item.tags) &&
    item.tags.every(
      (tag: unknown) =>
        Array.isArray(tag) && tag.every((part: unknown) => typeof part === "string"),
    )
  );
}

function matchesTime(seconds: number, filter: RelayFilter): boolean {
  return (
    Number.isSafeInteger(seconds) &&
    isoFromSeconds(seconds) !== undefined &&
    (filter.since === undefined || seconds >= filter.since) &&
    (filter.until === undefined || seconds <= filter.until)
  );
}

function matches(event: RelayEvent, filter: RelayFilter): boolean {
  return (
    filter.kinds.includes(event.kind) &&
    matchesTime(event.created_at, filter) &&
    (!filter.ids || filter.ids.includes(event.id)) &&
    (!filter.authors || filter.authors.includes(event.pubkey))
  );
}

function message(
  data: unknown,
  subscription: string,
  failure: (reason: string) => ResponseError,
): readonly unknown[] {
  if (typeof data !== "string") throw failure("sent a binary frame");
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    throw failure("sent invalid JSON");
  }
  if (!Array.isArray(frame)) throw failure("sent a malformed message");
  return frame[1] === subscription ? frame : [];
}

export function subscribe(
  url: string,
  request: Readonly<RequestOptions> & { readonly filter: RelayFilter },
): Promise<RelayEvent[]> {
  const { filter, signal, timeout } = request;
  signal?.throwIfAborted();
  const subscription = crypto.randomUUID();
  const events = new Map<string, RelayEvent>();
  const socket = new WebSocket(url);
  const failure = (reason: string) =>
    new ResponseError(`Nostr relay ${new URL(url).origin} ${reason}`, { provider: "nostr" });
  const result = Promise.withResolvers<RelayEvent[]>();
  const timer = setTimeout(
    () => result.reject(failure("timed out before EOSE")),
    timeout ?? DEFAULT_TIMEOUT_MS,
  );
  const abort = () => result.reject(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  socket.onopen = () => socket.send(JSON.stringify(["REQ", subscription, filter]));
  socket.onerror = () => result.reject(failure("connection failed"));
  socket.onclose = () => result.reject(failure("disconnected before EOSE"));
  let remaining = 2_000_000;
  socket.onmessage = ({ data }: { readonly data: unknown }) => {
    try {
      if (typeof data === "string") remaining -= data.length;
      if (remaining < 0) throw failure("exceeded the response limit");
      const [type, , event] = message(data, subscription, failure);
      if (type === "CLOSED") throw failure("refused the subscription");
      if (type === "EOSE") result.resolve([...events.values()]);
      if (type !== "EVENT") return;
      if (!isEvent(event)) throw failure("sent a malformed event");
      if (matches(event, filter)) events.set(event.id, event);
    } catch (error) {
      result.reject(error);
    }
  };
  return result.promise.finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    socket.onmessage = null;
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(["CLOSE", subscription]));
    socket.close();
  });
}
