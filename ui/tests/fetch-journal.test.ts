// The journal the dashboard shows is the NEWEST 500 entries, proven through `fetchJournal` itself
// rather than through the rule it calls (#500). The Requests screen, its unmatched filter and the
// dashboard's "Recent requests" panel all read this function's order, so a cut taken anywhere else
// than after ordering goes red here. Runs with Node's own runner: `pnpm test`.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { register } from 'node:module'
import { test } from 'node:test'

register('./alias-hooks.mjs', import.meta.url)

// What the browser gives api.ts and its imports at load: the configuration a host injects (#396) —
// its dashboard path, which also keeps host-config.ts from reaching for Vite's `import.meta.env` —
// and empty storage (no admin credentials, so no Authorization header).
const storage = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}
for (const [name, value] of Object.entries({
  window: { __MOCKIFYR__: { dashboardPath: '/__mockifyr/' }, dispatchEvent: () => true, location: { origin: 'http://localhost', pathname: '/', search: '' } },
  localStorage: storage(),
  sessionStorage: storage(),
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

const { fetchJournal } = await import('../src/lib/api.ts')

const base = Date.parse('2026-12-19T20:00:00.000Z')
// /r/1 … /r/n, one second apart, in the order the in-memory journal lists them: oldest first.
const journal = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `id-${i + 1}`, method: 'GET', url: `/r/${i + 1}`, status: 404, wasMatched: false,
    loggedDate: new Date(base + (i + 1) * 1000).toISOString(),
  }))

const asked: string[] = []
function host(entries: unknown[]) {
  asked.length = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input))
    return new Response(JSON.stringify({ requests: entries }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

test('a host listing 600 entries oldest first: the screen keeps /r/600 … /r/101 and reports 600', async () => {
  host(journal(600))
  const r = await fetchJournal('default', false)
  assert.equal(asked[0], '/__admin/requests')
  assert.equal(r.mock, false)
  assert.equal(r.total, 600)
  assert.equal(r.entries.length, 500)
  assert.equal(r.entries[0].url, '/r/600')
  assert.equal(r.entries[499].url, '/r/101')
  assert.ok(!r.entries.some((e) => e.url === '/r/100'))
})

test('the unmatched filter keeps the newest 500 the same way', async () => {
  host(journal(600))
  const r = await fetchJournal('default', true)
  assert.equal(asked[0], '/__admin/requests?unmatched=true')
  assert.equal(r.total, 600)
  assert.deepEqual([r.entries[0].url, r.entries[499].url], ['/r/600', '/r/101'])
})

test('a host listing newest first gives the same 500', async () => {
  host(journal(600).reverse())
  const r = await fetchJournal('default', false)
  assert.deepEqual([r.entries[0].url, r.entries[499].url, r.entries.length], ['/r/600', '/r/101', 500])
})

test('the dashboard panel takes its eight from this order: the newest eight', async () => {
  host(journal(600))
  const r = await fetchJournal('default', false)
  // dashboard.tsx: `(journal.data?.entries ?? []).slice(0, 8)`
  assert.deepEqual(r.entries.slice(0, 8).map((e) => e.url), ['/r/600', '/r/599', '/r/598', '/r/597', '/r/596', '/r/595', '/r/594', '/r/593'])
})

test('with no host the sample journal is listed newest first', async () => {
  globalThis.fetch = (async () => { throw new TypeError('no host') }) as typeof fetch
  const r = await fetchJournal('default', false)
  assert.equal(r.mock, true)
  assert.ok(r.entries.length > 1)
  for (let i = 1; i < r.entries.length; i++) assert.ok(Date.parse(r.entries[i - 1].loggedDate!) >= Date.parse(r.entries[i].loggedDate!))
})

// Fail-closed, for the call sites nobody has written yet: in api.ts the journal cap is applied only
// through `newestFirst`. A new path that cuts the list some other way fails here, even before a
// behaviour test exists for it.
test('every use of JOURNAL_CAP in api.ts is the cap of newestFirst', async () => {
  const src = await readFile(new URL('../src/lib/api.ts', import.meta.url), 'utf8')
  const uses = [...src.matchAll(/JOURNAL_CAP/g)].length
  const declared = [...src.matchAll(/const JOURNAL_CAP\s*=/g)].length
  const throughOrder = [...src.matchAll(/newestFirst\(\s*\w+\s*,\s*JOURNAL_CAP\s*\)/g)].length
  assert.equal(declared, 1)
  assert.ok(throughOrder > 0, 'no journal cut goes through newestFirst')
  assert.equal(uses, declared + throughOrder, 'JOURNAL_CAP is used somewhere other than as the cap of newestFirst')
})
