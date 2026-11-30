// Plain Node tests of the board page's logic block (orca_board/static/index.html, between the
// board-logic markers): focus on active work, run times and health flags, without a DOM or d3.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('../../orca_board/static/index.html', import.meta.url), 'utf8')
const block = /\/\/ board-logic:begin\n([\s\S]*?)\/\/ board-logic:end/.exec(html)
if (!block) throw new Error('board-logic markers not found in index.html')
const NAMES = ['COORD', 'isRunning', 'parseT', 'fmtDur', 'fmtShort', 'liveSeconds', 'effectiveParents', 'isDone', 'focusPlan',
  'titlePattern', 'percentile', 'workerSpan', 'taskSpan', 'healthFlags', 'healthConfig', 'DEFAULT_THRESHOLDS',
  'runState', 'sortRuns', 'RUN_STATES', 'STALE_AFTER_S', 'ABANDONED_AFTER_S', 'supersededBy', 'isLegacyRun', 'RAIL_FOLDED']
const ctx = vm.createContext({ Map, Set, Math, Date, JSON, String, Object, Array, Number, isFinite, isNaN })
vm.runInContext(block[1] + '\nthis.L = {' + NAMES.join(', ') + '};', ctx)
const L = (ctx as any).L
/** Values made in the vm are other-realm objects: compare them as plain JSON (sets sorted, maps as objects). */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof (ctx as any).Set || x instanceof Set ? [...x].sort()
  : x instanceof (ctx as any).Map || x instanceof Map ? Object.fromEntries(x) : x)))

const T0 = Date.parse('2026-11-29T10:00:00Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString().replace('T', ' ').slice(0, 19)
const now = (s: number) => T0 + s * 1000
const iso = (s: number) => new Date(T0 + s * 1000).toISOString()

// coordinator ─ A(done) ─ A1(done), A2(done)
//             ├ B(done)
//             ├ C(running) ─ C1(done), C2(done), C3(failed)
//             └ D(done) ─ D1(running)
const ids = ['A', 'A1', 'A2', 'B', 'C', 'C1', 'C2', 'C3', 'D', 'D1']
const parentOf = new Map<string, string | null>([['A', null], ['A1', 'A'], ['A2', 'A'], ['B', null], ['C', null],
  ['C1', 'C'], ['C2', 'C'], ['C3', 'C'], ['D', null], ['D1', 'D']])
const done = new Set(['A', 'A1', 'A2', 'B', 'C1', 'C2', 'D'])

test('show done (focus off): nothing is folded or dimmed', () => {
  assert.deepEqual(plain(L.focusPlan(ids, parentOf, done, false, new Set())), { hidden: [], dim: [], chips: [], memberOf: {} })
})

test('focus on: each parent\'s finished subtrees fold into one chip; active and failed stay', () => {
  const p = plain(L.focusPlan(ids, parentOf, done, true, new Set()))
  assert.deepEqual(p.chips.map((c: any) => [c.id, c.members.sort(), c.expanded]), [
    ['chip:__coord', ['A', 'A1', 'A2', 'B'], false],
    ['chip:C', ['C1', 'C2'], false]])
  assert.deepEqual(p.hidden, ['A', 'A1', 'A2', 'B', 'C1', 'C2'])
  assert.equal(p.memberOf.A1, 'chip:__coord')
  assert.ok(!p.hidden.includes('C3') && !p.dim.includes('C3'), 'a failed task is never hidden or dimmed')
  assert.ok(!p.hidden.includes('C') && !p.hidden.includes('D1'), 'active work stays')
})

test('focus on: a done task above active work keeps the path, dimmed', () => {
  const p = plain(L.focusPlan(ids, parentOf, done, true, new Set()))
  assert.ok(!p.hidden.includes('D'))
  assert.ok(p.dim.includes('D'))
})

test('focus on: a single finished task still folds into a chip', () => {
  const p = plain(L.focusPlan(['X', 'Y'], new Map([['X', null], ['Y', null]]), new Set(['X']), true, new Set()))
  assert.deepEqual(p.chips.map((c: any) => [c.id, c.members]), [['chip:__coord', ['X']]])
  assert.deepEqual(p.hidden, ['X'])
})

test('an opened chip shows its tasks dimmed and folds the finished subtrees inside it', () => {
  const p = plain(L.focusPlan(ids, parentOf, done, true, new Set(['chip:__coord'])))
  assert.deepEqual(p.chips.map((c: any) => [c.id, c.expanded]), [['chip:__coord', true], ['chip:A', false], ['chip:C', false]])
  assert.deepEqual(p.hidden, ['A1', 'A2', 'C1', 'C2'])
  assert.equal(p.memberOf.A1, 'chip:A')
  assert.ok(p.dim.includes('A') && p.dim.includes('B'))
})

test('a run with nothing finished has no chips', () => {
  const p = plain(L.focusPlan(['X'], new Map([['X', null]]), new Set(), true, new Set()))
  assert.deepEqual(p, { hidden: [], dim: [], chips: [], memberOf: {} })
})

test('isDone: completed with no live worker; failed is never done', () => {
  assert.equal(L.isDone({ status: 'completed' }, []), true)
  assert.equal(L.isDone({ status: 'completed' }, [{ state: 'ready' }]), false)
  assert.equal(L.isDone({ status: 'failed' }, []), false)
  assert.equal(L.isDone({ status: 'dispatched' }, []), false)
})

test('effectiveParents: parent_id, else the task of the spawning worker; cycles cut', () => {
  const tasks = [{ id: 'a' }, { id: 'b', parent_id: 'a' }, { id: 'c' }, { id: 'x', parent_id: 'y' }, { id: 'y', parent_id: 'x' }]
  const ds = [{ id: 'd1', task_id: 'a' }, { id: 'd3', task_id: 'c', creator_dispatch_id: 'd1' }]
  const r = L.effectiveParents(tasks, ds, new Map([['a', [ds[0]]], ['c', [ds[1]]]]))
  assert.equal(r.parentOf.get('b'), 'a')
  assert.equal(r.parentOf.get('c'), 'a')
  assert.deepEqual(plain(r.spawned), ['c'])
  assert.ok(r.parentOf.get('x') === null || r.parentOf.get('y') === null)
})

test('live run time: only for a live worker, from dispatched_at (else created_at) to the board clock', () => {
  assert.equal(L.liveSeconds({ state: 'ready', dispatched_at: at(0) }, now(720)), 720)
  assert.equal(L.liveSeconds({ state: 'starting', created_at: at(10) }, now(70)), 60)
  assert.equal(L.liveSeconds({ state: 'succeeded', presence: 'working', dispatched_at: at(0) }, now(70)), null, 'settled, stale presence')
  assert.equal(L.liveSeconds({ state: 'failed', dispatched_at: at(0) }, now(70)), null)
  // Replay passes the scrubber time as the clock: the same worker reads shorter earlier in the run.
  assert.equal(L.liveSeconds({ state: 'ready', dispatched_at: at(0) }, now(30)), 30)
})

test('short run times for cards', () => {
  assert.deepEqual(plain([45, 720, 3599, 3 * 3600 + 5 * 60 + 9, 50 * 3600].map((s) => L.fmtShort(s))), ['45s', '12m', '59m', '3h 05m', '2d 2h'])
  assert.equal(L.fmtShort(null), '')
})

test('"Show done" is remembered per viewer, and storage that throws is survived', () => {
  const read = /function readShowDone\(\)[^\n]*/.exec(html)![0]
  const write = /function writeShowDone\(on\)[^\n]*/.exec(html)![0]
  const key = /const SHOW_DONE_KEY = '([^']+)'/.exec(html)![1]
  const run = (storage: any) => {
    const c = vm.createContext({ window: { localStorage: storage } })
    vm.runInContext(`const SHOW_DONE_KEY = '${key}';\n${read}\n${write}\nthis.r = readShowDone; this.w = writeShowDone;`, c)
    return c as any
  }
  const store = new Map<string, string>()
  const ok = run({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
  assert.equal(ok.r(), false, 'off by default')
  ok.w(true)
  assert.equal(ok.r(), true)
  ok.w(false)
  assert.equal(ok.r(), false)
  const refused = run({ getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('SecurityError') } })
  assert.equal(refused.r(), false)
  assert.doesNotThrow(() => refused.w(true))
})

// ------------------------------------------------------------ run times
test('titlePattern matches the server (tests/title_patterns.json)', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../tests/title_patterns.json', import.meta.url), 'utf8'))
  for (const [input, want] of vectors) assert.equal(L.titlePattern(input), want, JSON.stringify(input))
})

test('percentile is nearest rank, like /api/profiles', () => {
  assert.equal(L.percentile([540, 1440, 1795], 50), 1440)
  assert.equal(L.percentile([540, 1440, 1795], 95), 1795)
  assert.equal(L.percentile([540, 1795], 50), 540)
  assert.equal(L.percentile([5, 1, 4, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 95), 19)
  assert.equal(L.percentile([], 95), null)
  assert.equal(L.percentile([null, 3], 50), 3)
})

test('workerSpan: live, done (completed_at, both timestamp formats), settled without completed_at', () => {
  const live = L.workerSpan({ state: 'ready', dispatched_at: at(0), created_at: at(-5) }, now(90))
  assert.deepEqual(plain(live), { start: T0, end: null, live: true, run_s: 90 })
  const done = L.workerSpan({ state: 'succeeded', dispatched_at: at(0), completed_at: iso(300), updated_at: iso(301) }, now(900))
  assert.equal(done.run_s, 300)
  assert.equal(done.live, false)
  // A dispatch that never got dispatched_at counts from created_at; one that settled with no completed_at ends at its last update.
  const settled = L.workerSpan({ state: 'failed', created_at: at(10), updated_at: iso(70) }, now(900))
  assert.equal(settled.run_s, 60)
  // Orca keeps presence 'working' after a dispatch settles: that is not live.
  assert.equal(L.workerSpan({ state: 'succeeded', presence: 'working', dispatched_at: at(0), completed_at: iso(5) }, now(99)).live, false)
})

test('taskSpan: running ticks, done is final, pending waits, waiting again after a failed worker', () => {
  const t = { id: 't', status: 'dispatched', created_at: at(0) }
  const running = L.taskSpan(t, [{ state: 'ready', dispatched_at: at(60) }], [], now(360))
  assert.equal(running.phase, 'running')
  assert.equal(running.run_s, 300)
  assert.equal(running.wait_s, 60)
  assert.equal(L.taskSpan(t, [{ state: 'ready', dispatched_at: at(60) }], [], now(420)).run_s, 360)

  const done = L.taskSpan({ ...t, status: 'completed', completed_at: iso(500) },
    [{ state: 'failed', dispatched_at: at(60), completed_at: iso(100) }, { state: 'succeeded', dispatched_at: at(120), completed_at: iso(500) }], [], now(9999))
  assert.equal(done.phase, 'done')
  assert.equal(done.run_s, 440)  // first worker's dispatch to completion, retries included
  assert.equal(done.waiting_s, null)

  const pending = L.taskSpan({ id: 'p', status: 'pending', created_at: at(0) }, [], [], now(125))
  assert.equal(pending.phase, 'waiting')
  assert.equal(pending.waiting_s, 125)
  assert.equal(pending.run_s, null)

  const again = L.taskSpan({ id: 'r', status: 'ready', created_at: at(0) }, [{ state: 'failed', dispatched_at: at(10), completed_at: iso(40) }], [], now(100))
  assert.equal(again.phase, 'waiting')
  assert.equal(again.waiting_s, 60)  // since its worker ended
  assert.equal(again.run_s, 30)
})

test('taskSpan adds up time on gates, open ones up to now', () => {
  const sp = L.taskSpan({ id: 't', status: 'dispatched', created_at: at(0) }, [{ state: 'ready', dispatched_at: at(0) }],
    [{ status: 'resolved', created_at: at(10), resolved_at: iso(70) }, { status: 'pending', created_at: at(100) }], now(130))
  assert.equal(sp.gate_s, 90)
  assert.equal(sp.gates_open, 1)
  assert.equal(L.taskSpan({ id: 'x', status: 'pending', created_at: at(0) }, [], [], now(5)).gate_s, null)
})

// ------------------------------------------------------------ health
const base = (over: any = {}) => ({
  tasks: [{ id: 't1', title: 'Index the docs 3', status: 'dispatched', created_at: at(0) }],
  dispatches: [], gates: [], messages: [], parentOf: new Map([['t1', null]]), now: now(0), profile: null, ...over
})
const kinds = (flags: any[]) => plain(flags.map((f) => f.kind).sort())

test('health with no profile uses the defaults', () => {
  const c = plain(L.healthConfig(null))
  assert.deepEqual(c.th, plain(L.DEFAULT_THRESHOLDS))
  assert.deepEqual(c.base, { agent: {}, pattern: {} })
})

test('stalled: fires after the limit without a sign of life, not with a recent message or a prompt', () => {
  const d = { id: 'd1', task_id: 't1', state: 'ready', presence: 'working', dispatched_at: at(0), updated_at: iso(0) }
  const fired = L.healthFlags(base({ dispatches: [d], now: now(301) }))
  assert.deepEqual(kinds(fired), ['stalled'])
  assert.equal(fired[0].target, 't1')
  assert.equal(fired[0].numbers.quiet_s, 301)
  assert.match(fired[0].reason, /5m 01s; the limit is 5m 00s \(default\)/)
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [d], now: now(299) }))), [])
  const msg = { from: { kind: 'dispatch', id: 'd1' }, created_at: at(200) }
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [d], messages: [msg], now: now(400) }))), [])
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [{ ...d, presence_at: at(250) }], now: now(400) }))), [])
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [{ ...d, presence: 'prompt' }], now: now(900) }))), [])
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [{ ...d, state: 'succeeded', completed_at: iso(5) }], now: now(900) }))), [])
  // The board server's threshold wins, and its source is named.
  const p = { thresholds: { stalled_s: 90 }, derived_from: { stalled_s: 'heartbeats' } }
  const f = L.healthFlags(base({ dispatches: [d], now: now(100), profile: p }))
  assert.deepEqual(kinds(f), ['stalled'])
  assert.match(f[0].reason, /heartbeats/)
})

test('long-running: above the P95 of the same title pattern, else the same agent; needs enough samples', () => {
  const d = { id: 'd1', task_id: 't1', state: 'ready', presence: 'working', agent: 'claude', dispatched_at: at(0), updated_at: iso(0) }
  const prof = (pattern: any, agent: any) => ({ baselines: { pattern, agent } })
  // A heartbeat 10 s before `now`, so the worker is not stalled.
  const run = (p: any, s = 1000) => L.healthFlags(base({ dispatches: [d], messages: [{ from: { kind: 'dispatch', id: 'd1' }, created_at: at(s - 10) }], now: now(s), profile: p }))
  const byPattern = run(prof({ 'index the docs #': { samples: 6, p95_s: 600 } }, { claude: { samples: 50, p95_s: 5000 } }))
  assert.deepEqual(kinds(byPattern), ['long'])
  assert.equal(byPattern[0].numbers.compared_with, 'title pattern')
  assert.match(byPattern[0].reason, /95% of the 6 finished "index the docs #" workers/)
  // Too few samples for the pattern: the agent's baseline is used instead (and is not exceeded here).
  assert.deepEqual(kinds(run(prof({ 'index the docs #': { samples: 4, p95_s: 600 } }, { claude: { samples: 50, p95_s: 5000 } }))), [])
  const byAgent = run(prof({}, { claude: { samples: 5, p95_s: 900 } }))
  assert.deepEqual(kinds(byAgent), ['long'])
  assert.equal(byAgent[0].numbers.compared_with, 'agent')
  assert.deepEqual(kinds(run(prof({}, { claude: { samples: 4, p95_s: 900 } }))), [])
  assert.deepEqual(kinds(run(prof({}, { claude: { samples: 50, p95_s: 900 } }), 899)), [])
})

test('retry storm: at the limit of retries, not below it', () => {
  const ds = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'd' + i, task_id: 't1', state: 'failed', dispatched_at: at(i), completed_at: iso(i) }))
  const f = L.healthFlags(base({ dispatches: ds(4), now: now(10) }))
  assert.deepEqual(kinds(f), ['retries'])
  assert.equal(f[0].numbers.retries, 3)
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: ds(3), now: now(10) }))), [])
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: ds(3), now: now(10), profile: { thresholds: { retry_storm: 2 } } }))), ['retries'])
})

test('fan-out: more children than the limit under one parent; depth above the limit', () => {
  const tasks = [{ id: 'p', status: 'dispatched' }, ...Array.from({ length: 13 }, (_, i) => ({ id: 'c' + i, status: 'pending' }))]
  const parentOf = new Map<string, string | null>([['p', null], ...tasks.slice(1).map((t) => [t.id, 'p'] as [string, string])])
  const f = L.healthFlags(base({ tasks, parentOf }))
  assert.deepEqual(kinds(f), ['fanout'])
  assert.equal(f[0].target, 'p')
  assert.equal(f[0].numbers.children, 13)
  assert.deepEqual(kinds(L.healthFlags(base({ tasks: tasks.slice(0, 13), parentOf }))), [])
  const hist = { thresholds: { fanout_children: 20 }, derived_from: { fanout_children: 'history' }, history: { earlier_runs: 7 } }
  assert.deepEqual(kinds(L.healthFlags(base({ tasks, parentOf, profile: hist }))), [])
  const deep = { id: 'd1', task_id: 't1', state: 'succeeded', depth: 4, dispatched_at: at(0), completed_at: iso(1) }
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [deep], now: now(5) }))), [])  // only live workers
  const deepLive = { ...deep, state: 'ready', completed_at: null, presence: 'resting' }
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [deepLive], now: now(5) }))), ['fanout'])
  assert.deepEqual(kinds(L.healthFlags(base({ dispatches: [{ ...deepLive, depth: 3 }], now: now(5) }))), [])
})

test('gate waiting: a pending gate open longer than the limit, on its task or the coordinator', () => {
  const g = { id: 'g1', task_id: 't1', status: 'pending', question: 'Merge?', created_at: at(0) }
  const f = L.healthFlags(base({ gates: [g], now: now(601) }))
  assert.deepEqual(kinds(f), ['gate'])
  assert.equal(f[0].target, 't1')
  assert.match(f[0].reason, /^Waiting on you: the decision gate "Merge\?" has been open for 10m 01s/)
  assert.deepEqual(kinds(L.healthFlags(base({ gates: [g], now: now(599) }))), [])
  assert.deepEqual(kinds(L.healthFlags(base({ gates: [{ ...g, status: 'resolved', resolved_at: at(5) }], now: now(9999) }))), [])
  assert.equal(L.healthFlags(base({ gates: [{ ...g, task_id: null }], now: now(700) }))[0].target, L.COORD)
})

test('flags come most urgent first', () => {
  const d = { id: 'd1', task_id: 't1', state: 'ready', presence: 'working', dispatched_at: at(0), updated_at: iso(0) }
  const ds = [d, ...Array.from({ length: 3 }, (_, i) => ({ id: 'x' + i, task_id: 't1', state: 'failed', dispatched_at: at(i), completed_at: iso(i) }))]
  const g = { id: 'g1', task_id: 't1', status: 'pending', created_at: at(0) }
  assert.deepEqual(plain(L.healthFlags(base({ dispatches: ds, gates: [g], now: now(1000) })).map((f: any) => f.kind)), ['stalled', 'gate', 'retries'])
})

// ------------------------------------------------------------ run rail: where each run stands
const run = (id: string, o: Record<string, unknown>) => ({ id, task_counts: {}, active_workers: 0, pending_gates: 0, ...o })

test('runState: gate beats everything, then live workers, then all-completed is done', () => {
  const t = now(100)
  assert.equal(L.runState(run('a', { pending_gates: 1, active_workers: 2, last_activity: at(-30 * 86400) }), t).state, 'gate')
  assert.equal(L.runState(run('b', { active_workers: 1, task_counts: { failed: 1 }, last_activity: at(0) }), t).state, 'running')
  assert.equal(L.runState(run('c', { task_counts: { completed: 4 }, last_activity: at(0) }), t).state, 'done')
})

test('runState: quiet runs with open work are idle, then stale past STALE_AFTER_S; failures need attention until then', () => {
  const S = L.STALE_AFTER_S
  const open = { task_counts: { completed: 1, pending: 2 } }
  assert.equal(L.runState(run('i', { ...open, last_activity: at(0) }), now(60)).state, 'idle')
  assert.equal(L.runState(run('s', { ...open, last_activity: at(0) }), now(S + 1)).state, 'stale')
  assert.equal(L.runState(run('s', { ...open, last_activity: at(0) }), now(L.ABANDONED_AFTER_S + 1)).state, 'abandoned')
  const failed = { task_counts: { completed: 1, failed: 1 }, last_activity: at(0) }
  const st = L.runState(run('f', failed), now(60))
  assert.deepEqual([st.state, st.failed, st.quiet_s], ['attention', 1, 60])
  assert.equal(L.runState(run('f', failed), now(S + 1)).state, 'stale')
  assert.equal(L.runState(run('f', failed), now(L.ABANDONED_AFTER_S + 1)).state, 'abandoned')
  assert.equal(L.runState(run('e', {}), now(0)).state, 'abandoned', 'no tasks and no timestamp: nothing to wait for')
  assert.equal(L.runState(run('e', { created_at: at(0) }), now(60)).state, 'idle', 'a fresh empty run is idle')
})

test('sortRuns: state order first, most recent activity next', () => {
  const t = now(1000)
  const rows = [
    run('done', { task_counts: { completed: 1 }, last_activity: at(999) }),
    run('idle-old', { task_counts: { pending: 1 }, last_activity: at(100) }),
    run('gate', { pending_gates: 1, last_activity: at(0) }),
    run('idle-new', { task_counts: { pending: 1 }, last_activity: at(900) }),
    run('live', { active_workers: 1, last_activity: at(500) }),
    run('old', { task_counts: { pending: 1 }, last_activity: at(-L.ABANDONED_AFTER_S) }),
    run('stale', { task_counts: { pending: 1 }, last_activity: at(-L.STALE_AFTER_S) }),
  ]
  assert.deepEqual(L.sortRuns(rows, t).map((x: any) => x.r.id), ['gate', 'live', 'idle-new', 'idle-old', 'stale', 'old', 'done'])
})

// ------------------------------------------------------------ run rail: ended runs
const wave = (id: string, created: number, handles: string[], o: Record<string, unknown> = {}) =>
  run(id, { objective: 'shellOS ' + id, coordinator_handles: handles, created_at: at(created), last_activity: at(created + 60),
    task_counts: { completed: 2, ready: 1, failed: 1 }, ...o })
const TERM = 'term_0a0b0c0d-0000-4000-8000-000000000001'

test('supersededBy: a later run with a shared term_ handle supersedes the earlier ones, newest named', () => {
  const rows = [wave('w0', 0, [TERM]), wave('w1', 100, [TERM]), wave('w5', 500, ['term_other', TERM]), wave('x', 50, ['term_x'])]
  const sup = L.supersededBy(rows)
  assert.deepEqual([...sup.keys()].sort(), ['w0', 'w1'])
  assert.equal(sup.get('w0').id, 'w5')
  assert.equal(sup.get('w1').id, 'w5')
  const st = L.runState(rows[0], now(600), sup)
  assert.deepEqual([st.state, st.open, st.superseded_by.id, st.closed], ['ended', 2, 'w5', false])
  assert.equal(L.runState(rows[2], now(600), sup).state, 'attention', 'the newest run is not superseded')
})

test('supersededBy: a shared orca_session_id: handle counts too; no shared handle, no superseding', () => {
  const rows = [wave('a', 0, ['orca_session_id:s1', 'term_a']), wave('b', 100, ['term_b', 'orca_session_id:s1']),
    wave('c', 200, ['term_c'])]
  assert.deepEqual([...L.supersededBy(rows).keys()], ['a'])
  assert.equal(L.supersededBy([wave('a', 0, []), wave('b', 100, [])]).size, 0, 'no handles: nothing shared')
  assert.equal(L.supersededBy([wave('a', 0, [TERM]), wave('b', 0, [TERM])]).size, 0, 'same created_at: neither is later')
})

test('supersededBy: only within one source', () => {
  const rows = [wave('A~w0', 0, [TERM], { source_id: 'A' }), wave('B~w1', 100, [TERM], { source_id: 'B' }),
    wave('A~w2', 200, [TERM], { source_id: 'A' })]
  const sup = L.supersededBy(rows)
  assert.deepEqual([...sup.keys()], ['A~w0'])
  assert.equal(sup.get('A~w0').id, 'A~w2')
})

test('runState ended: superseded but all completed stays done; live workers or a gate still win', () => {
  const rows = [wave('old', 0, [TERM], { task_counts: { completed: 3 } }), wave('live', 10, [TERM], { active_workers: 1 }),
    wave('gated', 20, [TERM], { pending_gates: 1 }), wave('new', 100, [TERM])]
  const sup = L.supersededBy(rows)
  assert.equal(sup.size, 3)
  assert.deepEqual(rows.map((r) => L.runState(r, now(200), sup).state), ['done', 'running', 'gate', 'attention'])
  assert.equal(L.runState(rows[0], now(200)).state, 'done', 'without sup: nothing is superseded')
})

test('runState ended: coordinator_open false ends a run; null or absent leaves it to the clock', () => {
  const open = { task_counts: { completed: 1, pending: 2 }, last_activity: at(0) }
  const st = L.runState(run('c', { ...open, coordinator_open: false }), now(60))
  assert.deepEqual([st.state, st.open, st.closed, st.superseded_by], ['ended', 2, true, null])
  assert.equal(L.runState(run('c', { ...open, coordinator_open: false, task_counts: { failed: 1 } }), now(60)).state, 'ended',
    'ended comes before attention')
  assert.equal(L.runState(run('n', { ...open, coordinator_open: null }), now(60)).state, 'idle')
  assert.equal(L.runState(run('n', { ...open, coordinator_open: null }), now(L.ABANDONED_AFTER_S + 1)).state, 'abandoned')
  assert.equal(L.runState(run('t', { ...open, coordinator_open: true }), now(L.STALE_AFTER_S + 1)).state, 'stale')
  assert.equal(L.runState(run('c', { ...open, coordinator_open: false, active_workers: 1 }), now(60)).state, 'running')
})

test('runState ended: Orca\'s legacy run, also under a source prefix', () => {
  const legacy = { objective: 'Legacy orchestration state (inspect only)', created_at: at(0) }
  assert.equal(L.isLegacyRun(run('run_legacy_local', legacy)), true)
  assert.equal(L.isLegacyRun(run('A~run_legacy_local', { ...legacy, raw_id: 'run_legacy_local' })), true)
  assert.equal(L.isLegacyRun(run('run_other', legacy)), false)
  const st = L.runState(run('run_legacy_local', legacy), now(60))
  assert.deepEqual([st.state, st.legacy, st.open], ['ended', true, 0])
})

test('rail groups: ended sits between abandoned and done, and folds like them', () => {
  assert.deepEqual(plain(L.RUN_STATES), ['gate', 'attention', 'running', 'idle', 'stale', 'abandoned', 'ended', 'done'])
  assert.deepEqual(plain(L.RAIL_FOLDED), ['abandoned', 'ended', 'done'])
  const t = now(1000)
  const rows = [
    run('done', { task_counts: { completed: 1 }, last_activity: at(999) }),
    run('closed', { task_counts: { pending: 1 }, coordinator_open: false, last_activity: at(990) }),
    run('old', { task_counts: { pending: 1 }, last_activity: at(-L.ABANDONED_AFTER_S) }),
    wave('w0', 0, [TERM]), wave('w5', 500, [TERM], { active_workers: 1 }),
  ]
  assert.deepEqual(L.sortRuns(rows, t).map((x: any) => [x.r.id, x.s.state]),
    [['w5', 'running'], ['old', 'abandoned'], ['closed', 'ended'], ['w0', 'ended'], ['done', 'done']])
})
