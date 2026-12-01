// Plain Node tests for the parts that need no Orca runtime: node --test test/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectKeys, focusFor, lineage, sourceTree, statusTone } from '../../orca-panel/src/lineage.ts'
import { fetchOverview, readSources, splitRun, sseEventNames, toSnapshot } from '../../orca-panel/src/worker.ts'
import { parseSources } from '../../orca-panel/src/relay.ts'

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
  assert.deepEqual(t1.children!.map((c) => c.key), ['dispatch:c1', 'gate:g1', 'done:task:t1'])
  assert.deepEqual(t1.children![2].children!.map((c) => c.key), ['task:t2'])
  assert.deepEqual(t1.children![0].children!.map((c) => c.key), ['done:dispatch:c1'])
  assert.deepEqual(t1.children![0].children![0].children!.map((c) => c.key), ['dispatch:c2'])
  assert.deepEqual(collectKeys([root]), ['run:run_a', 'task:t1', 'dispatch:c1'], '"N done" items start folded')
})

test('a settled worker with Orca\'s leftover presence reads as finished and folds away', () => {
  const s = toSnapshot('x', {
    runs: [{ id: 'run_b', objective: 'Stale presence' }],
    run: { id: 'run_b', objective: 'Stale presence' },
    tasks: [
      { id: 'done1', title: 'Finished', status: 'completed' },
      { id: 'live1', title: 'Running', status: 'dispatched' },
      { id: 'bad1', title: 'Broke', status: 'failed' }
    ],
    dispatches: [
      { id: 'w1', task_id: 'done1', status: 'completed', state: 'succeeded', presence: 'working' },
      { id: 'w2', task_id: 'live1', status: 'dispatched', state: 'ready', presence: 'working' },
      { id: 'w3', task_id: 'live1', status: 'failed', state: 'stopped', presence: 'working' },
      { id: 'w4', task_id: 'bad1', status: 'failed', state: 'failed', presence: 'working' }
    ]
  })
  if (!s.ok) throw new Error('not ok')
  const [root] = lineage(s)
  assert.deepEqual(root.children!.map((c) => c.key), ['task:live1', 'task:bad1', 'done:run:run_b'])
  const done = root.children![2]
  assert.equal(done.label, '1 done')
  assert.equal(done.children![0].children![0].children![0].description, 'completed', 'no "working" on a settled worker')
  const live = root.children![0].children!
  assert.equal(live[0].description, 'dispatched · working', 'a running worker keeps its presence')
  assert.equal(live[1].description, 'failed', 'a failed worker stays in view, without the stale presence')
  assert.deepEqual(collectKeys([root]), ['run:run_b', 'task:live1', 'task:bad1'])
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

test('the worker reads its sources from the "Board sources" setting', async () => {
  const asked: string[] = []
  const orca = (value: unknown) => ({ settings: { get: async (key: string) => (asked.push(key), value) } }) as any
  assert.deepEqual((await readSources(orca('Desktop = http://127.0.0.1:8519\nRemote = https://board.example.ts.net'))).map((s) => s.address),
    ['http://127.0.0.1:8519', 'https://board.example.ts.net'])
  assert.deepEqual(asked, ['sources'])
  assert.deepEqual((await readSources(orca(undefined))).map((s) => [s.label, s.address]), [['This desktop', 'local']], 'unset: the built-in local source')
  assert.deepEqual((await readSources(orca('This desktop = http://127.0.0.1:8510'))).map((s) => [s.label, s.address]), [['This desktop', 'http://127.0.0.1:8510']],
    'the 0.3 default, saved in an existing setting, is kept as it is')
  assert.deepEqual((await readSources(orca(undefined), { available: false, reason: 'no node:sqlite' })).map((s) => [s.label, s.address, s.fallback]),
    [['This desktop', 'http://127.0.0.1:8510', 'no node:sqlite']], 'no node:sqlite: the board server on this desktop')
  const refused = await readSources(orca('Remote = http://10.0.0.5:8510'))
  assert.equal(refused[0].address, null)
  assert.match(refused[0].error!, /Board sources/)
  assert.deepEqual((await readSources({} as any)).map((s) => s.address), ['local'], 'no settings API: the default')
  assert.deepEqual(splitRun('s2~run_x'), { source: 's2', run: 'run_x' })
  assert.deepEqual(splitRun('active'), { source: null, run: 'active' })
})

test('the compact overview fetches each source on its own; a failing source only marks itself', async () => {
  const realFetch = globalThis.fetch
  const seen: string[] = []
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url))
    if (new URL(String(url)).host === 'down.example.ts.net') throw new TypeError('fetch failed')
    return new Response(JSON.stringify(raw), { status: 200 })
  }) as typeof fetch
  try {
    const sources = parseSources('Desktop = http://127.0.0.1:8519\nRemote = https://down.example.ts.net\nBad = http://10.0.0.5')
    const o = await fetchOverview(sources, 's1~run_a')
    assert.deepEqual(o.sources.map((s) => [s.label, s.snapshot.ok]), [['Desktop', true], ['Remote', false], ['Bad', false]])
    assert.equal(seen[0], 'http://127.0.0.1:8519/api/snapshot?run=run_a&messages=12')
    assert.equal(seen[1], 'https://down.example.ts.net/api/snapshot?run=active&messages=12')
    assert.equal(seen.length, 2, 'a refused address is never fetched')
    const remote = o.sources[1].snapshot
    if (remote.ok) throw new Error('expected an error')
    assert.match(remote.error, /not reachable at https:\/\/down\.example\.ts\.net.*Settings → Plugins → Podwatch → Board sources/)
    // one tree item per source, keys kept apart, the failing source labelled unreachable with its address
    const tree = sourceTree(o.sources, { s1: true })
    assert.deepEqual(tree.map((t) => [t.key, t.label, t.description?.split(' · ')[0]]), [
      ['source:s1', 'Desktop', 'live'], ['source:s2', 'Remote', 'unreachable'], ['source:s3', 'Bad', 'unreachable']
    ])
    assert.equal(tree[1].description, 'unreachable · https://down.example.ts.net')
    assert.equal(tree[0].children![0].key, 's1/run:run_a')
    assert.ok(collectKeys(tree).includes('s1/task:t1'))
  } finally {
    globalThis.fetch = realFetch
  }
})

test('a run started from inside a worker hangs under that worker; the started run names where it came from', () => {
  const runs = [
    { id: 'run_p', objective: 'Parent run' },
    { id: 'run_c', objective: 'Theme pass', active_workers: 1, started_by: { run_id: 'run_p', dispatch_id: 'w1', task_id: 't1' } }
  ]
  const parent = toSnapshot('x', {
    runs, run: { id: 'run_p', objective: 'Parent run' },
    tasks: [{ id: 't1', title: 'Frontend', status: 'completed' }],
    dispatches: [{ id: 'w1', task_id: 't1', status: 'completed', state: 'succeeded', terminal_handle: 'term_w1' }]
  })
  if (!parent.ok) throw new Error('not ok')
  const [root] = lineage(parent)
  assert.deepEqual(root.children!.map((c) => c.key), ['task:t1'], 'a finished task whose worker started a run does not fold')
  const w1 = root.children![0].children![0]
  assert.deepEqual(w1.children!.map((c) => [c.key, c.label]), [['subrun:run_c', 'run: Theme pass']])
  assert.deepEqual(focusFor([{ id: 's', label: 'S', address: 'x', snapshot: parent }], 's/subrun:run_c')?.handles, ['term_w1'])

  const child = toSnapshot('x', { runs, run: runs[1], tasks: [], dispatches: [] })
  if (!child.ok) throw new Error('not ok')
  assert.deepEqual(child.run!.startedBy, { run: 'run_p', dispatch: 'w1', task: 't1' })
  const [croot] = lineage(child)
  assert.deepEqual(croot.children!.map((c) => [c.key, c.label]), [['from:run_p', 'started from: Parent run']])
})
