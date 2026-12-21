import { InvalidReferenceError } from "./errors.ts";

export function instant(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  const iso = Number.isFinite(time) ? new Date(time).toISOString() : undefined;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value) ||
    !iso?.startsWith(value.slice(0, 19))
  ) {
    throw new InvalidReferenceError(`${field} needs a UTC timestamp like 2010-01-01T00:00:00Z`);
  }
  return iso;
}

export function dateWindow(options: Readonly<{ since?: string; until?: string }>) {
  const since = instant(options.since, "since");
  const until = instant(options.until, "until");
  if (since && until && since >= until) throw new InvalidReferenceError("since must precede until");
  return { since, until };
}
