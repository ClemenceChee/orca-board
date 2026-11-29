// Plain Node tests of the full board's relay (src/relay.ts): the path and address allowlist, chunked
// answers, and the SSE relay (events forwarded in batches, errors that make the page reconnect).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildUrl, callerId, chooseBase, CHUNK_CHARS, GET_ENDPOINTS, parseSse, Relay, RelayError, STREAM_LEASE_MS } from '../src/relay.ts'

const BASE = 'http://127.0.0.1:8519'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function relayWith(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, now = () => Date.now()) {
  const posts: { event: string; payload: any; target: string | undefined }[] = []
  const relay = new Relay({
    fetch: fetchImpl as typeof fetch,
    post: (event, payload, target) => posts.push({ event, payload, target }),
    baseUrl: async () => BASE,
    now
  })
  return { relay, posts }
}

const isRefusal = (err: unknown) => err instanceof RelayError && err.code === 'invalid_params'

test('board.get reaches only the documented GET endpoints with their documented parameters', async () => {
  const seen: string[] = []
  const { relay } = relayWith(async (url) => (seen.push(url), json({ ok: true })))
  const ok = await relay.get({ path: '/api/snapshot', query: { run: 'run_a', messages: '500' } })
  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.text), { ok: true })
  await relay.get({ path: '/api/health' })
  await relay.get({ path: '/api/history', query: { run: 'active' } })
  assert.deepEqual(seen, [`${BASE}/api/snapshot?run=run_a&messages=500`, `${BASE}/api/health`, `${BASE}/api/history?run=active`])

  for (const bad of [
    { path: '/api/events' }, // a stream, only through board.stream.open
    { path: '/' },
    { path: '/vendor/d3.min.js' },
    { path: '/api/snapshot/../health' },
    { path: 'http://example.com/api/health' },
    { path: '//example.com/api/health' },
    { path: '/api/nope' },
    { path: 42 },
    { path: '/api/snapshot', query: { run: 'run_a', extra: '1' } },
    { path: '/api/snapshot', query: { run: '../etc' } },
    { path: '/api/snapshot', query: { messages: '5; drop' } },
    { path: '/api/snapshot', query: { run: ['a'] } },
    { path: '/api/health', query: { run: 'run_a' } }
  ]) {
    await assert.rejects(relay.get(bad as any), isRefusal, JSON.stringify(bad))
  }
  assert.equal(seen.length, 3, 'a refused request never reaches the network')
})

test('a baseUrl that is not loopback http is refused, never proxied', async () => {
  const seen: string[] = []
  const { relay } = relayWith(async (url) => (seen.push(url), json({})))
  for (const baseUrl of ['http://example.com:8510', 'https://127.0.0.1:8510', 'http://10.0.0.5:8510', 'file:///etc/passwd',
    'http://user:pw@127.0.0.1:8510', 'http://127.0.0.1.example.com:8510', 'javascript:alert(1)', 5]) {
    await assert.rejects(relay.get({ path: '/api/health', baseUrl }), isRefusal, String(baseUrl))
    await assert.rejects(relay.open({ stream: 's1', baseUrl }, undefined), isRefusal, String(baseUrl))
  }
  assert.deepEqual(seen, [])
  await relay.get({ path: '/api/health', baseUrl: 'http://localhost:8520/ignored/path' })
  assert.deepEqual(seen, ['http://localhost:8520/api/health'])
  assert.equal(chooseBase(undefined, BASE), BASE)
  assert.equal(chooseBase('http://[::1]:9000', BASE), 'http://[::1]:9000')
  assert.throws(() => buildUrl(BASE, '/api/health', 'run=x', GET_ENDPOINTS), isRefusal)
})

test('an unreachable server answers status 0 with the address, not an exception', async () => {
  const { relay } = relayWith(async () => { throw new TypeError('fetch failed') })
  const a = await relay.get({ path: '/api/health' })
  assert.equal(a.status, 0)
  assert.match(a.error!, /not reachable at http:\/\/127\.0\.0\.1:8519/)
})

test('long answers come back in chunks that rebuild the exact text', async () => {
  const body = JSON.stringify({ messages: Array.from({ length: 300 }, (_, i) => ({ i, body: 'x'.repeat(2000) })) })
  assert.ok(body.length > CHUNK_CHARS * 2)
  const { relay } = relayWith(async () => new Response(body, { status: 200 }))
  const first = await relay.get({ path: '/api/history', query: { run: 'run_a' } })
  assert.ok(first.more && first.more.chunks >= 3)
  let text = first.text
  for (let i = 1; i < first.more!.chunks; i++) text += relay.chunk({ id: first.more!.id, index: i }).text
  assert.equal(text, body)
  assert.throws(() => relay.chunk({ id: first.more!.id, index: 1 }), isRefusal, 'chunks are dropped once read')
  assert.throws(() => relay.chunk({ id: 'nope', index: 1 }), isRefusal)
})

test('parseSse keeps names and data, joins data lines and skips pings and data-less blocks', () => {
  const { events, rest } = parseSse('retry: 2000\n\nevent: hello\ndata: {"cursor":1}\n\n: ping\n\nevent: message\ndata: {"a":\ndata: 1}\n\ndata: plain\n\nevent: ta')
  assert.deepEqual(events, [
    { event: 'hello', data: '{"cursor":1}' },
    { event: 'message', data: '{"a":\n1}' },
    { event: 'message', data: 'plain' }
  ])
  assert.equal(rest, 'event: ta')
})

/** A fake /api/events: the test writes SSE text into it and can end it. */
function sseServer() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const urls: string[] = []
  const signals: AbortSignal[] = []
  const enc = new TextEncoder()
  const fetchImpl = async (url: string, init?: RequestInit) => {
    urls.push(url)
    if (init?.signal) signals.push(init.signal)
    const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c } })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  return {
    fetchImpl,
    urls,
    signals,
    write: (text: string) => controller.enqueue(enc.encode(text)),
    end: () => controller.close()
  }
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

test('board.stream relays /api/events to the frame that opened it, in batches', async () => {
  const server = sseServer()
  const { relay, posts } = relayWith(server.fetchImpl)
  await relay.open({ stream: 'es1', run: 'run_a', since: '7' }, 'frame-1')
  await tick()
  assert.deepEqual(server.urls, [`${BASE}/api/events?run=run_a&since=7`])
  server.write('event: hello\ndata: {"cursor":{}}\n\n')
  server.write('event: message\ndata: {"sequence":8,"body":"[redacted:github-token]"}\n\n: ping\n\nevent: task\ndata: {"id":"t1"}\n\n')
  await tick(400)
  assert.equal(posts.length, 1, 'one post for the burst')
  assert.equal(posts[0].event, 'board.sse')
  assert.equal(posts[0].target, 'frame-1')
  assert.equal(posts[0].payload.stream, 'es1')
  assert.deepEqual(posts[0].payload.events.map((e: any) => e.event), ['hello', 'message', 'task'])
  assert.equal(JSON.parse(posts[0].payload.events[1].data).body, '[redacted:github-token]', 'passed through as the server sent it')
  relay.stop()
})

test('a stream that ends tells its frame, which reconnects with a new stream', async () => {
  const server = sseServer()
  const { relay, posts } = relayWith(server.fetchImpl)
  await relay.open({ stream: 'es1', run: 'all' }, 'frame-1')
  await tick()
  server.write('event: hello\ndata: {}\n\n')
  server.end()
  await tick(50)
  const last = posts[posts.length - 1]
  assert.equal(last.payload.stream, 'es1')
  assert.match(last.payload.error, /ended/)
  assert.deepEqual(posts.flatMap((p) => p.payload.events.map((e: any) => e.event)), ['hello'], 'queued events are flushed before the error')
  assert.equal(relay.keep({ stream: 'es1' }).alive, false, 'the ended stream is gone')
  // The page reconnects (as it does after an EventSource error) by opening a new stream.
  await relay.open({ stream: 'es2', run: 'all', since: '9' }, 'frame-1')
  await tick()
  assert.equal(server.urls[1], `${BASE}/api/events?run=all&since=9`)
  assert.equal(relay.keep({ stream: 'es2' }).alive, true)
  relay.stop()
})

test('a server error and a refused connection both end the stream with an error post', async () => {
  const { relay, posts } = relayWith(async () => new Response('busy', { status: 503 }))
  await relay.open({ stream: 'es1' }, 'f')
  await tick(10)
  assert.match(posts[0].payload.error, /503/)
  const down = relayWith(async () => { throw new TypeError('connect ECONNREFUSED') })
  await down.relay.open({ stream: 'es1' }, 'f')
  await tick(10)
  assert.match(down.posts[0].payload.error, /ECONNREFUSED/)
})

test('closing or reopening a stream aborts its connection; streams nobody keeps are swept', async () => {
  let now = 1_000_000
  const server = sseServer()
  const { relay, posts } = relayWith(server.fetchImpl, () => now)
  await relay.open({ stream: 'es1' }, 'f')
  await relay.open({ stream: 'es1' }, 'f') // same id again: the old connection goes
  await tick()
  assert.equal(server.signals[0].aborted, true)
  assert.equal(relay.close({ stream: 'es1' }).closed, true)
  assert.equal(server.signals[1].aborted, true)
  assert.equal(relay.close({ stream: 'es1' }).closed, false)

  await relay.open({ stream: 'kept' }, 'f')
  await relay.open({ stream: 'dropped' }, 'g')
  now += STREAM_LEASE_MS - 1000
  relay.keep({ stream: 'kept' })
  now += 2000
  relay.sweep()
  assert.deepEqual([...relay.streams.keys()], ['kept'])
  assert.equal(posts.filter((p) => p.payload.error).length, 0, 'closing is silent; only failures post an error')
  await assert.rejects(relay.open({ stream: 'bad id!' }, 'f'), isRefusal)
  await assert.rejects(relay.open({ stream: 's', run: 'a b' }, 'f'), isRefusal)
  relay.stop()
  assert.equal(relay.streams.size, 0)
})

test('callerId reads the asking frame from a request context', () => {
  assert.equal(callerId({ panel: 'p1' }), 'p1')
  assert.equal(callerId({ panel: { id: 'p2', surface: 'editor', contributionId: 'board' } }), 'p2')
  assert.equal(callerId({}), undefined)
  assert.equal(callerId(undefined), undefined)
})
