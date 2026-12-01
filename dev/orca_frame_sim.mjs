#!/usr/bin/env node
// Orca frame simulator for the plugin's full-board views, for development without the Orca desktop app.
//
//   python3 dev/mock_api.py --name Desktop &              # board source 1 on 127.0.0.1:8519
//   python3 dev/mock_api.py --port 8520 --name Remote &   # board source 2 on 127.0.0.1:8520
//   node dev/orca_frame_sim.mjs             # http://127.0.0.1:8522/ (--no-jump: an Orca without terminal.focus)
//
//   python3 tests/fixture_db.py /tmp/fx/orchestration.db  # the built-in local source over the fixture:
//   ORCA_USER_DATA_PATH=/tmp/fx node dev/orca_frame_sim.mjs --sources 'This desktop = local, Remote = http://127.0.0.1:8520'
//
// It serves the plugin folder the way Orca's frames see it (paths relative to the repository root),
// puts a stand-in window.orca into each HTML page before the page's own scripts (as Orca's frame
// shell does), and answers orca.plugin.request with the plugin's real relay (orca-panel/src/relay.ts)
// reading the mock, and for a `local` source the plugin's real local reader (orca-panel/src/local/) reading
// $ORCA_USER_DATA_PATH/orchestration.db, as the worker does in Orca. Worker pushes reach the page over a local event stream. Not a security boundary
// and not Orca: it only shows that the page, the adapter and the relay work together.
//
//   /orca-panel/shared/static/index.html                  the sidebar panel
//   /orca-panel/editor/index.html?file=orca-panel/mock.orcaboard   the .orcaboard tab with that file
//
// Both show the plugin's copy of the board page: after editing orca_board/static/index.html, run
// python3 dev/sync_plugin.py (or open /orca_board/static/index.html for the original).
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSources, Relay, RelayError } from '../orca-panel/src/relay.ts'
import { createLocal, routingFetch } from '../orca-panel/src/local/index.ts'
import { handleFocus } from '../orca-panel/src/worker.ts'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  return i === -1 ? fallback : args[i + 1]
}
const PORT = Number(flag('--port', 8522))
// The "Board sources" setting the simulated plugin sees: one `label = address` per line or comma.
const SOURCES = flag('--sources', 'Desktop = http://127.0.0.1:8519, Remote = http://127.0.0.1:8520')
if (/:8510\b/.test(SOURCES) || PORT === 8510) {
  console.error('orca_frame_sim: port 8510 is the live board; use the mock (8519)')
  process.exit(2)
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.orcaboard': 'text/plain; charset=utf-8' }
/** The page each HTML document gets before its own scripts: a stand-in for Orca's frame shell. */
const SHIM = `<script>(() => {
  const frame = 'sim-' + Math.random().toString(36).slice(2, 10);
  const listeners = new Map();
  const events = new EventSource('/__sim/push?frame=' + frame);
  events.onmessage = (e) => { const m = JSON.parse(e.data); for (const fn of listeners.get(m.event) || []) fn(m.payload); };
  const request = async (name, input) => {
    const r = await fetch('/__sim/request', { method: 'POST', body: JSON.stringify({ frame, name, input }) });
    const j = await r.json();
    if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code });
    return j.output;
  };
  const orca = { api: { major: 1, minor: 0 }, plugin: Object.freeze({ request, on: (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return { dispose: () => listeners.get(event).delete(fn) };
  } }) };
  const file = new URLSearchParams(location.search).get('file');
  if (file && location.pathname.endsWith('/orca-panel/editor/index.html')) {
    const get = async () => ({ version: 1, readOnly: false, content: { kind: 'text', text: await (await fetch('/' + file)).text() } });
    orca.document = Object.freeze({ get, onDidChange: () => {} });
  }
  window.orca = Object.freeze(orca);
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.add(dark ? 'dark' : 'light');
  // Stand-in values for Orca's frame CSS variables (Orca sets them from its active theme).
  const t = dark
    ? { background: '#1c1d21', card: '#24252b', muted: '#2c2d33', foreground: '#e6e6e9', 'muted-foreground': '#9a9ba3', border: '#33343b' }
    : { background: '#fafafa', card: '#ffffff', muted: '#f1f1f3', foreground: '#18181b', 'muted-foreground': '#6b6b74', border: '#e3e3e7' };
  for (const [k, v] of Object.entries(t)) document.documentElement.style.setProperty('--orca-' + k, v);
  document.documentElement.style.setProperty('--orca-font-sans', 'system-ui, sans-serif');
  document.documentElement.style.setProperty('--orca-font-mono', 'ui-monospace, monospace');
})();</script>`

const pushes = new Map() // frame id -> SSE response
const local = createLocal()
const relay = new Relay({
  fetch: routingFetch(local.reader),
  local: { available: !!local.reader, reason: local.reason },
  sources: async () => parseSources(SOURCES, { available: !!local.reader, reason: local.reason }),
  post: (event, payload, target) => {
    const data = 'data: ' + JSON.stringify({ event, payload }) + '\n\n'
    if (target) pushes.get(target)?.write(data)
    else for (const res of pushes.values()) res.write(data)
  }
})
// "Show in Orca" over a stand-in orca.host that focuses any terminal and logs the call (no Orca here).
// --no-jump: an Orca that does not offer terminal.focus, so the views hide the action.
const JUMP = !args.includes('--no-jump')
const simHost = {
  has: (name) => JUMP && ['terminal.focus', 'terminal.list', 'workspace.list', 'workspace.open'].includes(name),
  async call(name, params) {
    console.log(`orca_frame_sim: host.call ${name} ${JSON.stringify(params)}`)
    if (name === 'terminal.focus') return { focused: true }
    if (name === 'workspace.list') return { workspaces: [], truncated: false }
    if (name === 'terminal.list') return { terminals: [], truncated: false }
    if (name === 'workspace.open') return { opened: true }
    throw Object.assign(new Error(`unknown method ${name}`), { code: 'unknown_method' })
  }
}
const handlers = {
  'board.canJump': () => ({ jump: JUMP }),
  'board.focusAgent': async (input) => handleFocus({ host: simHost }, input, await parseSources(SOURCES, { available: !!local.reader, reason: local.reason }), routingFetch(local.reader)),
  'board.sources': () => relay.list(),
  'board.get': (input) => relay.get(input),
  'board.get.chunk': (input) => relay.chunk(input),
  'board.stream.open': (input, frame) => relay.open(input, frame),
  'board.stream.keep': (input) => relay.keep(input),
  'board.stream.close': (input) => relay.close(input)
}

async function body(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://sim.invalid')
  try {
    if (url.pathname === '/__sim/push') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(': sim\n\n')
      const frame = url.searchParams.get('frame')
      pushes.set(frame, res)
      req.on('close', () => pushes.delete(frame))
      return
    }
    if (url.pathname === '/__sim/request' && req.method === 'POST') {
      const { frame, name, input } = await body(req)
      const handler = handlers[name]
      let answer
      try {
        if (!handler) throw new RelayError('unknown_method', `no handler ${name}`)
        answer = { output: await handler(input, frame) }
      } catch (err) {
        answer = { error: { code: err.code ?? 'action_failed', message: err.message } }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify(answer))
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end('<!doctype html><title>Orca frame simulator</title><ul>' +
        '<li><a href="/orca-panel/shared/static/index.html">Sidebar panel (orca-panel/shared/static/index.html)</a></li>' +
        '<li><a href="/orca-panel/editor/index.html?file=orca-panel/mock.orcaboard">.orcaboard tab (orca-panel/mock.orcaboard)</a></li></ul>')
    }
    const path = normalize(join(ROOT, decodeURIComponent(url.pathname)))
    if (!path.startsWith(ROOT + sep) || path.includes(`${sep}.git`)) throw Object.assign(new Error('outside'), { status: 404 })
    let data = await readFile(path)
    const type = TYPES[extname(path)] ?? 'application/octet-stream'
    if (type.startsWith('text/html')) data = Buffer.from(data.toString('utf8').replace(/<head>/i, '<head>' + SHIM))
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(data)
  } catch (err) {
    res.writeHead(err.status ?? (err.code === 'ENOENT' ? 404 : 500), { 'content-type': 'text/plain' })
    res.end(String(err.message))
  }
})
server.listen(PORT, '127.0.0.1', () => console.log(`orca_frame_sim: http://127.0.0.1:${PORT}/ (board sources: ${SOURCES}` +
  (local.reader ? `; local reads ${local.reader.path()})` : `; no local reader: ${local.reason})`)))
