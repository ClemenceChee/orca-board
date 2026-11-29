// Runs src/worker.ts's activate(orca) over a mock host, with fetch stubbed by a synthetic
// /api/snapshot answer so no server is needed.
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
