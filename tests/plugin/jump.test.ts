// Plain Node tests of "Show in Orca" in the plugin's worker (src/jump.ts, board.focusAgent in src/worker.ts),
// over a fake Orca host: terminal.focus as it is, the fallback through workspace.list and terminal.list,
// workspace.open, the messages when nothing is found, an Orca without the methods, and the local copy's
// handles first for a run that is also on this desktop. Also the compact panel's request (src/lineage.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canJump, DESKTOP_ONLY, FINISHED, NOT_CONNECTED, pickTerminal, REMOTE_RUNTIME, focusAgent, JumpError, NEEDS_ACCESS, NOT_FOUND, readFocusInput, rowMatch, sameTerminal, samePath, worktreePath, type FocusInput, type JumpHost } from '../../orca-panel/src/jump.ts'
import { focusLog, handleFocus, localHandles, toSnapshot } from '../../orca-panel/src/worker.ts'
import { focusFor, workerLive } from '../../orca-panel/src/lineage.ts'
import type { BoardSource } from '../../orca-panel/src/relay.ts'

const H = 'term_00000000-0000-4000-8000-0000000000b1'
const PATH = '/home/dev/orca/workspaces/widgets/catalogue-api'

type Answer = unknown | ((params: any) => unknown)

/** A fake orca.host: `methods` answers each offered method (a value, a function, or an Error to throw). */
function fakeHost(methods: Record<string, Answer>): JumpHost & { calls: { name: string; params: any }[] } {
  const calls: { name: string; params: any }[] = []
  return {
    calls,
    has: (name) => name in methods,
    async call(name, params) {
      calls.push({ name, params })
      if (!(name in methods)) throw Object.assign(new Error(`unknown method ${name}`), { code: 'unknown_method' })
      const a = methods[name]
      const v = typeof a === 'function' ? (a as (p: any) => unknown)(params) : a
      if (v instanceof Error) throw v
      return v
    }
  }
}

const err = (code: string) => Object.assign(new Error(code), { code })

const worker = (over: Partial<FocusInput> = {}): FocusInput => ({
  kind: 'worker', handles: [H], worktree: `repo-1::${PATH}`, title: 'Catalogue API', remote: false, live: true, ...over
})

test('terminal.focus with the handle as it is: done in one call', async () => {
  const host = fakeHost({ 'terminal.focus': { focused: true }, 'workspace.list': { workspaces: [] } })
  const a = await focusAgent(host, worker())
  assert.deepEqual(a, { ok: true, shown: 'terminal', message: 'Showing this worker in Orca' })
  assert.deepEqual(host.calls, [{ name: 'terminal.focus', params: { terminalId: H } }])
})

test('the coordinator: its handles in order, the first one Orca knows wins', async () => {
  const host = fakeHost({ 'terminal.focus': ({ terminalId }: any) => (terminalId === 'term_b' ? { focused: true } : err('action_failed')) })
  const a = await focusAgent(host, { kind: 'coordinator', handles: ['term_a', 'term_b'], worktree: null, title: null, remote: false, live: null })
  assert.equal(a.message, 'Showing the coordinator in Orca')
  assert.deepEqual(host.calls.map((c) => c.params.terminalId), ['term_a', 'term_b'])
})

test('terminal.focus throws: the workspace of the worktree, and the terminal in it by the same uuid (a host prefix)', async () => {
  const remoteId = `ssh:gb10:${H}`
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => (terminalId === remoteId ? { focused: true } : err('action_failed')),
    'workspace.list': { workspaces: [
      { id: 'ws-other', kind: 'worktree', name: 'x', path: '/elsewhere', branch: null, hostId: 'local' },
      { id: 'ws-1', kind: 'worktree', name: 'catalogue-api', path: PATH + '/', branch: 'b', hostId: 'ssh:gb10' }
    ], truncated: false },
    'terminal.list': ({ workspaceId }: any) => (workspaceId === 'ws-1' ? { terminals: [{ id: 'term_shell', title: 'bash' }, { id: remoteId, title: 'claude' }], truncated: false } : { terminals: [] }),
    'workspace.open': { opened: true }
  })
  const a = await focusAgent(host, worker({ remote: true }))
  assert.deepEqual(a, { ok: true, shown: 'terminal', message: 'Showing this worker in Orca' })
  assert.deepEqual(host.calls.map((c) => c.name), ['terminal.focus', 'workspace.list', 'terminal.list', 'terminal.focus'])
  assert.deepEqual(host.calls[2].params, { workspaceId: 'ws-1' })
})

test('focused: false goes on to the fallback; a terminal found by its task title is focused', async () => {
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => ({ focused: terminalId === 'term_other_id' }),
    'workspace.list': { workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'w', path: PATH, branch: null, hostId: 'local' }], truncated: false },
    'terminal.list': { terminals: [{ id: 'term_x', title: 'bash' }, { id: 'term_other_id', title: 'Claude · Catalogue API' }], truncated: false }
  })
  const a = await focusAgent(host, worker())
  assert.equal(a.shown, 'terminal')
  assert.deepEqual(host.calls.at(-1), { name: 'terminal.focus', params: { terminalId: 'term_other_id' } })
})

test('no terminal in its workspace: workspace.open, and the message says the terminal is gone', async () => {
  const host = fakeHost({
    'terminal.focus': err('action_failed'),
    'workspace.list': { workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'w', path: PATH, branch: null, hostId: 'local' }], truncated: false },
    'terminal.list': { terminals: [{ id: 'term_shell', title: 'bash' }], truncated: false },
    'workspace.open': { opened: true }
  })
  const live = await focusAgent(host, worker())
  assert.deepEqual(live, { ok: true, shown: 'workspace', message: 'Opened its workspace; its terminal is not there any more' })
  assert.deepEqual(host.calls.at(-1), { name: 'workspace.open', params: { workspaceId: 'ws-1' } })
  const done = await focusAgent(host, worker({ live: false }))
  assert.equal(done.message, "Opened its workspace; this agent's terminal is closed")
})

test('a run from another Orca prefers the ssh:/runtime: workspace; the local source prefers this machine\'s', async () => {
  const rows = [
    { id: 'ws-local', kind: 'worktree', name: 'w', path: PATH, branch: null, hostId: 'local' },
    { id: 'ws-remote', kind: 'worktree', name: 'w', path: PATH, branch: null, hostId: 'runtime:gb10' }
  ]
  const make = () => fakeHost({ 'terminal.focus': err('action_failed'), 'workspace.list': { workspaces: rows, truncated: false }, 'workspace.open': { opened: true } })
  const remote = make()
  await focusAgent(remote, worker({ remote: true }))
  assert.deepEqual(remote.calls.at(-1)!.params, { workspaceId: 'ws-remote' })
  const local = make()
  await focusAgent(local, worker({ remote: false }))
  assert.deepEqual(local.calls.at(-1)!.params, { workspaceId: 'ws-local' })
})

test('nothing found: a clear message (closed, not in this Orca, another Orca)', async () => {
  const host = fakeHost({ 'terminal.focus': err('action_failed'), 'workspace.list': { workspaces: [], truncated: false }, 'workspace.open': { opened: true } })
  assert.deepEqual(await focusAgent(host, worker({ live: false })), { ok: false, shown: 'none', message: FINISHED })
  assert.equal((await focusAgent(host, worker({ live: false, remote: true }))).message, FINISHED)
  assert.equal((await focusAgent(host, worker({ live: false, worktree: null }))).message, FINISHED)
  assert.equal((await focusAgent(host, worker({ live: true }))).message, NOT_FOUND)
  // No workspace at all in this Orca and the handle refused: the remote-runtime limit (see the test below).
  assert.equal((await focusAgent(host, worker({ live: true, remote: true }))).message, REMOTE_RUNTIME)
  assert.equal(host.calls.some((c) => c.name === 'workspace.open'), false)
})

test('Windows paths match whatever their case and slashes', () => {
  assert.equal(samePath('C:\\Users\\dev\\wt\\a', 'c:/users/dev/wt/a/'), true)
  assert.equal(samePath('/home/dev/A', '/home/dev/a'), false)
  assert.equal(worktreePath('repo::/x/y'), '/x/y')
  assert.equal(worktreePath('/x/y'), '/x/y')
  assert.equal(sameTerminal(`runtime:h:${H}`, H), true)
  assert.equal(sameTerminal('term_other', H), false)
})

test('access not approved, or not the desktop app: said as such', async () => {
  const denied = fakeHost({ 'terminal.focus': err('consent_required'), 'workspace.list': { workspaces: [] } })
  assert.deepEqual(await focusAgent(denied, worker()), { ok: false, shown: 'none', message: NEEDS_ACCESS })
  assert.equal(denied.calls.length, 1)
  const web = fakeHost({ 'terminal.focus': err('not_permitted') })
  assert.equal((await focusAgent(web, worker({ worktree: null }))).message, DESKTOP_ONLY)
})

test('an Orca without terminal.focus: the views hide the action; a call anyway changes nothing', async () => {
  assert.equal(canJump(null), false)
  assert.equal(canJump(fakeHost({ 'workspace.open': { opened: true } })), false)
  assert.equal(canJump(fakeHost({ 'terminal.focus': { focused: true } })), true)
  assert.equal(canJump({ call: async () => ({}) }), false) // no has(): an Orca before host.has
  const old = fakeHost({ 'workspace.open': { opened: true } })
  const a = await focusAgent(old, worker())
  assert.equal(a.ok, false)
  assert.deepEqual(old.calls, [])
})

test('terminal.focus only (no workspace.list): no fallback calls are made', async () => {
  const host = fakeHost({ 'terminal.focus': err('action_failed') })
  const a = await focusAgent(host, worker({ live: true }))
  assert.equal(a.message, NOT_FOUND)
  assert.deepEqual(host.calls.map((c) => c.name), ['terminal.focus'])
})

test('readFocusInput refuses what is off the shape', () => {
  const bad = [
    {},
    { kind: 'task', handles: [H] },
    { kind: 'worker', handles: 'term_x' },
    { kind: 'worker', handles: ['term x'] },
    { kind: 'worker', handles: new Array(9).fill(0).map((_, i) => `term_${i}`) },
    { kind: 'worker', handles: [], worktree: null },
    { kind: 'worker', handles: [H], worktree: 'a\nb' },
    { kind: 'worker', handles: [H], live: 'yes' }
  ]
  for (const input of bad) assert.throws(() => readFocusInput(input), JumpError, JSON.stringify(input))
  assert.deepEqual(readFocusInput({ kind: 'worker', handles: [H, H], worktree: 'r::/p' }),
    { kind: 'worker', handles: [H], worktree: 'r::/p', title: null, agent: null, remote: false, live: null })
})

// ---------------------------------------------------------------- board.focusAgent in the worker

const SOURCES: BoardSource[] = [
  { id: 's1', label: 'This desktop', address: 'local', kind: 'local' },
  { id: 's2', label: 'GB10', address: 'https://board.example.ts.net' }
]

/** This desktop's own copy of run_a, as the local reader answers it. */
const localFetch = (async (url: string) => {
  assert.match(String(url), /^local\/api\/snapshot\?run=run_a&messages=0$/)
  return new Response(JSON.stringify({
    run: { id: 'run_a', coordinator_handle: 'term_local_coord', coordinator_handles: ['term_old', 'term_local_coord'] },
    dispatches: [{ id: 'ctx_1', terminal_handle: 'term_local_w', assignee_handle: 'term_local_w' }]
  }), { status: 200 })
}) as typeof fetch

test('a run from a board server that this desktop also has: the local copy\'s handle is tried first', async () => {
  const host = fakeHost({ 'terminal.focus': ({ terminalId }: any) => ({ focused: terminalId === 'term_local_w' }) })
  const a = await handleFocus({ host }, { kind: 'worker', handles: ['term_remote_w'], worktree: 'r::/p', source: 's2', run: 'run_a', dispatch: 'ctx_1', live: true }, SOURCES, localFetch)
  assert.equal(a.shown, 'terminal')
  assert.deepEqual(host.calls.map((c) => c.params.terminalId), ['term_local_w'])
  assert.deepEqual(await localHandles(localFetch, SOURCES, 'run_a', 'coordinator', null), ['term_local_coord', 'term_old'])
})

test('a run from the local source is not looked up again, and counts as local', async () => {
  let fetched = 0
  const host = fakeHost({ 'terminal.focus': { focused: true } })
  await handleFocus({ host }, { kind: 'worker', handles: [H], source: 's1', run: 'run_a', dispatch: 'ctx_1' }, SOURCES, (async () => (fetched++, new Response('{}'))) as typeof fetch)
  assert.equal(fetched, 0)
  assert.deepEqual(await localHandles(localFetch, [SOURCES[1]], 'run_a', 'worker', 'ctx_1'), [])
  await assert.rejects(handleFocus({ host }, { kind: 'worker', handles: [H], source: '../x' }, SOURCES, localFetch), JumpError)
})

// ---------------------------------------------------------------- the compact panel

test('the compact snapshot carries the terminal handles and the worktree, and the tree item makes the request', () => {
  const snap = toSnapshot('local', {
    runs: [],
    run: { id: 'run_a', objective: 'o', coordinator_handle: 'term_c2', coordinator_handles: ['term_c1', 'term_c2'] },
    tasks: [{ id: 'task_1', title: 'Catalogue API', status: 'dispatched' }],
    dispatches: [
      { id: 'ctx_0', task_id: 'task_1', status: 'failed', state: 'failed', terminal_handle: 'term_old', assignee_handle: 'term_old', worktree_id: 'r::/p0' },
      { id: 'ctx_1', task_id: 'task_1', status: 'dispatched', state: 'ready', presence: 'working', terminal_handle: H, assignee_handle: H, worktree_id: 'r::/p1' }
    ]
  })
  assert.ok(snap.ok)
  assert.deepEqual(snap.run!.coordinatorHandles, ['term_c2', 'term_c1'])
  assert.deepEqual(snap.dispatches[1].handles, [H])
  assert.equal(snap.dispatches[1].worktree, 'r::/p1')
  const sources = [{ id: 's1', label: 'This desktop', address: 'local', snapshot: snap }]
  assert.deepEqual(focusFor(sources, 's1/run:run_a'), { source: 's1', run: 'run_a', kind: 'coordinator', handles: ['term_c2', 'term_c1'], live: null })
  assert.deepEqual(focusFor(sources, 's1/task:task_1'), { source: 's1', run: 'run_a', kind: 'worker', handles: [H], worktree: 'r::/p1', title: 'Catalogue API', agent: null, dispatch: 'ctx_1', live: true })
  assert.equal(focusFor(sources, 's1/dispatch:ctx_0')!.live, false)
  assert.equal(focusFor(sources, 's1/gate:g1'), null)
  assert.equal(focusFor(sources, 'source:s1'), null)
  assert.equal(workerLive(snap.dispatches[0]), false)
})

// ---------------------------------------------------------------- matching rows and the diagnostic log

test('rowMatch: the dispatch\'s worktree_id as the row id, the path in a "<repo>::<path>" id, slashes and drive letters', () => {
  const wt = `cc226f47-8018-4e6b-bf38-aa9ecfc7c3a2::${PATH}`
  assert.equal(rowMatch({ id: wt, path: 'something else' }, wt), 0)
  assert.equal(rowMatch({ id: `other-repo::${PATH}/`, path: '' }, wt), 1)
  assert.equal(rowMatch({ id: 'ws-1', path: PATH + '//' }, wt), 1)
  assert.equal(rowMatch({ id: 'ws-1', path: `//gb10${PATH}` }, wt), 2) // a host prefix in front of the same path
  assert.equal(rowMatch({ id: 'ws-1', path: PATH + '-2' }, wt), null)
  assert.equal(rowMatch({ id: 'ws-1', path: '/catalogue-api' }, wt), null)
  assert.equal(rowMatch({ id: 'ws-w', path: 'C:/Users/Dev/wt/a' }, 'repo::c:\\users\\dev\\wt\\a\\'), 1)
  assert.equal(samePath('D:\\x', 'd:/x/'), true)
})

test('a row whose id is the worktree_id wins over a path match, and is opened', async () => {
  const wt = `repo-1::${PATH}`
  const host = fakeHost({
    'terminal.focus': err('action_failed'),
    'workspace.list': { workspaces: [
      { id: 'ws-path', kind: 'worktree', name: 'w', path: PATH, branch: null, hostId: 'local' },
      { id: wt, kind: 'worktree', name: 'w', path: '/mnt/elsewhere', branch: null, hostId: 'runtime:gb10' }
    ], truncated: false },
    'workspace.open': { opened: true }
  })
  await focusAgent(host, worker({ worktree: wt }))
  assert.deepEqual(host.calls.at(-1), { name: 'workspace.open', params: { workspaceId: wt } })
})

test('the coordinator (no worktree): its terminal uuid is looked for in the workspaces, remote hosts first', async () => {
  const C = 'term_46e635ea-2051-4a7e-82da-2cdc6f46a70b'
  const desktopId = `runtime:gb10:${C}`
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => (terminalId === desktopId ? { focused: true } : err('action_failed')),
    'workspace.list': { workspaces: [
      { id: 'ws-local', kind: 'worktree', name: 'l', path: '/l', branch: null, hostId: 'local' },
      { id: 'ws-gb10', kind: 'worktree', name: 'r', path: '/r', branch: null, hostId: 'runtime:gb10' }
    ], truncated: false },
    'terminal.list': ({ workspaceId }: any) => ({ terminals: workspaceId === 'ws-gb10' ? [{ id: desktopId, title: 'claude' }] : [{ id: 'term_x' }], truncated: false })
  })
  const a = await focusAgent(host, { kind: 'coordinator', handles: [C], worktree: null, title: null, remote: true, live: null })
  assert.equal(a.message, 'Showing the coordinator in Orca')
  assert.deepEqual(host.calls.filter((c) => c.name === 'terminal.list').map((c) => c.params.workspaceId), ['ws-gb10'])
})

test('one diagnostic line per call: handles and focus results, workspace.list counts, host ids, near rows, terminals', async () => {
  const lines: string[] = []
  const rows = [
    { id: 'ws-a', kind: 'worktree', name: 'a', path: '/home/dev/a', branch: null, hostId: 'local' },
    { id: 'ws-b', kind: 'worktree', name: 'b', path: '/srv/other/catalogue-api', branch: null, hostId: 'ssh:gb10' },
    { id: 'ws-c', kind: 'worktree', name: 'c', path: PATH, branch: null, hostId: 'ssh:gb10' }
  ]
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => (terminalId === H ? err('action_failed') : { focused: false }),
    'workspace.list': { workspaces: rows, truncated: false },
    'terminal.list': { terminals: [{ id: 'term_shell', title: 'bash' }], truncated: false },
    'workspace.open': { opened: true }
  })
  const a = await focusAgent(host, worker({ remote: true }), (line) => lines.push(line))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^\[podwatch\] focusAgent \{/)
  const d = JSON.parse(lines[0].slice('[podwatch] focusAgent '.length))
  assert.deepEqual(d.handles, [H])
  assert.deepEqual(d.focus[0], { id: H, result: 'error:action_failed' })
  assert.equal(d.workspaces.total, 3)
  assert.deepEqual(d.workspaces.hostIds, ['local', 'ssh:gb10'])
  assert.deepEqual(d.workspaces.near.map((w: any) => w.id), ['ws-b', 'ws-c'])
  assert.deepEqual(d.matched, [{ id: 'ws-c', path: PATH, hostId: 'ssh:gb10' }])
  // The only terminal of the worker's own workspace is taken as its terminal (and here Orca did not move to it).
  assert.deepEqual(d.terminals, [{ workspace: 'ws-c', terminals: [{ id: 'term_shell', title: 'bash' }], pick: 'only terminal' }])
  assert.deepEqual(d.focus.at(-1), { id: 'term_shell', result: 'not_focused' })
  assert.equal(d.answer, a.message)
})

test('focusLog writes each line once: orca.log when Orca has it, else console.log', () => {
  const seen: string[] = []
  const real = console.log
  console.log = (line: string) => seen.push(`console ${line}`)
  try {
    focusLog({ log: (m: string) => seen.push(`orca ${m}`) }, '[podwatch] focusAgent {}')
    focusLog({}, 'x')
  } finally {
    console.log = real
  }
  // Once per click: orca.log when Orca has it, console.log only without it.
  assert.deepEqual(seen, ['orca [podwatch] focusAgent {}', 'console x'])
})

// ---------------------------------------------------------------- the setups, one by one

const STALE = () => err('terminal_handle_stale')
const ENV = 'runtime:162fd920-a8ec-4270-b0f5-fa7f49921343'

test('setup 1, desktop only: the board\'s handle is the desktop\'s own and is focused directly', async () => {
  const host = fakeHost({ 'terminal.focus': ({ terminalId }: any) => ({ focused: terminalId === H }), 'workspace.list': { workspaces: [] } })
  const a = await focusAgent(host, worker({ remote: false }))
  assert.equal(a.shown, 'terminal')
  assert.deepEqual(host.calls.map((c) => c.name), ['terminal.focus'])
})

test('setup 2, desktop with SSH workspaces: the handle as it is, else the ssh: row by path and an id from terminal.list', async () => {
  const direct = fakeHost({ 'terminal.focus': { focused: true } })
  assert.equal((await focusAgent(direct, worker())).shown, 'terminal')
  const sshId = 'pty-7'
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => (terminalId === sshId ? { focused: true } : STALE()),
    'workspace.list': { workspaces: [{ id: 'identity:abc', kind: 'worktree', name: 'w', path: PATH, branch: 'b', hostId: 'ssh:build-box' }], truncated: false },
    'terminal.list': { terminals: [{ id: 'pty-6', title: 'zsh' }, { id: sshId, title: 'claude · Catalogue API' }], truncated: false }
  })
  const a = await focusAgent(host, worker())
  assert.equal(a.shown, 'terminal')
  assert.deepEqual(host.calls.at(-1), { name: 'terminal.focus', params: { terminalId: sshId } })
})

test('setup 3, desktop attached to a remote runtime: a stale handle, then the runtime: row and the desktop\'s own handle', async () => {
  const lines: string[] = []
  const desktopHandle = 'h-runtime-41'
  const wt = `cc226f47-8018-4e6b-bf38-aa9ecfc7c3a2::${PATH}`
  const host = fakeHost({
    'terminal.focus': ({ terminalId }: any) => (terminalId === desktopHandle ? { focused: true } : STALE()),
    'workspace.list': { workspaces: [
      { id: 'identity:local-1', kind: 'worktree', name: 'l', path: 'C:\\Users\\dev\\proj', branch: 'main', hostId: 'local' },
      { id: 'identity:rt-1', kind: 'worktree', name: 'catalogue-api', path: PATH, branch: 'b', hostId: ENV }
    ], truncated: false },
    // Desktop-side handles carry no uuid of the host DB: the agent is recognised by its title.
    'terminal.list': { terminals: [{ id: 'h-runtime-40', title: 'bash' }, { id: desktopHandle, title: '✳ Claude Code' }], truncated: false },
    'workspace.open': { opened: true }
  })
  const a = await focusAgent(host, worker({ worktree: wt, remote: true, title: 'Catalogue API', agent: 'claude' }), (l) => lines.push(l))
  assert.deepEqual(a, { ok: true, shown: 'terminal', message: 'Showing this worker in Orca' })
  assert.deepEqual(host.calls.find((c) => c.name === 'terminal.list')!.params, { workspaceId: 'identity:rt-1' })
  const d = JSON.parse(lines[0].slice('[podwatch] focusAgent '.length))
  assert.deepEqual(d.focus[0], { id: H, result: 'error:terminal_handle_stale' })
  assert.equal(d.terminals[0].pick, 'agent title')
})

test('setup 3, when focus with the desktop\'s handle still fails: workspace.open on the runtime: row', async () => {
  const host = fakeHost({
    'terminal.focus': STALE(),
    'workspace.list': { workspaces: [{ id: 'identity:rt-1', kind: 'worktree', name: 'w', path: PATH, branch: 'b', hostId: ENV }], truncated: false },
    'terminal.list': { terminals: [{ id: 'h-1', title: 'Claude Code' }], truncated: false },
    'workspace.open': { opened: true }
  })
  const a = await focusAgent(host, worker({ remote: true }))
  assert.equal(a.shown, 'workspace')
  assert.match(a.message, /^Opened its workspace/)
  assert.deepEqual(host.calls.at(-1), { name: 'workspace.open', params: { workspaceId: 'identity:rt-1' } })
})

test('setup 4, remote only (browser client, no terminal.focus offered): no action, no host calls', async () => {
  const web = fakeHost({}) // has() answers false for everything there
  assert.equal(canJump(web), false)
  assert.equal((await focusAgent(web, worker())).ok, false)
  assert.deepEqual(web.calls, [])
})

test('setup 5, a board source this desktop is not connected to: not connected, or finished', async () => {
  const host = fakeHost({
    'terminal.focus': STALE(),
    'workspace.list': { workspaces: [{ id: 'identity:x', kind: 'worktree', name: 'x', path: '/elsewhere/x', branch: null, hostId: 'local' }], truncated: false },
    'terminal.list': { terminals: [], truncated: false },
    'workspace.open': { opened: true }
  })
  assert.equal((await focusAgent(host, worker({ remote: true, live: true }))).message, NOT_CONNECTED)
  assert.equal((await focusAgent(host, worker({ remote: true, live: false }))).message, FINISHED)
  assert.equal((await focusAgent(host, { kind: 'coordinator', handles: [H], worktree: null, title: null, remote: true, live: null })).message, NOT_CONNECTED)
  // The local source never says "not connected": its agents are this Orca's own.
  assert.notEqual((await focusAgent(host, worker({ remote: false, live: true }))).message, NOT_CONNECTED)
  assert.equal(host.calls.some((c) => c.name === 'workspace.open'), false)
})

test('pickTerminal: ids only from the list; titles and the only terminal count inside the worker\'s own worktree', () => {
  const base = { kind: 'worker' as const, handles: [H], title: 'Catalogue API', agent: 'codex' }
  assert.deepEqual(pickTerminal([{ id: `x:${H}` }], base, false), { id: `x:${H}`, pick: 'handle' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'Catalogue API run' }, { id: 'b', title: 'bash' }], base, true), { id: 'a', pick: 'task title' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'Codex' }, { id: 'b', title: 'bash' }], base, true), { id: 'a', pick: 'agent title' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'bash' }], base, true), { id: 'a', pick: 'only terminal' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'bash' }], base, false), { id: null, pick: '' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'bash' }, { id: 'b', title: 'zsh' }], base, true), { id: null, pick: '' })
  assert.deepEqual(pickTerminal([{ id: 'a', title: 'bash' }], { ...base, kind: 'coordinator' }, true), { id: null, pick: '' })
})

test('a window attached to a remote Orca runtime: no workspaces and refused handles say so plainly', async () => {
  // As the owner's desktop answered: the plugin reaches only the app's own runtime, which has no workspaces.
  const host = fakeHost({
    'terminal.focus': Object.assign(new Error('terminal_handle_stale'), { code: 'action_failed' }),
    'workspace.list': { workspaces: [], truncated: false },
    'terminal.list': { terminals: [], truncated: false },
    'workspace.open': { opened: true }
  })
  assert.deepEqual(await focusAgent(host, worker({ remote: true, live: true })), { ok: false, shown: 'none', message: REMOTE_RUNTIME })
  assert.equal((await focusAgent(host, { kind: 'coordinator', handles: [H], worktree: null, title: null, remote: true, live: null })).message, REMOTE_RUNTIME)
  // Finished agents keep their own message; a local-source run is not about a remote runtime.
  assert.equal((await focusAgent(host, worker({ remote: true, live: false }))).message, FINISHED)
  assert.notEqual((await focusAgent(host, worker({ remote: false, live: true }))).message, REMOTE_RUNTIME)
  // Workspaces listed, none of them the agent's: not connected, not the runtime limit.
  const other = fakeHost({
    'terminal.focus': STALE(),
    'workspace.list': { workspaces: [{ id: 'identity:x', kind: 'worktree', name: 'x', path: '/elsewhere/x', branch: null, hostId: 'local' }], truncated: false },
    'terminal.list': { terminals: [], truncated: false }
  })
  assert.equal((await focusAgent(other, worker({ remote: true, live: true }))).message, NOT_CONNECTED)
  // workspace.list itself failing is not taken as an empty runtime.
  const failing = fakeHost({ 'terminal.focus': STALE(), 'workspace.list': err('unavailable') })
  assert.equal((await focusAgent(failing, worker({ remote: true, live: true }))).message, NOT_CONNECTED)
})
