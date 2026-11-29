// Plain Node tests of the board page's transport adapter: the boardTransport() block of
// orca_board/static/index.html (between the orca-adapter markers), run against a fake window.
// Without window.orca it must hand back the browser's own fetch and EventSource untouched; with a
// fake window.orca every API call must go through orca.plugin.request and the worker's pushes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const PAGE = new URL('../../orca_board/static/index.html', import.meta.url)
const html = readFileSync(PAGE, 'utf8')
const block = /\/\/ orca-adapter:begin\n([\s\S]*?)\/\/ orca-adapter:end/.exec(html)
if (!block) throw new Error('orca-adapter markers not found in index.html')

/** Loads boardTransport into a fresh context, with the page helpers it uses. */
function load(win: any) {
  const ctx = vm.createContext({ URL, JSON, Map, Promise, console, Date, Math, String, Object, Array, TypeError, window: win })
  vm.runInContext('const asArray = (v) => Array.isArray(v) ? v : [];\n' + block![1] + '\nthis.boardTransport = boardTransport;', ctx)
  return (ctx as any).boardTransport(win)
}

function fakeDocument() {
  const classes = new Set<string>()
  return { classes, documentElement: { classList: { add: (c: string) => classes.add(c) } } }
}

/** A fake Orca frame: records requests, answers them with `answer`, and lets the test push events. */
function fakeOrca(answer: (name: string, input: any) => any, extra: Record<string, unknown> = {}) {
  const requests: { name: string; input: any }[] = []
  const listeners = new Map<string, Set<(p: any) => void>>()
  const timers: (() => void)[] = []
  const win: any = {
    document: fakeDocument(),
    getComputedStyle: () => ({ getPropertyValue: (name: string) => (name === '--orca-background' ? ' #1e1e1e' : '') }),
    location: { reloads: 0, reload() { this.reloads++ } },
    setInterval: (fn: () => void) => (timers.push(fn), timers.length),
    clearInterval: () => {},
    orca: {
      plugin: {
        request: async (name: string, input: any) => {
          requests.push({ name, input: structuredClone(input) })
          return answer(name, input)
        },
        on: (event: string, fn: (p: any) => void) => {
          if (!listeners.has(event)) listeners.set(event, new Set())
          listeners.get(event)!.add(fn)
          return { dispose: () => listeners.get(event)!.delete(fn) }
        }
      },
      ...extra
    }
  }
  const push = (event: string, payload: any) => listeners.get(event)?.forEach((fn) => fn(payload))
  return { win, requests, push, timers, listeners }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

test('without window.orca the page keeps the browser transport, untouched', () => {
  const fetchCalls: unknown[] = []
  class NativeES {}
  const win: any = { document: fakeDocument(), fetch(this: unknown, ...a: unknown[]) { fetchCalls.push(this); return a }, EventSource: NativeES }
  const net = load(win)
  assert.equal(net.inOrca, false)
  assert.equal(net.EventSource, NativeES)
  assert.equal(net.ready, null)
  assert.equal(net.hint(), '')
  net.fetch('/api/health')
  assert.equal(fetchCalls[0], win, 'fetch is called on the window, as the page did before')
  assert.equal(win.document.classes.size, 0, 'no in-orca theme class in a browser')
  // A page element with id="orca" (a named global) is not Orca.
  assert.equal(load({ ...win, orca: { tagName: 'DIV' } }).inOrca, false)
})

test('inside Orca the GETs go through board.get, split into path and query', async () => {
  const { win, requests } = fakeOrca((name, input) =>
    name === 'board.get' ? { status: 200, text: JSON.stringify({ path: input.path }) } : null
  )
  const net = load(win)
  assert.equal(net.inOrca, true)
  assert.ok(win.document.classes.has('in-orca'), "Orca's frame variables are present, so the theme follows Orca")
  const bare = fakeOrca(() => null)
  bare.win.getComputedStyle = () => ({ getPropertyValue: () => '' })
  load(bare.win)
  assert.equal(bare.win.document.classes.has('in-orca'), false, 'no --orca-* variables: keep the board colours')
  assert.ok(bare.win.document.classes.has('orca-frame'), 'the sidebar layout applies in any Orca frame')
  const r = await net.fetch('/api/snapshot?run=run%20a&messages=500', { cache: 'no-store' })
  assert.equal(r.ok, true)
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { path: '/api/snapshot' })
  assert.deepEqual(requests, [{ name: 'board.get', input: { path: '/api/snapshot', query: { run: 'run a', messages: '500' } } }])
  await net.fetch('/api/health')
  assert.deepEqual(requests[1].input, { path: '/api/health', query: {} })
})

test('a 404 stays a response; an unreachable server or a refusal rejects like fetch does', async () => {
  let mode = '404'
  const { win } = fakeOrca(() => {
    if (mode === '404') return { status: 404, text: '{"error": "unknown run"}' }
    if (mode === 'down') return { status: 0, text: '', error: 'board server not reachable at http://127.0.0.1:8510 (fetch failed)' }
    throw Object.assign(new Error('baseUrl must be a loopback http address'), { code: 'invalid_params' })
  })
  const net = load(win)
  const r = await net.fetch('/api/snapshot?run=nope')
  assert.equal(r.ok, false)
  assert.equal(r.status, 404)
  mode = 'down'
  await assert.rejects(net.fetch('/api/health'), /not reachable at http:\/\/127\.0\.0\.1:8510/)
  assert.match(net.hint(), /not reachable/)
  mode = 'refused'
  await assert.rejects(net.fetch('/api/health'), /loopback/)
})

test('chunked answers are put back together', async () => {
  const parts = ['{"a":', '"', 'x'.repeat(10), '"}']
  const { win, requests } = fakeOrca((name, input) =>
    name === 'board.get' ? { status: 200, text: parts[0], more: { id: 'g1', chunks: parts.length } } : { text: parts[input.index] }
  )
  const r = await load(win).fetch('/api/history?run=r')
  assert.deepEqual(await r.json(), { a: 'x'.repeat(10) })
  assert.deepEqual(requests.slice(1).map((q) => q.input), [{ id: 'g1', index: 1 }, { id: 'g1', index: 2 }, { id: 'g1', index: 3 }])
})

test('the EventSource stand-in opens a relay stream and delivers the pushed events', async () => {
  const { win, requests, push, timers } = fakeOrca((name) => (name === 'board.stream.keep' ? { alive: true } : { stream: 'x' }))
  const net = load(win)
  const es = new net.EventSource('/api/events?run=run_a&since=12')
  const got: [string, string][] = []
  for (const name of ['hello', 'message', 'task']) es.addEventListener(name, (e: any) => got.push([e.type, e.data]))
  await settle()
  const open = requests.find((q) => q.name === 'board.stream.open')!
  assert.deepEqual(open.input, { stream: es.id, run: 'run_a', since: '12' })
  push('board.sse', { stream: 'someone-else', events: [{ event: 'task', data: '{}' }] })
  push('board.sse', { stream: es.id, events: [{ event: 'hello', data: '{"cursor":{}}' }, { event: 'message', data: '{"sequence":13}' }, { event: 'stats', data: '{}' }] })
  assert.deepEqual(got, [['hello', '{"cursor":{}}'], ['message', '{"sequence":13}']])
  // keep-alive runs on a timer and keeps the stream
  assert.equal(timers.length, 1)
  timers[0]()
  await settle()
  assert.ok(requests.some((q) => q.name === 'board.stream.keep' && q.input.stream === es.id))
  es.close()
  await settle()
  assert.ok(requests.some((q) => q.name === 'board.stream.close' && q.input.stream === es.id))
  push('board.sse', { stream: es.id, events: [{ event: 'task', data: '{}' }] })
  assert.equal(got.length, 2, 'nothing arrives after close')
})

test('a stream error, a lost worker stream or a refused open fires onerror once, so the page reconnects', async () => {
  let keepAlive = true
  let refuseOpen = false
  const { win, push, timers } = fakeOrca((name) => {
    if (name === 'board.stream.open' && refuseOpen) throw new Error('invalid_params')
    if (name === 'board.stream.keep') return { alive: keepAlive }
    return { stream: 'x' }
  })
  const net = load(win)

  const a = new net.EventSource('/api/events?run=r')
  let errorsA = 0
  a.onerror = () => errorsA++
  await settle()
  push('board.sse', { stream: a.id, events: [], error: 'event stream ended' })
  push('board.sse', { stream: a.id, events: [], error: 'again' })
  assert.equal(errorsA, 1)
  assert.match(net.hint(), /ended/)

  const b = new net.EventSource('/api/events?run=r')
  let errorsB = 0
  b.onerror = () => errorsB++
  await settle()
  keepAlive = false // the worker restarted and lost the stream
  timers[timers.length - 1]()
  await settle()
  assert.equal(errorsB, 1)

  refuseOpen = true
  const c = new net.EventSource('/api/events?run=r')
  let errorsC = 0
  c.onerror = () => errorsC++
  await settle()
  assert.equal(errorsC, 1)
})

test('an .orcaboard editor reads run and baseUrl from the file and passes baseUrl on every call', async () => {
  let onChange: ((d: any) => void) | null = null
  const text = (t: string) => ({ version: 1, readOnly: false, content: { kind: 'text', text: t } })
  const document = {
    get: async () => text('{"run": "run_b", "baseUrl": "http://127.0.0.1:8519"}'),
    onDidChange: (fn: (d: any) => void) => { onChange = fn }
  }
  const { win, requests } = fakeOrca((name) => (name === 'board.get' ? { status: 200, text: '{}' } : { stream: 'x' }), { document })
  const net = load(win)
  const cfg = await net.ready
  assert.deepEqual({ ...cfg }, { run: 'run_b', baseUrl: 'http://127.0.0.1:8519' })
  await net.fetch('/api/health')
  new net.EventSource('/api/events?run=run_b')
  await settle()
  assert.equal(requests[0].input.baseUrl, 'http://127.0.0.1:8519')
  assert.equal(requests[1].input.baseUrl, 'http://127.0.0.1:8519')
  onChange!(text('{"run": "run_b", "baseUrl": "http://127.0.0.1:8519"}'))
  assert.equal(win.location.reloads, 0, 'the same settings do not reload')
  onChange!(text('{"run": "active"}'))
  assert.equal(win.location.reloads, 1, 'new settings restart the board')
})

test('an empty or broken .orcaboard file means the defaults', async () => {
  for (const content of ['', '   \n', 'not json', '[1,2]', '{"run": 5}']) {
    const document = { get: async () => ({ version: 1, content: { kind: 'text', text: content } }) }
    const { win } = fakeOrca(() => ({}), { document })
    const warn = console.warn
    console.warn = () => {}
    try {
      const cfg = await load(win).ready
      assert.deepEqual({ ...cfg }, { run: null, baseUrl: null }, JSON.stringify(content))
    } finally {
      console.warn = warn
    }
  }
})

test('the page loads d3 by a relative path and has one inline script, as the server CSP expects', () => {
  assert.deepEqual([...html.matchAll(/<script([^>]*)>/g)].map((m) => m[1]), [' src="vendor/d3.min.js"', ''])
  const calls = html.match(/(?<![.\w])fetch\(|new EventSource\(/g) ?? []
  assert.deepEqual(calls, [], 'every API call goes through net.fetch / net.EventSource')
})

test('the editor boot script points at the real board page in the plugin folder', () => {
  const require = createRequire(import.meta.url)
  const boot = require('../editor/boot.js')
  const resolved = new URL(boot.BOARD_PAGE, new URL('../editor/index.html', import.meta.url))
  assert.equal(resolved.href, PAGE.href)
})
