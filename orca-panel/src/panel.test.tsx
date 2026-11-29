// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const snap = {
  ok: true,
  baseUrl: 'http://127.0.0.1:8519',
  generatedAt: '2026-11-29 10:00:00',
  runs: [{ id: 'run_a', objective: 'Synthetic run', activeWorkers: 1, pendingGates: 1, lastActivity: null }],
  run: { id: 'run_a', objective: 'Synthetic run', activeWorkers: 1, pendingGates: 1, lastActivity: null, taskCounts: { dispatched: 1 } },
  tasks: [{ id: 'task_1', parentId: null, title: 'Build it', status: 'dispatched', deps: [] }],
  dispatches: [{ id: 'ctx_1', taskId: 'task_1', status: 'dispatched', state: 'ready', presence: 'working', agent: 'claude', creatorDispatchId: null, lastError: null }],
  gates: [{ id: 'gate_1', taskId: 'task_1', question: 'Ship it?', status: 'pending', resolution: null }],
  messages: [{ seq: 3, type: 'status', subject: 'hello', from: 'ctx_1', to: 'coordinator', at: '' }]
}

test('draws the run, its lineage and messages, and re-reads on board.changed', async () => {
  let reads = 0
  const host = mockHost({
    requests: {
      'board.snapshot': () => (reads++, snap),
      'board.watch': ({ run }) => ({ watching: run })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Synthetic run' }))
  assert.ok(view.find({ text: '1 gate open' }))
  await view.post('board.changed', { run: 'active' })
  assert.equal(reads >= 2, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows the error state when the server is down', async () => {
  const host = mockHost({
    requests: {
      'board.snapshot': () => ({ ok: false, baseUrl: 'http://127.0.0.1:9', error: 'board server not reachable' }),
      'board.watch': ({ run }) => ({ watching: run })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Retry' }))
  await view.unmount()
})
