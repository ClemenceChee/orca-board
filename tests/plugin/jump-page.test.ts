// Plain Node tests of "Show in Orca" in the board page (orca_board/static/index.html): the transport asks the
// plugin's worker once whether it can focus a terminal (board.canJump) and sends board.focusAgent with the
// run's source and raw id; the side panel's button (the show-in-orca block) exists only inside Orca and only
// when the worker said yes, and carries what the board knows about the agent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('../../orca_board/static/index.html', import.meta.url), 'utf8')
const block = (name: string) => {
  const m = new RegExp(`// ${name}:begin[^\\n]*\\n([\\s\\S]*?)// ${name}:end`).exec(html)
  if (!m) throw new Error(`${name} markers not found in index.html`)
  return m[1]
}
const settle = () => new Promise((r) => setTimeout(r, 0))

/** A fake Orca frame whose worker answers board.canJump with `jump` (or has no such handler). */
function frame(jump: boolean | 'missing') {
  const requests: { name: string; input: any }[] = []
  const win: any = {
    document: { documentElement: { classList: { add() {} } } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { reload() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    orca: {
      plugin: {
        request: async (name: string, input: any) => {
          requests.push({ name, input: structuredClone(input) })
          if (name === 'board.canJump') {
            if (jump === 'missing') throw Object.assign(new Error('no handler board.canJump'), { code: 'unknown_method' })
            return { jump }
          }
          if (name === 'board.sources') return { sources: [{ id: 's1', label: 'This desktop', address: 'local' }, { id: 's2', label: 'GB10', address: 'https://board.example.ts.net' }] }
          if (name === 'board.get') return { status: 404, text: '{}' }
          if (name === 'board.focusAgent') return { ok: true, shown: 'terminal', message: 'Showing this worker in Orca' }
          return {}
        },
        on: () => ({ dispose() {} })
      }
    }
  }
  return { win, requests }
}

function transport(win: any) {
  const ctx = vm.createContext({ URL, URLSearchParams, JSON, Map, Set, Promise, console, Date, Math, String, Object, Array, TypeError, window: win })
  vm.runInContext('const asArray = (v) => Array.isArray(v) ? v : [];\n' + block('orca-adapter') + '\nthis.boardTransport = boardTransport;', ctx)
  return (ctx as any).boardTransport(win)
}

test('inside Orca the page offers the action only when the worker says it can focus a terminal', async () => {
  for (const [jump, want] of [[true, true], [false, false], ['missing', false]] as const) {
    const { win, requests } = frame(jump)
    const net = transport(win)
    await net.ready
    assert.equal(net.canJump(), want, String(jump))
    assert.equal(requests.filter((r) => r.name === 'board.canJump').length, 1)
  }
})

test('in a browser there is no action and nothing is asked', async () => {
  const win: any = { fetch: async () => ({ ok: false, status: 404 }), EventSource: function () {} }
  const net = transport(win)
  await net.ready
  assert.equal(net.canJump(), false)
})

test('board.focusAgent carries the run\'s plugin source and its raw id, with what the board knows', async () => {
  const { win, requests } = frame(true)
  const net = transport(win)
  await net.ready
  const want = { kind: 'worker', handles: ['term_w'], worktree: 'r::/p', title: 'Catalogue API', dispatch: 'ctx_1', live: true }
  const a = await net.focusAgent('s2~run_a', want)
  assert.equal(a.ok, true)
  assert.deepEqual(requests.at(-1), { name: 'board.focusAgent', input: { ...want, source: 's2', run: 'run_a' } })
})

/** The page's show-in-orca block over stand-ins for the page helpers it uses and `net`. */
function pageBlock(canJump: boolean) {
  const sent: { runId: string; want: any }[] = []
  const toasts: string[] = []
  class FakeEl {
    tag: string; className: string; textContent: string; title = ''; disabled = false; handlers: Record<string, Function> = {}
    constructor(tag: string, cls: string | null, text?: string) { this.tag = tag; this.className = cls || ''; this.textContent = text || '' }
    addEventListener(name: string, fn: Function) { this.handlers[name] = fn }
  }
  const toastEl: any = { hidden: true, className: '', textContent: '' }
  const S = {
    run: { id: 's1~run_a', coordinator_handle: 'term_c2', coordinator_handles: ['term_c1', 'term_c2'] },
    tasks: new Map([['task_1', { id: 'task_1', title: 'Catalogue API' }]]),
    dispatches: new Map([
      ['ctx_0', { id: 'ctx_0', task_id: 'task_1', state: 'failed', created_at: '2025-06-01 09:00:00', terminal_handle: 'term_old', assignee_handle: 'term_old', worktree_id: 'r::/p0' }],
      ['ctx_1', { id: 'ctx_1', task_id: 'task_1', state: 'ready', presence: 'working', created_at: '2025-06-01 09:10:00', terminal_handle: 'term_w', assignee_handle: 'term_w', worktree_id: 'r::/p1' }]
    ])
  }
  const ctx = vm.createContext({
    S, Set, Array, Promise, String, console,
    asArray: (v: unknown) => (Array.isArray(v) ? v : []),
    el: (tag: string, cls: string | null, text?: string) => new FakeEl(tag, cls, text),
    $: () => toastEl,
    window: { setTimeout: () => 0, clearTimeout: () => {} },
    cmp: (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0),
    cmpT: (a: string, b: string) => Date.parse(a) - Date.parse(b),
    taskTitle: (t: any) => (t ? t.title || t.id : ''),
    isRunning: (d: any) => d.state === 'ready' || d.state === 'starting',
    net: { canJump: () => canJump, focusAgent: async (runId: string, want: any) => (sent.push({ runId, want }), { ok: true, message: 'Showing this worker in Orca' }) }
  })
  vm.runInContext(block('show-in-orca') + '\nthis.api = { jumpButton, workerWant, coordWant, taskWorker };', ctx)
  return { api: (ctx as any).api, sent, toastEl, toasts }
}

test('the side panel button: none without the action; with it, the current worker and the coordinator', async () => {
  const off = pageBlock(false)
  assert.equal(off.api.jumpButton(off.api.workerWant(off.api.taskWorker('task_1')), 'its current worker'), null)
  assert.equal(off.api.jumpButton(off.api.coordWant(), 'the coordinator'), null)

  const on = pageBlock(true)
  const w = on.api.taskWorker('task_1')
  assert.equal(w.id, 'ctx_1') // the running worker, not the failed earlier one
  const b = on.api.jumpButton(on.api.workerWant(w), 'its current worker')
  assert.equal(b.textContent, 'Show in Orca')
  b.handlers.click({ stopPropagation() {} })
  await settle()
  assert.equal(on.sent.length, 1)
  assert.equal(on.sent[0].runId, 's1~run_a')
  assert.deepEqual(JSON.parse(JSON.stringify(on.sent[0].want)),
    { kind: 'worker', handles: ['term_w'], worktree: 'r::/p1', title: 'Catalogue API', agent: null, dispatch: 'ctx_1', live: true })
  assert.equal(on.toastEl.hidden, false)
  assert.equal(on.toastEl.textContent, 'Showing this worker in Orca')
  assert.deepEqual(JSON.parse(JSON.stringify(on.api.coordWant())), { kind: 'coordinator', handles: ['term_c2', 'term_c1'], live: null })
  // A finished worker still gets the action (its workspace may still be there); the message says what happened.
  const failed = { id: 'ctx_0', task_id: 'task_1', state: 'failed', terminal_handle: 'term_old', assignee_handle: 'term_old', worktree_id: 'r::/p0' }
  assert.equal(on.api.workerWant(failed).live, false)
  assert.equal(on.api.workerWant({ id: 'ctx_9', task_id: 'task_1', state: 'ready' }), null) // nothing to find it by
})
