/** Nostr identifiers: NIP-19 entities, `nostr:` URIs (NIP-21) and the shape of a NIP-05 address. */

import { bech32 } from "@agntn/encodings/bech32";
import { hex } from "@agntn/encodings/hex";

import { InvalidReferenceError } from "./errors.ts";

/** What a Nostr identifier names. */
type NostrType = "post" | "account";

/** NIP-19 caps an entity at 5000 characters, far past the 90 of BIP173. */
const LIMIT = 5000;
const HEX = /^[\da-f]{64}$/iu;
/* NIP-05 allows a-z, 0-9, `-`, `_` and `.` in a name. The domain needs a dot and a lettered TLD. */
const NIP05 =
  /^([\w.-]+)@((?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d]))$/iu;

const PREFIXES = {
  post: { bare: "note", tlv: "nevent" },
  account: { bare: "npub", tlv: "nprofile" },
};

/** An entity's 32-byte id in lowercase hex, and the relays it says the id may be found on. */
interface NostrEntity {
  id: string;
  relays: string[];
}

/* Never quotes the input: it may be a private key pasted by mistake. */
function refused(type: NostrType, cause?: unknown): InvalidReferenceError {
  const { bare, tlv } = PREFIXES[type];
  return new InvalidReferenceError(
    `Not a Nostr ${type}: expected ${bare}1…, ${tlv}1… or 64 hex characters`,
    { cause },
  );
}

/* A list of type, length, value: 0 is the id, 1 a relay. NIP-19 says to skip the rest. */
function readTlv(bytes: Uint8Array, type: NostrType): NostrEntity {
  let id: string | undefined;
  const relays: string[] = [];
  for (let at = 0; at < bytes.length;) {
    const tag = bytes[at];
    const length = bytes[at + 1];
    if (length === undefined) throw refused(type);
    const end = at + 2 + length;
    if (end > bytes.length) throw refused(type);
    const value = bytes.subarray(at + 2, end);
    if (tag === 0 && id === undefined) {
      if (value.length !== 32) throw refused(type);
      id = hex.encode(value);
    } else if (tag === 1) {
      relays.push(new TextDecoder().decode(value));
    }
    at = end;
  }
  if (id === undefined) throw refused(type);
  return { id, relays };
}

function bech32Bytes(text: string, type: NostrType): { prefix: string; bytes: Uint8Array } {
  try {
    return bech32.decode(text, LIMIT);
  } catch (error) {
    throw refused(type, error);
  }
}

/**
 * Drops the `nostr:` scheme of a NIP-21 URI.
 *
 * @param value - An entity, with or without the scheme.
 * @returns {string} The entity alone.
 */
export function stripNostr(value: string): string {
  return value.replace(/^nostr:/iu, "");
}

/**
 * Reads a Nostr id from `note`, `nevent`, `npub`, `nprofile` or 64 hex characters. A NIP-05
 * address isn't one: it takes a request to resolve.
 *
 * @param value - The identifier; a bech32 one may carry `nostr:`.
 * @param type - Whether it has to name a post or an account.
 * @returns {NostrEntity} The id in lowercase hex, and the relay hints as written.
 * @throws {InvalidReferenceError} When it doesn't name one of that type.
 */
export function decodeNostr(value: string, type: NostrType): NostrEntity {
  if (HEX.test(value)) return { id: value.toLowerCase(), relays: [] };
  const { prefix, bytes } = bech32Bytes(stripNostr(value), type);
  const { bare, tlv } = PREFIXES[type];
  if (prefix === tlv) return readTlv(bytes, type);
  if (prefix !== bare || bytes.length !== 32) throw refused(type);
  return { id: hex.encode(bytes), relays: [] };
}

/**
 * Writes the `nostr:` URI of a post or an account, without relay hints.
 *
 * @param id - Anything {@link decodeNostr} reads.
 * @param type - What the id names.
 * @returns {string} `nostr:note1…` or `nostr:npub1…`.
 * @throws {InvalidReferenceError} When the id doesn't name one of that type.
 */
export function nostrURI(id: string, type: NostrType): string {
  const bytes = hex.decode(decodeNostr(id, type).id);
  return `nostr:${bech32.encode(PREFIXES[type].bare, bytes)}`;
}

/**
 * Splits a NIP-05 address. Only the syntax is checked, nothing is fetched.
 *
 * @param value - `name@domain`.
 * @returns {{ name: string; domain: string } | undefined} Both halves lowercased, or nothing.
 */
export function parseNip05(value: string): { name: string; domain: string } | undefined {
  const [, name, domain] = NIP05.exec(value) ?? [];
  if (name === undefined || domain === undefined) return undefined;
  return { name: name.toLowerCase(), domain: domain.toLowerCase() };
}
