// Runs src/worker.ts's activate(orca) over a mock host, with fetch stubbed by a synthetic
// /api/snapshot answer so no server is needed. The built-in local source is read from an empty
// ORCA_USER_DATA_PATH (Orca has not run an orchestration there yet), so no database is needed either.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const SNAPSHOT = {
  generated_at: '2026-11-29 10:00:00',
  runs: [{ id: 'run_a', objective: 'Synthetic run', active_workers: 1, pending_gates: 0, task_counts: { dispatched: 1 } }],
  run: { id: 'run_a', objective: 'Synthetic run', active_workers: 1, pending_gates: 0, task_counts: { dispatched: 1 } },
  tasks: [{ id: 'task_1', parent_id: null, title: 'Build it', status: 'dispatched', deps: [] }],
  dispatches: [{ id: 'ctx_1', task_id: 'task_1', status: 'dispatched', presence: 'working', agent: 'claude' }],
  gates: [],
  messages: [{ sequence: 3, type: 'status', subject: 'hello', body: 'SECRET BODY', from: { kind: 'dispatch', id: 'ctx_1' }, to: { kind: 'coordinator', id: 'run_a' }, created_at: '2026-11-29 10:00:00' }]
}

test('answers board.snapshot per board source from the Board sources setting and drops message bodies', async () => {
  const seen: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url))
    return new Response(JSON.stringify(SNAPSHOT), { status: 200 })
  }) as typeof fetch
  try {
    const host = mockHost({ settings: { sources: 'Mock = http://127.0.0.1:8519' } })
    const worker = await mountWorker(main, { host })
    const overview = await worker.request('board.snapshot', { run: 's1~run_a' })
    assert.equal(overview.sources[0].label, 'Mock')
    assert.equal(overview.sources[0].snapshot.ok, true)
    assert.equal(seen[0], 'http://127.0.0.1:8519/api/snapshot?run=run_a&messages=12')
    assert.equal(JSON.stringify(overview).includes('SECRET BODY'), false)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    globalThis.fetch = realFetch
  }
})

test('relays board.get for the full board and refuses paths off the allowlist', async () => {
  const seen: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url))
    return new Response('{"ok": true}', { status: 200 })
  }) as typeof fetch
  try {
    const host = mockHost({ settings: { sources: 'Mock = http://127.0.0.1:8519' } })
    const worker = await mountWorker(main, { host })
    const sources = await worker.request('board.sources', {})
    assert.deepEqual(sources.sources.map((s) => s.address), ['http://127.0.0.1:8519'])
    const answer = await worker.request('board.get', { path: '/api/health', query: {}, source: 's1' })
    assert.equal(answer.status, 200)
    assert.equal(answer.text, '{"ok": true}')
    await assert.rejects(worker.request('board.get', { path: '/vendor/d3.min.js' }))
    await assert.rejects(worker.request('board.get', { path: '/api/health', baseUrl: 'http://example.com' }))
    await assert.rejects(worker.request('board.get', { path: '/api/health', baseUrl: 'https://board.example.ts.net/path' }))
    assert.deepEqual(seen, ['http://127.0.0.1:8519/api/health'])
    await worker.deactivate()
  } finally {
    globalThis.fetch = realFetch
  }
})

test('by default This desktop is the built-in local source: no server, and "no runs yet" before any orchestration', async () => {
  const saved = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), 'orca-board-userdata-'))
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => assert.fail('the local source went to the network')) as typeof fetch
  try {
    const host = mockHost({})
    const worker = await mountWorker(main, { host })
    const sources = await worker.request('board.sources', {})
    assert.deepEqual(sources.sources.map((s) => [s.label, s.address]), [['This desktop', 'local']])
    const snap = await worker.request('board.get', { path: '/api/snapshot', query: { run: 'active', messages: '0' }, source: 's1' })
    assert.equal(snap.status, 200)
    assert.deepEqual(JSON.parse(snap.text).runs, [])
    const health = await worker.request('board.get', { path: '/api/health', query: {}, source: 's1' })
    assert.equal(JSON.parse(health.text).db_exists, false)
    const overview = await worker.request('board.snapshot', { run: 'active' })
    assert.equal(overview.sources[0].snapshot.ok, true)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    globalThis.fetch = realFetch
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
  }
})

test('an existing Board sources setting with the old http default is kept as it is', async () => {
  const host = mockHost({ settings: { sources: 'This desktop = http://127.0.0.1:8510' } })
  const worker = await mountWorker(main, { host })
  const sources = await worker.request('board.sources', {})
  assert.deepEqual(sources.sources.map((s) => [s.label, s.address]), [['This desktop', 'http://127.0.0.1:8510']])
  assert.equal(sources.localAvailable, true, 'so the setup card may offer This desktop = local')
  await worker.deactivate()
})

test('without node:sqlite (an older Orca) local falls back to a board server at http://127.0.0.1:8510', async () => {
  const saved = main.deps.support
  main.deps.support = () => ({ sqlite: null, reason: 'node:sqlite is not available in this Orca\'s worker runtime (stub)' })
  const seen: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => (seen.push(String(url)), new Response('{"ok": true}', { status: 200 }))) as typeof fetch
  try {
    const host = mockHost({})
    const worker = await mountWorker(main, { host })
    const sources = await worker.request('board.sources', {})
    assert.equal(sources.sources[0].address, 'http://127.0.0.1:8510')
    assert.equal(sources.localAvailable, false, 'the setup card does not offer local')
    assert.equal((sources.sources[0] as { fallback?: string }).fallback, "node:sqlite is not available in this Orca's worker runtime (stub)")
    await worker.request('board.get', { path: '/api/health', query: {}, source: 's1' })
    assert.deepEqual(seen, ['http://127.0.0.1:8510/api/health'])
    await worker.deactivate()
  } finally {
    main.deps.support = saved
    globalThis.fetch = realFetch
  }
})
