// Ordering the dashboard's records by their own time (#500).
//
// The admin API lists the journal in the store's order, and the in-memory store appends, so that
// order is OLDEST first. Capping that list from its head kept the oldest entries: past the cap, a
// new request never reached the screen. `newestFirst` does not trust any order the API happens to
// use: it orders by the entry's own time, newest first, and only then cuts.
//
// The times are compared as instants, never as text. The host writes ticks with trailing zeros
// trimmed, so `…01.633502` and `…01.6235011` are both valid and the shorter one is the later one;
// a text or "alphanumeric" sort (TanStack's default for a string column) reads 633502 < 6235011
// and puts it earlier. Every sortable time column uses `byTime` for that reason.
//
// Kept free of imports so it runs under `node --test` with no test framework (ui/tests/).

interface Instant {
  ms: number
  // Fractional-second digits beyond the millisecond, which `Date.parse` drops. The host writes
  // ticks (seven digits), so two records in one millisecond are still ordered by the host's clock.
  sub: number
}

const UNREADABLE: Instant = { ms: Number.NEGATIVE_INFINITY, sub: 0 }

function instant(value: unknown): Instant {
  if (typeof value !== 'string') return UNREADABLE
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return UNREADABLE
  // An offset is whole minutes, so the fraction is the same digits whatever the zone.
  const fraction = /T\d{2}:\d{2}:\d{2}\.(\d+)/.exec(value)?.[1] ?? ''
  return { ms, sub: Number(fraction.slice(3, 15).padEnd(12, '0')) }
}

/**
 * Compares two ISO-8601 times as instants: negative when `a` is earlier, positive when later, 0 when
 * they are the same instant. A value that is not a readable time is earlier than every readable one.
 */
export function compareTimes(a: unknown, b: unknown): number {
  const x = instant(a)
  const y = instant(b)
  if (x.ms !== y.ms) return x.ms < y.ms ? -1 : 1
  return x.sub === y.sub ? 0 : x.sub < y.sub ? -1 : 1
}

/** A TanStack `sortingFn` for a column holding ISO-8601 times; the table applies the direction. */
export function byTime<R extends { getValue: (columnId: string) => unknown }>(a: R, b: R, columnId: string): number {
  return compareTimes(a.getValue(columnId), b.getValue(columnId))
}

/** The part of a journal entry the ordering reads. */
export interface Dated {
  loggedDate?: string | null
}

/**
 * Orders entries newest first by `loggedDate` and keeps at most `cap` of them. The sort is stable,
 * so entries logged at the same instant keep the order they were given in. An entry whose time
 * cannot be read sorts after every dated one, rather than displacing one.
 */
export function newestFirst<T extends Dated>(entries: readonly T[], cap: number): T[] {
  const keep = Math.max(0, Math.floor(cap))
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => compareTimes(b.entry.loggedDate, a.entry.loggedDate) || a.index - b.index)
    .slice(0, keep)
    .map((x) => x.entry)
}
