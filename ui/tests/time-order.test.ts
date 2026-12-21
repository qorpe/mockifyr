// The dashboard keeps the NEWEST journal entries when it caps the list (#500).
// Runs with Node's own runner, no framework: `pnpm test` (node --test).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byTime, compareTimes, newestFirst } from '../src/lib/time-order.ts'

const CAP = 500
const base = Date.parse('2026-12-19T20:00:00.000Z')

// /r/1 … /r/n, one second apart, in the order the in-memory journal lists them: oldest first.
function journal(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    url: `/r/${i + 1}`,
    loggedDate: new Date(base + (i + 1) * 1000).toISOString(),
  }))
}

test('600 entries listed oldest first: /r/600 is first and /r/101 is the oldest kept', () => {
  const kept = newestFirst(journal(600), CAP)
  assert.equal(kept.length, CAP)
  assert.equal(kept[0].url, '/r/600')
  assert.equal(kept[CAP - 1].url, '/r/101')
  assert.ok(!kept.some((e) => e.url === '/r/100'))
})

test('the same entries listed newest first keep the same 500', () => {
  const kept = newestFirst(journal(600).reverse(), CAP)
  assert.equal(kept[0].url, '/r/600')
  assert.equal(kept[CAP - 1].url, '/r/101')
})

test('the same entries in no order keep the same 500, newest first', () => {
  const shuffled = journal(600).sort((a, b) => (a.url.length * 7 + a.url.charCodeAt(3)) % 11 - (b.url.length * 7 + b.url.charCodeAt(3)) % 11)
  const kept = newestFirst(shuffled, CAP)
  assert.deepEqual(kept.map((e) => e.url), journal(600).reverse().slice(0, CAP).map((e) => e.url))
})

test('fewer entries than the cap are all kept, newest first, and the input is not changed', () => {
  const input = journal(3)
  const before = input.map((e) => e.url)
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['/r/3', '/r/2', '/r/1'])
  assert.deepEqual(input.map((e) => e.url), before)
})

test('exactly the cap, and one over it', () => {
  assert.equal(newestFirst(journal(CAP), CAP).length, CAP)
  const over = newestFirst(journal(CAP + 1), CAP)
  assert.equal(over[0].url, `/r/${CAP + 1}`)
  assert.equal(over[CAP - 1].url, '/r/2')
})

test('a cap of zero, a negative cap or no number keeps nothing', () => {
  assert.deepEqual(newestFirst(journal(5), 0), [])
  assert.deepEqual(newestFirst(journal(5), -1), [])
  assert.deepEqual(newestFirst(journal(5), Number.NaN), [])
})

test('entries logged at the same instant keep the order they were given in', () => {
  const at = '2026-12-19T20:00:00.1234567+00:00'
  const input = [{ url: 'a', loggedDate: at }, { url: 'b', loggedDate: at }, { url: 'c', loggedDate: at }]
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['a', 'b', 'c'])
})

test('two entries in one millisecond are ordered by the host\'s ticks', () => {
  const input = [
    { url: 'older', loggedDate: '2026-12-19T20:00:00.1234001+00:00' },
    { url: 'newer', loggedDate: '2026-12-19T20:00:00.1234999+00:00' },
  ]
  assert.deepEqual(newestFirst(input, 1).map((e) => e.url), ['newer'])
})

test('a shorter fraction is the same instant as its padded spelling, and orders by value', () => {
  const input = [
    { url: 'x.12', loggedDate: '2026-12-19T20:00:00.12+00:00' },
    { url: 'x.1205', loggedDate: '2026-12-19T20:00:00.1205+00:00' },
    { url: 'x.1', loggedDate: '2026-12-19T20:00:00.1+00:00' },
    { url: 'x', loggedDate: '2026-12-19T20:00:00+00:00' },
  ]
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['x.1205', 'x.12', 'x.1', 'x'])
})

test('the same instant written in two offsets is one instant; a later one in another offset is newer', () => {
  const input = [
    { url: 'utc', loggedDate: '2026-12-19T20:00:00.5000000+00:00' },
    { url: 'istanbul-later', loggedDate: '2026-12-19T23:00:00.5000001+03:00' },
    { url: 'istanbul-same', loggedDate: '2026-12-19T23:00:00.5000000+03:00' },
  ]
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['istanbul-later', 'utc', 'istanbul-same'])
})

test('an entry with no readable time sorts after every dated one and never displaces one', () => {
  const input = [
    { url: 'null', loggedDate: null },
    { url: 'garbage', loggedDate: 'not a date' },
    { url: 'missing' },
    { url: 'number', loggedDate: 5 as unknown as string },
    ...journal(2),
  ]
  assert.deepEqual(newestFirst(input, 2).map((e) => e.url), ['/r/2', '/r/1'])
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['/r/2', '/r/1', 'null', 'garbage', 'missing', 'number'])
})

test('within one millisecond, fractions of different lengths compare by value, not by length', () => {
  const input = [
    { url: '.1235', loggedDate: '2026-12-19T20:00:00.1235+00:00' },
    { url: '.12341', loggedDate: '2026-12-19T20:00:00.12341+00:00' },
  ]
  assert.deepEqual(newestFirst(input, CAP).map((e) => e.url), ['.1235', '.12341'])
})

test('a time with trailing zeros trimmed is compared as the instant it is, not as text', () => {
  // Two real journal times from one host run: /r/121 then /r/123. Read as digits, 633502 < 6235011.
  const r121 = '2026-12-19T20:09:01.6235011+00:00'
  const r123 = '2026-12-19T20:09:01.633502+00:00'
  assert.ok(compareTimes(r123, r121) > 0)
  assert.ok(compareTimes(r121, r123) < 0)
  assert.equal(compareTimes(r121, r121), 0)
  assert.equal(compareTimes('2026-12-19T20:09:01.5+00:00', '2026-12-19T20:09:01.5000000+00:00'), 0)
  assert.equal(compareTimes(null, undefined), 0)
  assert.ok(compareTimes('not a date', r121) < 0)
})

test('byTime orders table rows by the column\'s instant', () => {
  const row = (v: string) => ({ getValue: (id: string) => (id === 'loggedDate' ? v : 'wrong column') })
  const rows = [row('2026-12-19T20:09:01.6235011+00:00'), row('2026-12-19T20:09:01.633502+00:00'), row('2026-12-19T20:09:00.9821267+00:00')]
  const sorted = [...rows].sort((a, b) => byTime(a, b, 'loggedDate')).map((r) => r.getValue('loggedDate'))
  assert.deepEqual(sorted, ['2026-12-19T20:09:00.9821267+00:00', '2026-12-19T20:09:01.6235011+00:00', '2026-12-19T20:09:01.633502+00:00'])
})

// Fail-closed sweep: a table column whose key names a time must sort as instants. TanStack's
// default for a string column is "alphanumeric", which misorders trimmed ticks (above), so a new
// time column added without `sortingFn: byTime` fails here instead of on somebody's screen.
test('every time column in a sortable table sorts with byTime', async () => {
  const { readdir, readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const root = new URL('../src/', import.meta.url).pathname
  const files: string[] = []
  async function walk(dir: string) {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if (d.isDirectory()) await walk(join(dir, d.name))
      else if (d.name.endsWith('.tsx')) files.push(join(dir, d.name))
    }
  }
  await walk(root)
  const timeKey = /^(?:.*(?:Date|At|Time|time|Timestamp|timestamp)|date|at|when|created|updated|expires)$/
  const offenders: string[] = []
  let columns = 0
  for (const f of files) {
    const src = await readFile(f, 'utf8')
    // Every spelling of a column's key: `accessorKey: 'x'`, an `id: 'x'` beside an `accessorFn`, and
    // `columnHelper.accessor('x', …)`, in any of the three quote styles. An `id:` that is not a
    // column (a tab, a channel) is read too; none of them names a time, and one that did would be
    // flagged rather than missed. A sorting state (`{ id: 'x', desc: true }`) only names a column
    // defined elsewhere, and that definition is the one checked.
    for (const m of src.matchAll(/(?:\baccessorKey|\bid)\s*:\s*(['"`])([^'"`\n]+)\1([^\n]*)|\.accessor\(\s*(['"`])([^'"`\n]+)\4([^\n]*)/g)) {
      const key = m[2] ?? m[5]
      const rest = m[3] ?? m[6]
      if (m[2] !== undefined && /^\s*,\s*desc\s*:/.test(rest)) continue
      columns++
      if (timeKey.test(key) && !/sortingFn:\s*byTime\b/.test(rest)) offenders.push(`${f.slice(root.length)}: ${key}`)
    }
  }
  assert.ok(columns > 0, 'the sweep read no column definitions, so it proves nothing')
  assert.deepEqual(offenders, [])
})
