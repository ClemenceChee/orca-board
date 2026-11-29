// Plain Node tests for the parts that need no Orca runtime: node --test test/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectKeys, lineage, statusTone } from '../src/lineage.ts'
import { safeBaseUrl, sseEventNames, toSnapshot } from '../src/worker.ts'

const raw = {
  generated_at: 't',
  runs: [{ id: 'run_a', objective: 'Synthetic run' }],
  run: { id: 'run_a', objective: 'Synthetic run', task_counts: { completed: 1, dispatched: 1 }, active_workers: 2, pending_gates: 1 },
  tasks: [
    { id: 't1', parent_id: null, title: 'Parent', status: 'dispatched', deps: [] },
    { id: 't2', parent_id: 't1', display_name: 'Child', status: 'completed', deps: ['t1'] }
  ],
  dispatches: [
    { id: 'c1', task_id: 't1', status: 'dispatched', agent: 'claude', presence: 'working' },
    { id: 'c2', task_id: 't1', status: 'completed', creator_dispatch_id: 'c1', agent: 'codex' }
  ],
  gates: [{ id: 'g1', task_id: 't1', question: 'Go?', status: 'pending' }, { id: 'g2', task_id: null, question: 'Run gate', status: 'resolved', resolution: 'yes' }],
  messages: Array.from({ length: 20 }, (_, i) => ({ sequence: i + 1, type: 'status', subject: `s${i + 1}`, body: 'BODY', from: { kind: 'coordinator' }, to: { kind: 'dispatch', id: 'c1' } }))
}

test('toSnapshot keeps the last 12 messages and no bodies', () => {
  const s = toSnapshot('http://127.0.0.1:8510', raw)
  assert.equal(s.ok, true)
  if (!s.ok) return
  assert.equal(s.messages.length, 12)
  assert.equal(s.messages[0].seq, 9)
  assert.equal(s.messages[11].to, 'c1')
  assert.equal(JSON.stringify(s).includes('BODY'), false)
  assert.equal(s.tasks[1].title, 'Child')
})

test('lineage nests subtasks, sub-workers and gates under the coordinator', () => {
  const s = toSnapshot('x', raw)
  if (!s.ok) throw new Error('not ok')
  const [root] = lineage(s)
  assert.equal(root.key, 'run:run_a')
  assert.deepEqual(root.children!.map((c) => c.key), ['gate:g2', 'task:t1'])
  const t1 = root.children![1]
  assert.deepEqual(t1.children!.map((c) => c.key), ['dispatch:c1', 'gate:g1', 'task:t2'])
  assert.deepEqual(t1.children![0].children!.map((c) => c.key), ['dispatch:c2'])
  assert.deepEqual(collectKeys([root]), ['run:run_a', 'task:t1', 'dispatch:c1'])
})

test('lineage of a run-less snapshot is empty; tones map statuses', () => {
  const s = toSnapshot('x', { runs: [], run: null })
  if (!s.ok) throw new Error('not ok')
  assert.deepEqual(lineage(s), [])
  assert.equal(statusTone('completed'), 'success')
  assert.equal(statusTone('failed'), 'danger')
  assert.equal(statusTone('weird'), 'neutral')
})

test('sseEventNames splits blocks, skips pings and keeps the partial tail', () => {
  const { names, rest } = sseEventNames('event: hello\ndata: {}\n\n: ping\n\nevent: task\ndata: {}\n\nevent: mess')
  assert.deepEqual(names, ['hello', 'task'])
  assert.equal(rest, 'event: mess')
})

test('safeBaseUrl only allows loopback http', () => {
  assert.equal(safeBaseUrl('http://127.0.0.1:8519/'), 'http://127.0.0.1:8519')
  assert.equal(safeBaseUrl('http://example.com:8510'), 'http://127.0.0.1:8510')
  assert.equal(safeBaseUrl('file:///etc/passwd'), 'http://127.0.0.1:8510')
  assert.equal(safeBaseUrl(undefined), 'http://127.0.0.1:8510')
})
