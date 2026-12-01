// The built-in local source (src/local/) against the Python server's golden answers. The fixture database is
// the one phase 1 records the goldens from (tests/fixture_db.py, built here with Python into a temp folder),
// every endpoint and parameter combination of tests/golden/*.json is asked of the local reader, and the
// answers must equal the goldens after the same normalisation (tests/goldens.py normalise): generated_at and
// stats idle_s depend on the clock, health's db on the folder. Also: the event stream (the golden sequence,
// a row inserted into a copy shows up within 2 s, pings, the relay's watchdog stays quiet), read-only
// (writes refused, query_only set), the database file missing ("no runs yet", not an error), and paths.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createLocal, detectSqlite, LocalReader, routingFetch } from '../../orca-panel/src/local/index.ts'
import { SQL_NAMES } from '../../orca-panel/src/local/data.ts'
import { candidates, locateDb } from '../../orca-panel/src/local/paths.ts'
import { pyRound, Resolver, titlePattern } from '../../orca-panel/src/local/board.ts'
import { loadSql } from '../../orca-panel/src/local/data.ts'
import { parseSse, Relay, parseSources, STREAM_SILENCE_MS } from '../../orca-panel/src/relay.ts'

const ROOT = new URL('../../', import.meta.url)
const golden = (name: string) => JSON.parse(readFileSync(new URL(`tests/golden/${name}.json`, ROOT), 'utf8'))
const sqlite = { DatabaseSync }
const tmp = mkdtempSync(join(tmpdir(), 'orca-board-local-'))
const readers: LocalReader[] = []
after(() => {
  readers.forEach((r) => r.close()) // Windows cannot delete a database file that is still open
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
})

const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
let built = 0
/** A fresh copy of the synthetic fixture, built by tests/fixture_db.py (the goldens' own fixture). */
function fixture(): string {
  const path = join(tmp, `orchestration-${++built}.db`)
  const r = spawnSync(PYTHON, [fileURLToPath(new URL('tests/fixture_db.py', ROOT)), path], { encoding: 'utf8' })
  assert.equal(r.status, 0, `building the fixture with ${PYTHON} failed: ${r.error ?? r.stderr}`)
  return path
}

function reader(path: string, opts: Partial<ConstructorParameters<typeof LocalReader>[0]> = {}): LocalReader {
  const r = new LocalReader({ sqlite, dbPath: () => path, ...opts })
  readers.push(r)
  return r
}

/** tests/goldens.py normalise(). */
function normalise(endpoint: string, body: any): any {
  body = JSON.parse(JSON.stringify(body))
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  if ((endpoint === 'snapshot' || endpoint === 'profiles') && 'generated_at' in body) body.generated_at = '<now>'
  if (endpoint === 'snapshot' && body.stats) body.stats.time.idle_s = '<now>'
  if (endpoint === 'health' && 'db' in body) body.db = '<db>'
  return body
}

async function ask(fetchFn: typeof fetch, request: string): Promise<{ status: number; body: any }> {
  const res = await fetchFn('local' + request)
  return { status: res.status, body: JSON.parse(await res.text()) }
}

// ------------------------------------------------------------------------------------------- conformance

for (const endpoint of ['snapshot', 'history', 'health', 'profiles']) {
  test(`every /api/${endpoint} answer equals tests/golden/${endpoint}.json`, async () => {
    const r = reader(fixture())
    const f = routingFetch(r, async () => assert.fail('a local request went to the network'))
    const doc = golden(endpoint)
    assert.ok(doc.answers.length > 0)
    for (const want of doc.answers) {
      const got = await ask(f, want.request)
      assert.equal(got.status, want.status, want.request)
      assert.deepStrictEqual(normalise(endpoint, got.body), want.body, want.request)
    }
  })
}

test('the SQL names are the files in orca_board/sql (the same list as board_sql.SQL_NAMES)', () => {
  const files = readdirSync(new URL('orca_board/sql/', ROOT)).filter((n) => n.endsWith('.sql')).map((n) => n.slice(0, -4)).sort()
  assert.deepEqual([...SQL_NAMES].sort(), files)
  const py = readFileSync(new URL('orca_board/board_sql.py', ROOT), 'utf8')
  const block = py.slice(py.indexOf('SQL_NAMES = ('), py.indexOf(')', py.indexOf('SQL_NAMES = (')))
  assert.deepEqual([...block.matchAll(/"(\w+)"/g)].map((m) => m[1]), [...SQL_NAMES])
})

test('the local source never has SQL of its own: no write statement in src/local, only SELECT files', () => {
  const dir = new URL('../../orca-panel/src/local/', import.meta.url)
  const write = /\b(insert\s+(or\s+\w+\s+)?into|update\s+\w+\s+set|delete\s+from|create\s+(table|index|view|trigger|temp)|drop\s+(table|index|view|trigger)|alter\s+table|replace\s+into|attach\s+(database\s+)?['"?:]|vacuum)\b/i
  for (const name of readdirSync(dir)) {
    const src = readFileSync(new URL(name, dir), 'utf8')
    assert.equal(write.test(src), false, name)
    // The only PRAGMA is query_only=1; the only statements besides the shared SELECTs are BEGIN and COMMIT.
    for (const m of src.matchAll(/PRAGMA\s+\w+\s*=\s*\w+/gi)) assert.equal(m[0], 'PRAGMA query_only=1', name)
  }
})

test('the event stream gives the golden sequence for the golden writes, redacted', async () => {
  const doc = golden('events')
  const path = fixture()
  const r = reader(path, { pollMs: 50 })
  const abort = new AbortController()
  const res = await routingFetch(r)('local' + doc.request, { signal: abort.signal })
  assert.equal(res.status, doc.status)
  const events = await collect(res, async (seen) => {
    if (seen.length === 1) writeGolden(path, doc)
  }, (seen) => seen.at(-1)?.event === 'stats')
  abort.abort()
  const want = doc.events.map((e: any) => ({ event: e.event, data: e.data }))
  const got = events.map((e) => {
    const data = JSON.parse(e.data)
    if (e.event === 'stats') data.time.idle_s = '<now>'
    return { event: e.event, data }
  })
  assert.deepStrictEqual(got, want)
})

/** Reads SSE events from `res` until `done`, calling `onEvent` after each; fails after 5 s. */
async function collect(res: Response, onEvent: (seen: { event: string; data: string }[]) => Promise<void> | void,
  done: (seen: { event: string; data: string }[]) => boolean, limitMs = 5000) {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const seen: { event: string; data: string }[] = []
  let buffer = ''
  const deadline = Date.now() + limitMs
  while (!done(seen)) {
    const left = deadline - Date.now()
    assert.ok(left > 0, `timed out; got ${seen.map((e) => e.event).join(', ')}`)
    const chunk = await Promise.race([reader.read(), new Promise<never>((_, no) => setTimeout(() => no(new Error('timed out')), left))])
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    const { events, rest } = parseSse(buffer)
    buffer = rest
    for (const e of events) {
      seen.push(e)
      await onEvent(seen)
      if (done(seen)) break
    }
  }
  await reader.cancel().catch(() => {})
  return seen
}

/** tests/goldens.py _write_events: the golden writes in one transaction, the fake token joined. */
function writeGolden(path: string, doc: any) {
  const token = doc.fake_token_parts.join('')
  const w = new DatabaseSync(path, { timeout: 5000 } as any)
  try {
    w.exec('BEGIN IMMEDIATE')
    for (const [sql, args] of doc.writes) w.prepare(sql).run(...args.map((a: unknown) => (typeof a === 'string' ? a.replace('{FAKE_TOKEN}', token) : a)))
    w.exec('COMMIT')
  } finally {
    w.close()
  }
}

// ------------------------------------------------------------------------------------------- streams

test('a row inserted into a copy of the fixture arrives as an event within 2 s; pings arrive', async () => {
  const src = fixture()
  const path = join(tmp, 'copy.db')
  copyFileSync(src, path)
  const r = reader(path, { pingMs: 200 })
  const abort = new AbortController()
  const res = await r.fetch('local/api/events?run=all', { signal: abort.signal })
  let insertedAt = 0
  const raw: string[] = []
  const body = res.body!.getReader()
  const decoder = new TextDecoder()
  let message: any = null
  const deadline = Date.now() + 5000
  while (!message && Date.now() < deadline) {
    const { value, done } = await body.read()
    if (done) break
    const text = decoder.decode(value)
    raw.push(text)
    if (!insertedAt && text.includes('event: hello')) {
      const w = new DatabaseSync(path)
      w.prepare("INSERT INTO messages (id, run_id, sequence, type, priority, from_handle, to_handle, subject, body, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run('msg_local_1', 'run_a1a1a1a1a1a1', 1001, 'status', 'normal', 'run:run_a1a1a1a1a1a1', 'run:run_a1a1a1a1a1a1', 'local insert', 'hello', '2026-01-06 10:00:00')
      w.close()
      insertedAt = Date.now()
    }
    const ev = parseSse(raw.join('')).events.find((e) => e.event === 'message')
    if (ev) message = JSON.parse(ev.data)
  }
  const took = Date.now() - insertedAt
  assert.ok(message, 'the inserted message arrived')
  assert.equal(message.sequence, 1001)
  assert.ok(took < 2000, `arrived after ${took} ms`)
  // Keep reading until a ping comes (every 200 ms here).
  while (!raw.join('').includes(': ping\n\n')) {
    const { value, done } = await body.read()
    if (done) break
    raw.push(decoder.decode(value))
  }
  assert.ok(raw.join('').includes(': ping\n\n'), 'a keepalive comment arrived')
  abort.abort()
  const end = await body.read()
  assert.equal(end.done, true, 'the stream ends when the request is aborted')
})

test('through the relay: pings keep the silence watchdog quiet, and its absence trips it', async () => {
  const path = fixture()
  let offset = 0
  const now = () => Date.now() + offset
  const run = async (pingMs: number) => {
    const r = reader(path, { pingMs, pollMs: 20, now })
    const posts: any[] = []
    const relay = new Relay({ fetch: routingFetch(r), post: (event, payload) => posts.push({ event, payload }), sources: async () => parseSources('This desktop = local'), now })
    await relay.open({ stream: 's1' }, 'frame')
    await new Promise((ok) => setTimeout(ok, 150)) // hello
    for (let step = 0; step < 3; step++) {
      offset += STREAM_SILENCE_MS / 2 // 22.5 s on the relay's clock per step: 67.5 s in all
      relay.keep({ stream: 's1' })
      await new Promise((ok) => setTimeout(ok, 120))
      relay.sweep()
    }
    relay.stop()
    return posts.filter((p) => p.payload.error).map((p) => p.payload.error)
  }
  assert.deepEqual(await run(10), [], 'pings every 10 ms: no watchdog error')
  const quiet = await run(10 * 60_000)
  assert.equal(quiet.length, 1)
  assert.match(quiet[0], /no data from the board server/)
})

// ------------------------------------------------------------------------------------------- read-only

test('the connection is read-only: writes are refused by SQLite, and query_only is set', () => {
  const path = fixture()
  const r = reader(path)
  assert.equal(r.answer('/api/health', new URLSearchParams()).status, 200)
  const db = (r as unknown as { db: DatabaseSync }).db
  assert.ok(db, 'the reader opened its connection')
  assert.equal(Object.values(db.prepare('PRAGMA query_only').get()!)[0], 1)
  assert.throws(() => db.exec("UPDATE runs SET objective = 'x'"), /readonly|read-only|query_only/i)
  assert.throws(() => db.exec("INSERT INTO runs (id) VALUES ('x')"), /readonly|read-only|query_only/i)
  // The PRAGMA alone does not make it read-only: the file is opened readOnly too.
  db.exec('PRAGMA query_only=0')
  assert.throws(() => db.exec("DELETE FROM runs"), /readonly/i)
  db.exec('PRAGMA query_only=1')
})

// ------------------------------------------------------------------------------------------- no database yet

test('without orchestration.db: no runs yet, not an error; the runs appear once the file does', async () => {
  const path = join(tmp, 'later', 'orchestration.db')
  const r = reader(path, { pollMs: 30 })
  const snap = r.answer('/api/snapshot', new URLSearchParams())
  assert.equal(snap.status, 200)
  assert.deepEqual({ ...(snap.body as any), generated_at: 'x' }, {
    generated_at: 'x', cursor: { message_seq: 0, task_ts: '', dispatch_ts: '', gate_ts: '' }, runs: [], run: null,
    tasks: [], dispatches: [], gates: [], messages: [], stats: null
  })
  const health = r.answer('/api/health', new URLSearchParams())
  assert.equal(health.status, 200)
  assert.equal((health.body as any).ok, true)
  assert.equal((health.body as any).db_exists, false)
  assert.equal((r.answer('/api/sources', new URLSearchParams()).body as any).sources[0].status, 'live')
  assert.equal(r.answer('/api/history', new URLSearchParams()).status, 404)
  assert.equal(r.answer('/api/snapshot', new URLSearchParams('run=run_x')).status, 404)

  const abort = new AbortController()
  const res = await r.fetch('local/api/events?run=all', { signal: abort.signal })
  assert.equal(res.status, 200)
  const events = await collect(res, (seen) => {
    if (seen.length === 1) {
      const { mkdirSync } = process.getBuiltinModule('node:fs') as typeof import('node:fs')
      mkdirSync(join(tmp, 'later'), { recursive: true })
      copyFileSync(fixture(), path)
    }
  }, (seen) => seen.some((e) => e.event === 'run'))
  abort.abort()
  assert.equal(events[0].event, 'hello')
  assert.ok(events.some((e) => e.event === 'message'), 'the new file\'s messages arrive')
})

// ------------------------------------------------------------------------------------------- redaction

test('the shared redaction cases (tests/golden/redact.json) give Python\'s output through the local source', async () => {
  const path = fixture()
  const cases = golden('redact').cases as { pieces: string[]; want: string }[]
  const w = new DatabaseSync(path)
  cases.forEach((c, i) => w.prepare("INSERT INTO messages (id, run_id, sequence, type, priority, from_handle, to_handle, subject, body, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(`msg_redact_${i}`, 'run_e0e0e0e0e0e0', 5000 + i, 'status', 'normal', 'run:x', 'run:x', 'case', c.pieces.join(''), '2026-01-07 10:00:00'))
  w.close()
  const r = reader(path)
  const snap = r.answer('/api/snapshot', new URLSearchParams('run=run_e0e0e0e0e0e0&messages=2000')).body as any
  const bodies = new Map(snap.messages.map((m: any) => [m.id, m.body]))
  cases.forEach((c, i) => assert.equal(bodies.get(`msg_redact_${i}`), c.want, c.want))
  // And redaction can be turned off only by the code that builds the reader (no setting does it).
  const plain = reader(path, { redact: false }).answer('/api/snapshot', new URLSearchParams('run=run_e0e0e0e0e0e0&messages=2000')).body as any
  assert.equal(plain.messages.find((m: any) => m.id === 'msg_redact_0').body, cases[0].pieces.join(''))
})

// ------------------------------------------------------------------------------------------- support, paths

test('node:sqlite is feature-detected: missing, failing or without DatabaseSync means no local reader', () => {
  assert.ok(detectSqlite().sqlite, 'this Node has node:sqlite')
  for (const getBuiltin of [null, () => undefined, () => ({}), () => { throw new Error('no such module') }]) {
    const support = detectSqlite(getBuiltin as any)
    assert.equal(support.sqlite, null)
    assert.match(support.reason!, /node:sqlite|getBuiltinModule/)
    const made = createLocal(support)
    assert.equal(made.reader, null)
    assert.equal(made.reason, support.reason)
  }
})

test('a local URL never reaches the network, and without a reader it answers 503', async () => {
  const net: string[] = []
  const f = routingFetch(null, async (input) => (net.push(String(input)), new Response('{}')))
  assert.equal((await f('local/api/health')).status, 503)
  await f('http://127.0.0.1:8519/api/health')
  assert.deepEqual(net, ['http://127.0.0.1:8519/api/health'])
})

test('the database is <ORCA_USER_DATA_PATH>/orchestration.db when Orca sets it, else paths.py\'s order', () => {
  const none = () => false
  assert.equal(locateDb('linux', { ORCA_USER_DATA_PATH: '/u/orca' }, '/h', none), '/u/orca/orchestration.db')
  assert.equal(locateDb('darwin', { ORCA_USER_DATA_PATH: '/Users/a/Library/Application Support/orca' }, '/Users/a', () => true),
    '/Users/a/Library/Application Support/orca/orchestration.db', 'even when ~/.orca has one (a stale orcad database)')
  assert.equal(locateDb('win32', { ORCA_USER_DATA_PATH: 'C:\\Users\\a\\AppData\\Roaming\\orca' }, 'C:\\Users\\a', none),
    'C:\\Users\\a\\AppData\\Roaming\\orca\\orchestration.db')
  assert.deepEqual(candidates('darwin', {}, '/Users/a'), ['/Users/a/.orca/orchestration.db', '/Users/a/Library/Application Support/orca/orchestration.db'])
  assert.deepEqual(candidates('win32', { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'C:\\Users\\a'),
    ['C:\\Users\\a\\.orca\\orchestration.db', 'C:\\Users\\a\\AppData\\Roaming\\orca\\orchestration.db'])
  assert.deepEqual(candidates('linux', { XDG_DATA_HOME: '/x', XDG_CONFIG_HOME: '/c', ORCA_USER_DATA: '/o' }, '/h'),
    ['/o/orchestration.db', '/x/Orca/orchestration.db', '/h/.orca/orchestration.db', '/c/orca/orchestration.db'])
  const desk = '/Users/a/Library/Application Support/orca/orchestration.db'
  assert.equal(locateDb('darwin', {}, '/Users/a', (p) => p === desk), desk)
  assert.equal(locateDb('darwin', {}, '/Users/a', none), '/Users/a/.orca/orchestration.db')
})

test('paths.ts gives the same candidates as orca_board/paths.py for every OS', () => {
  const cases: [string, Record<string, string>, string][] = [
    ['linux', {}, '/h'], ['linux', { XDG_DATA_HOME: '/x', XDG_CONFIG_HOME: '/c' }, '/h'],
    ['darwin', { ORCA_USER_DATA_PATH: '/p' }, '/Users/a'], ['win32', { APPDATA: 'D:\\Roam' }, 'C:\\Users\\a'], ['win32', {}, 'C:\\Users\\a']
  ]
  const script = 'import json,sys\nsys.path.insert(0, sys.argv[1])\nfrom orca_board import paths\n' +
    'print(json.dumps([paths.candidates(p, e, h) for p, e, h in json.loads(sys.argv[2])]))'
  const root = fileURLToPath(ROOT)
  const r = spawnSync(PYTHON, ['-c', script, root, JSON.stringify(cases)], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(cases.map(([p, e, h]) => candidates(p, e, h)), JSON.parse(r.stdout))
})

test('titlePattern and pyRound behave like Python\'s title_pattern and round()', () => {
  assert.equal(titlePattern('Probe #12  of   3'), 'probe ## of #')
  assert.equal(titlePattern('   '), null)
  assert.equal(titlePattern(null), null)
  assert.equal(titlePattern('x'.repeat(100))!.length, 80)
  assert.equal(pyRound(1 / 3, 3), 0.333)
  assert.equal(pyRound(0.0625, 3), 0.062) // an exact binary tie: to even, as Python
  assert.equal(pyRound(0.1875, 3), 0.188)
  assert.equal(pyRound(2 / 3, 3), 0.667)
  assert.equal(pyRound(1, 3), 1)
})

// ------------------------------------------------------------------------------------------- the worker

/** A stand-in for the Orca worker API: settings, panel request handlers, posts and the log. */
function fakeOrca(setting: unknown) {
  const handlers = new Map<string, (input: any, ctx?: any) => any>()
  const logs: string[] = []
  const posts: { event: string; payload: any }[] = []
  const orca = {
    settings: { get: async () => setting, onDidChange: () => ({ dispose() {} }) },
    panels: { handle: (name: string, fn: any) => handlers.set(name, fn), post: (event: string, payload: any) => posts.push({ event, payload }) },
    log: (m: string) => logs.push(m)
  }
  return { orca, logs, posts, request: (name: string, input: any = {}) => handlers.get(name)!(input, { panel: 'p1' }) }
}

test('the worker: by default This desktop is the built-in local source, read from ORCA_USER_DATA_PATH', async () => {
  const worker = await import('../../orca-panel/src/worker.ts')
  const dataDir = mkdtempSync(join(tmp, 'userdata-'))
  copyFileSync(fixture(), join(dataDir, 'orchestration.db'))
  const saved = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = dataDir
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => assert.fail('the local source went to the network')) as typeof fetch
  try {
    const host = fakeOrca(undefined)
    worker.default(host.orca as any)
    assert.deepEqual(host.logs, [])
    const listed = await host.request('board.sources')
    assert.deepEqual(listed.sources, [{ id: 's1', label: 'This desktop', address: 'local', kind: 'local' }])
    assert.equal(listed.localAvailable, true)
    const snap = await host.request('board.get', { path: '/api/snapshot', query: { run: 'active', messages: '0' }, source: 's1' })
    assert.equal(snap.status, 200)
    assert.equal(JSON.parse(snap.text).run.id, 'run_a1a1a1a1a1a1')
    const overview = await host.request('board.snapshot', { run: 'active' })
    assert.equal(overview.sources[0].snapshot.ok, true)
    assert.equal(overview.sources[0].snapshot.run.id, 'run_a1a1a1a1a1a1')
    assert.equal(JSON.stringify(overview).includes('"body"'), false, 'the compact panel gets no message bodies')
    worker.deactivate()
  } finally {
    globalThis.fetch = realFetch
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
  }
})

test('the worker: an existing http default setting is kept; without node:sqlite local falls back to 8510', async () => {
  const worker = await import('../../orca-panel/src/worker.ts')
  const seen: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => (seen.push(String(url)), new Response('{"ok": true}'))) as typeof fetch
  const saved = worker.deps.support
  try {
    const kept = fakeOrca('This desktop = http://127.0.0.1:8510')
    worker.default(kept.orca as any)
    const keptList = await kept.request('board.sources')
    assert.deepEqual(keptList.sources, [{ id: 's1', label: 'This desktop', address: 'http://127.0.0.1:8510' }])
    assert.equal(keptList.localAvailable, true, 'the page may offer switching to local')
    worker.deactivate()

    worker.deps.support = () => detectSqlite(() => undefined) // an Orca whose Node has no node:sqlite
    const old = fakeOrca(undefined)
    worker.default(old.orca as any)
    assert.equal(old.logs.length, 1)
    assert.match(old.logs[0], /node:sqlite is not available.*http:\/\/127\.0\.0\.1:8510/)
    const { sources, localAvailable } = await old.request('board.sources')
    assert.equal(localAvailable, false, 'the page then does not offer local')
    assert.equal(sources[0].address, 'http://127.0.0.1:8510')
    assert.match(sources[0].fallback, /node:sqlite/)
    await old.request('board.get', { path: '/api/health', source: 's1' })
    assert.deepEqual(seen, ['http://127.0.0.1:8510/api/health'])
    worker.deactivate()
  } finally {
    worker.deps.support = saved
    globalThis.fetch = realFetch
  }
})

test('a run started from inside a session worker names that worker (tests/test_lineage.py, the same case)', async () => {
  const path = fixture()
  const db = new DatabaseSync(path)
  db.exec("ALTER TABLE dispatch_contexts ADD COLUMN assignee_orca_session_id TEXT")
  db.exec("UPDATE dispatch_contexts SET assignee_orca_session_id = 'sess-docs' WHERE id = 'ctx_a00000000005'")
  db.exec("INSERT INTO runs (id, objective, coordinator_handle, created_at, updated_at) VALUES ('run_5e5510000001', " +
    "'Synthetic: session run', NULL, '2025-06-01 10:30:00', '2025-06-01 10:30:00')")
  db.exec("INSERT INTO run_coordinator_handles VALUES ('run_5e5510000001', 'orca_session_id:sess-docs', '2025-06-01 10:30:00')")
  db.close()
  const r = reader(path)
  const { body } = await ask(routingFetch(r, async () => assert.fail('a local request went to the network')), '/api/snapshot?run=active&messages=0')
  const started = Object.fromEntries(body.runs.map((r: any) => [r.id, r.started_by]))
  assert.deepEqual(started.run_5e5510000001, { run_id: 'run_a1a1a1a1a1a1', dispatch_id: 'ctx_a00000000005', task_id: 'task_a00000000005' })
  assert.deepEqual(started.run_c1c1c1c1c1c1, { run_id: 'run_a1a1a1a1a1a1', dispatch_id: 'ctx_a00000000003', task_id: 'task_a00000000003' })
  assert.equal(started.run_a1a1a1a1a1a1, null)
})

test('a worker terminal is the coordinator in the run it started, the worker elsewhere (board_sql.Resolver)', () => {
  const db = new DatabaseSync(fixture(), { readOnly: true })
  const res = new Resolver({ db, sql: loadSql() })
  const W3 = 'term_00000000-0000-4000-8000-000000000003'
  assert.deepEqual(res.resolve(W3, 'run_c1c1c1c1c1c1'), { kind: 'coordinator', id: 'run_c1c1c1c1c1c1' })
  assert.deepEqual(res.resolve(W3, 'run_a1a1a1a1a1a1'), { kind: 'dispatch', id: 'ctx_a00000000003' })
  assert.deepEqual(res.resolve(W3), { kind: 'dispatch', id: 'ctx_a00000000003' })
  db.close()
})

test('a worker bound as its own run\'s coordinator stays the worker; a terminal reused later did not start a run', async () => {
  const path = fixture()
  const db = new DatabaseSync(path)
  db.exec("INSERT INTO run_coordinator_handles VALUES ('run_a1a1a1a1a1a1', 'term_00000000-0000-4000-8000-000000000001', '2025-06-01 09:59:00')")
  db.exec("INSERT INTO dispatch_contexts (id, run_id, task_id, status, assignee_handle, created_at) VALUES ('ctx_later0000001', " +
    "'run_e0e0e0e0e0e0', NULL, 'dispatched', 'term_00000000-0000-4000-8000-000000000003', '2025-06-03 09:00:00')")
  db.close()
  const ro = new DatabaseSync(path, { readOnly: true })
  assert.deepEqual(new Resolver({ db: ro, sql: loadSql() }).resolve('term_00000000-0000-4000-8000-000000000001', 'run_a1a1a1a1a1a1'),
    { kind: 'dispatch', id: 'ctx_a00000000001' })
  ro.close()
  const r = reader(path)
  const { body } = await ask(routingFetch(r, async () => assert.fail('a local request went to the network')), '/api/snapshot?run=active&messages=0')
  const child = body.runs.find((x: any) => x.id === 'run_c1c1c1c1c1c1')
  assert.deepEqual(child.started_by, { run_id: 'run_a1a1a1a1a1a1', dispatch_id: 'ctx_a00000000003', task_id: 'task_a00000000003' })
  assert.equal(body.runs.find((x: any) => x.id === 'run_a1a1a1a1a1a1').started_by, null, 'not started by its own worker')
})
