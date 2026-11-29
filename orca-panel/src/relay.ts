// The full board's transport inside Orca. Plugin frames have no network, so the board page
// (orca_board/static/index.html) asks this worker for the board API instead of fetching it:
//
//   board.get          one GET of an allowlisted endpoint; large answers come back in chunks
//   board.get.chunk    the next chunk of such an answer
//   board.stream.open  follow /api/events; events are pushed to the asking frame as board.sse
//   board.stream.keep  keep-alive from the frame; a stream nobody keeps is closed
//   board.stream.close stop following
//
// Only the GET endpoints of docs/reference/api.md are reachable, only with their documented
// query parameters, and only on a loopback http server. Answers are passed through as the
// server sent them: the server has already redacted them, and nothing here can turn that off.

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8510'

/** Endpoint -> the query parameters it takes, and the pattern each value must match. */
const RUN = /^[A-Za-z0-9_.:-]{1,128}$/
const INT = /^[0-9]{1,9}$/
export const GET_ENDPOINTS: Record<string, Record<string, RegExp>> = {
  '/api/health': {},
  '/api/snapshot': { run: RUN, messages: INT },
  '/api/history': { run: RUN }
}
export const EVENTS_PARAMS: Record<string, RegExp> = { run: RUN, since: INT }

/** Characters per chunk: well under the 1 MiB answer cap even when JSON escaping doubles them. */
export const CHUNK_CHARS = 200_000
const CHUNK_TTL_MS = 60_000
const REQUEST_TIMEOUT_MS = 20_000
/** A stream whose frame has not called board.stream.keep for this long is closed. */
export const STREAM_LEASE_MS = 45_000
export const MAX_STREAMS = 8
/** Pushes are batched: at most one post per stream per FLUSH_MS, each under MAX_POST_CHARS. */
export const FLUSH_MS = 250
export const MAX_POST_CHARS = 200_000

export class RelayError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const refuse = (message: string) => new RelayError('invalid_params', message)

/** The board server is local by contract: loopback http only, returned as its origin. */
export function loopbackOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 256) return null
  try {
    const url = new URL(value)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.protocol === 'http:' && loopback && !url.username && !url.password) return url.origin
  } catch {
    // not a URL
  }
  return null
}

/** The stored default: falls back to the default address when unset or not loopback. */
export function safeBaseUrl(value: unknown): string {
  return loopbackOrigin(value) ?? DEFAULT_BASE_URL
}

/**
 * The server a frame asked for: its own loopback `baseUrl` (from an .orcaboard file), else the
 * stored default. A baseUrl that is given but not loopback http is refused, never replaced.
 */
export function chooseBase(requested: unknown, stored: string): string {
  if (requested === undefined || requested === null || requested === '') return stored
  const origin = loopbackOrigin(requested)
  if (!origin) throw refuse('baseUrl must be a loopback http address such as http://127.0.0.1:8510')
  return origin
}

/** Builds the URL for an allowlisted request, or throws invalid_params. */
export function buildUrl(base: string, path: unknown, query: unknown, allow: Record<string, Record<string, RegExp>>): string {
  if (typeof path !== 'string' || !Object.prototype.hasOwnProperty.call(allow, path)) {
    throw refuse(`path not allowed: ${String(path).slice(0, 80)}`)
  }
  const params = allow[path]
  const search = new URLSearchParams()
  if (query !== undefined && query !== null) {
    if (typeof query !== 'object' || Array.isArray(query)) throw refuse('query must be an object')
    for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
      const pattern = Object.prototype.hasOwnProperty.call(params, key) ? params[key] : null
      if (!pattern) throw refuse(`query parameter not allowed on ${path}: ${key.slice(0, 40)}`)
      if (typeof value !== 'string' || !pattern.test(value)) throw refuse(`bad value for ${key}`)
      search.set(key, value)
    }
  }
  const q = search.toString()
  return `${base}${path}${q ? '?' + q : ''}`
}

/** One SSE event: its name (default "message") and its data lines joined by newlines. */
export interface SseEvent {
  event: string
  data: string
}

/**
 * Splits an SSE byte stream into complete events, as EventSource does: comments (": ping") and
 * blocks without data (such as "retry: 2000") are not events.
 */
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const blocks = buffer.split(/\r?\n\r?\n/)
  const rest = blocks.pop() ?? ''
  const events: SseEvent[] = []
  for (const block of blocks) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line === '' || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (data.length) events.push({ event: event || 'message', data: data.join('\n') })
  }
  return { events, rest }
}

export interface GetAnswer {
  status: number
  text: string
  /** Set when the answer is longer than one chunk: fetch the rest with board.get.chunk. */
  more?: { id: string; chunks: number }
  error?: string
}

type FetchFn = typeof fetch
type Post = (event: string, payload: unknown, target: string | undefined) => void

interface Stream {
  id: string
  target: string | undefined
  abort: AbortController
  keptAt: number
  queue: SseEvent[]
  timer: ReturnType<typeof setTimeout> | null
}

export interface RelayOptions {
  fetch?: FetchFn
  post: Post
  /** The stored default server address (already loopback-checked). */
  baseUrl: () => Promise<string>
  now?: () => number
}

/** The frame that asked: a request context's `panel` is its id, or an object carrying `id`. */
export function callerId(ctx: unknown): string | undefined {
  const panel = (ctx as { panel?: unknown } | undefined)?.panel
  if (typeof panel === 'string') return panel
  const id = (panel as { id?: unknown } | undefined)?.id
  return typeof id === 'string' ? id : undefined
}

export class Relay {
  private fetch: FetchFn
  private post: Post
  private base: () => Promise<string>
  private now: () => number
  private chunks = new Map<string, { parts: string[]; expires: number }>()
  readonly streams = new Map<string, Stream>()
  private sweeper: ReturnType<typeof setInterval> | null = null
  private seq = 0

  constructor(opts: RelayOptions) {
    this.fetch = opts.fetch ?? ((...args) => fetch(...args))
    this.post = opts.post
    this.base = opts.baseUrl
    this.now = opts.now ?? Date.now
  }

  async get(input: { path?: unknown; query?: unknown; baseUrl?: unknown } | undefined): Promise<GetAnswer> {
    const base = chooseBase(input?.baseUrl, await this.base())
    const url = buildUrl(base, input?.path, input?.query, GET_ENDPOINTS)
    let res: Response
    try {
      res = await this.fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch (err) {
      return { status: 0, text: '', error: `board server not reachable at ${base} (${(err as Error).message})` }
    }
    const text = await res.text()
    if (text.length <= CHUNK_CHARS) return { status: res.status, text }
    const parts: string[] = []
    for (let i = 0; i < text.length; i += CHUNK_CHARS) parts.push(text.slice(i, i + CHUNK_CHARS))
    const id = `g${++this.seq}`
    this.dropExpiredChunks()
    this.chunks.set(id, { parts, expires: this.now() + CHUNK_TTL_MS })
    return { status: res.status, text: parts[0], more: { id, chunks: parts.length } }
  }

  chunk(input: { id?: unknown; index?: unknown } | undefined): { text: string } {
    const entry = typeof input?.id === 'string' ? this.chunks.get(input.id) : undefined
    const index = input?.index
    if (!entry || typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index >= entry.parts.length) {
      throw refuse('unknown or expired chunk')
    }
    const text = entry.parts[index]
    if (index === entry.parts.length - 1) this.chunks.delete(input!.id as string)
    return { text }
  }

  private dropExpiredChunks(): void {
    const now = this.now()
    for (const [id, entry] of this.chunks) if (entry.expires < now) this.chunks.delete(id)
  }

  /** Opens (or replaces) stream `stream` for the frame `target`. Returns once it is set up, not connected. */
  async open(input: { stream?: unknown; run?: unknown; since?: unknown; baseUrl?: unknown } | undefined, target: string | undefined): Promise<{ stream: string }> {
    const id = input?.stream
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw refuse('stream id must be 1-64 letters, digits, _ or -')
    const query: Record<string, string> = {}
    if (input?.run !== undefined) query.run = input.run as string
    if (input?.since !== undefined && input.since !== null) query.since = String(input.since)
    const base = chooseBase(input?.baseUrl, await this.base())
    const url = buildUrl(base, '/api/events', query, { '/api/events': EVENTS_PARAMS })
    this.close({ stream: id })
    if (this.streams.size >= MAX_STREAMS) this.closeOldest()
    const stream: Stream = { id, target, abort: new AbortController(), keptAt: this.now(), queue: [], timer: null }
    this.streams.set(id, stream)
    this.startSweeper()
    void this.pump(stream, url)
    return { stream: id }
  }

  keep(input: { stream?: unknown } | undefined): { alive: boolean } {
    const stream = typeof input?.stream === 'string' ? this.streams.get(input.stream) : undefined
    if (!stream) return { alive: false }
    stream.keptAt = this.now()
    return { alive: true }
  }

  close(input: { stream?: unknown } | undefined): { closed: boolean } {
    const stream = typeof input?.stream === 'string' ? this.streams.get(input.stream) : undefined
    if (!stream) return { closed: false }
    this.streams.delete(stream.id)
    stream.abort.abort()
    if (stream.timer) clearTimeout(stream.timer)
    if (this.streams.size === 0) this.stopSweeper()
    return { closed: true }
  }

  stop(): void {
    for (const id of [...this.streams.keys()]) this.close({ stream: id })
    this.chunks.clear()
    this.stopSweeper()
  }

  /** Closes streams whose frame stopped calling board.stream.keep (closed tab, reloaded frame). */
  sweep(): void {
    const now = this.now()
    for (const stream of [...this.streams.values()]) if (now - stream.keptAt > STREAM_LEASE_MS) this.close({ stream: stream.id })
  }

  private closeOldest(): void {
    let oldest: Stream | null = null
    for (const s of this.streams.values()) if (!oldest || s.keptAt < oldest.keptAt) oldest = s
    if (oldest) this.fail(oldest, 'too many open streams')
  }

  private startSweeper(): void {
    if (this.sweeper) return
    this.sweeper = setInterval(() => this.sweep(), 15_000)
    ;(this.sweeper as { unref?: () => void }).unref?.()
  }

  private stopSweeper(): void {
    if (this.sweeper) clearInterval(this.sweeper)
    this.sweeper = null
  }

  private async pump(stream: Stream, url: string): Promise<void> {
    try {
      const res = await this.fetch(url, { headers: { accept: 'text/event-stream' }, signal: stream.abort.signal })
      if (!res.ok || !res.body) throw new Error(`events answered ${res.status}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = parseSse(buffer)
        buffer = rest
        if (events.length) this.enqueue(stream, events)
      }
      throw new Error('event stream ended')
    } catch (err) {
      if (stream.abort.signal.aborted || this.streams.get(stream.id) !== stream) return
      this.fail(stream, (err as Error).message)
    }
  }

  /** Ends a stream and tells its frame, which reconnects the way the board does after an EventSource error. */
  private fail(stream: Stream, message: string): void {
    this.flush(stream)
    this.close({ stream: stream.id })
    this.post('board.sse', { stream: stream.id, events: [], error: message }, stream.target)
  }

  private enqueue(stream: Stream, events: SseEvent[]): void {
    stream.queue.push(...events)
    if (!stream.timer) stream.timer = setTimeout(() => this.flush(stream), FLUSH_MS)
  }

  private flush(stream: Stream): void {
    if (stream.timer) clearTimeout(stream.timer)
    stream.timer = null
    while (stream.queue.length) {
      const batch: SseEvent[] = []
      let size = 0
      while (stream.queue.length && (batch.length === 0 || size + stream.queue[0].data.length < MAX_POST_CHARS)) {
        const ev = stream.queue.shift()!
        size += ev.data.length + ev.event.length
        batch.push(ev)
      }
      this.post('board.sse', { stream: stream.id, events: batch }, stream.target)
    }
  }
}
