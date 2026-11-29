// The plugin's own worker: the only part of this plugin that talks to the Orca Board server.
// It reads the T2 API (docs/API.md: /api/snapshot and /api/events) and nothing else, so the
// panel has no second data path to orchestration.db. Orca transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import type { BoardMessage, BoardSnapshot } from './protocol'

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8510'
/** Storage key that overrides the server address, e.g. http://127.0.0.1:8519 for dev/mock_api.py. */
export const BASE_URL_KEY = 'baseUrl'
const MESSAGES = 12
const DEBOUNCE_MS = 400
const RETRY_MS = [1000, 2000, 5000, 10000]

type Json = Record<string, any>

/** The board server is local by contract; refuse anything that is not loopback http. */
export function safeBaseUrl(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_BASE_URL
  try {
    const url = new URL(value)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.protocol === 'http:' && loopback) return url.origin
  } catch {
    // fall through
  }
  return DEFAULT_BASE_URL
}

async function baseUrl(orca: OrcaWorkerApi): Promise<string> {
  return safeBaseUrl(await orca.storage.get(BASE_URL_KEY))
}

function refLabel(ref: Json | undefined, fallback: string): string {
  if (!ref) return fallback
  if (ref.kind === 'coordinator') return 'coordinator'
  if (ref.kind === 'dispatch') return String(ref.id)
  return 'unknown'
}

function clip(text: unknown, max: number): string {
  const s = typeof text === 'string' ? text : text == null ? '' : String(text)
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** Shapes a /api/snapshot answer into what the panel draws. Message bodies are dropped here. */
export function toSnapshot(base: string, data: Json): BoardSnapshot {
  const run = (r: Json) => ({
    id: String(r.id),
    objective: clip(r.objective || r.id, 200),
    activeWorkers: Number(r.active_workers) || 0,
    pendingGates: Number(r.pending_gates) || 0,
    lastActivity: r.last_activity ?? null
  })
  const messages: BoardMessage[] = (data.messages ?? []).slice(-MESSAGES).map((m: Json) => ({
    seq: Number(m.sequence),
    type: String(m.type ?? ''),
    subject: clip(m.subject, 160),
    from: refLabel(m.from, String(m.from_handle ?? '')),
    to: refLabel(m.to, String(m.to_handle ?? '')),
    at: String(m.created_at ?? '')
  }))
  return {
    ok: true,
    baseUrl: base,
    generatedAt: String(data.generated_at ?? ''),
    runs: (data.runs ?? []).map(run),
    run: data.run ? { ...run(data.run), taskCounts: data.run.task_counts ?? {} } : null,
    tasks: (data.tasks ?? []).map((t: Json) => ({
      id: String(t.id),
      parentId: t.parent_id ?? null,
      title: clip(t.display_name || t.title || t.id, 200),
      status: String(t.status ?? ''),
      deps: Array.isArray(t.deps) ? t.deps.map(String) : []
    })),
    dispatches: (data.dispatches ?? []).map((d: Json) => ({
      id: String(d.id),
      taskId: String(d.task_id ?? ''),
      status: String(d.status ?? ''),
      state: d.state ?? null,
      presence: d.presence ?? null,
      agent: d.agent ?? null,
      creatorDispatchId: d.creator_dispatch_id ?? null,
      lastError: d.last_error ? clip(d.last_error, 200) : null
    })),
    gates: (data.gates ?? []).map((g: Json) => ({
      id: String(g.id),
      taskId: g.task_id ?? null,
      question: clip(g.question, 200),
      status: String(g.status ?? ''),
      resolution: g.resolution ? clip(g.resolution, 200) : null
    })),
    messages
  }
}

export async function fetchSnapshot(base: string, runId: string): Promise<BoardSnapshot> {
  const url = `${base}/api/snapshot?run=${encodeURIComponent(runId || 'active')}&messages=${MESSAGES}`
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' } })
    if (res.status === 404) return { ok: false, baseUrl: base, error: `unknown run ${runId}` }
    if (!res.ok) return { ok: false, baseUrl: base, error: `board server answered ${res.status}` }
    return toSnapshot(base, (await res.json()) as Json)
  } catch (err) {
    return { ok: false, baseUrl: base, error: `board server not reachable at ${base} (${(err as Error).message})` }
  }
}

/** Splits an SSE byte stream into event names; data is not needed, a change means re-read. */
export function sseEventNames(buffer: string): { names: string[]; rest: string } {
  const blocks = buffer.split(/\r?\n\r?\n/)
  const rest = blocks.pop() ?? ''
  const names: string[] = []
  for (const block of blocks) {
    let name = 'message'
    let hasField = false
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':') || line === '') continue
      hasField = true
      if (line.startsWith('event:')) name = line.slice(6).trim()
    }
    if (hasField) names.push(name)
  }
  return { names, rest }
}

const CHANGE_EVENTS = new Set(['message', 'task', 'dispatch', 'gate', 'run'])

class Watcher {
  private abort: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  run = ''
  private orca: OrcaWorkerApi

  constructor(orca: OrcaWorkerApi) {
    this.orca = orca
  }

  async watch(run: string): Promise<void> {
    if (this.abort && this.run === run) return
    this.stop()
    this.run = run
    void this.connect(0)
  }

  private async connect(attempt: number): Promise<void> {
    const abort = new AbortController()
    this.abort = abort
    const base = await baseUrl(this.orca)
    const url = `${base}/api/events?run=${encodeURIComponent(this.run === 'active' ? 'all' : this.run)}`
    try {
      const res = await fetch(url, { headers: { accept: 'text/event-stream' }, signal: abort.signal })
      if (!res.ok || !res.body) throw new Error(`events answered ${res.status}`)
      this.orca.panels.post('board.stream', { connected: true, error: null })
      attempt = 0
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { names, rest } = sseEventNames(buffer)
        buffer = rest
        if (names.some((n) => CHANGE_EVENTS.has(n))) this.changed()
      }
      throw new Error('event stream ended')
    } catch (err) {
      if (abort.signal.aborted || this.abort !== abort) return
      this.orca.panels.post('board.stream', { connected: false, error: (err as Error).message })
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]
      this.retry = setTimeout(() => void this.connect(attempt + 1), wait)
    }
  }

  private changed(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.orca.panels.post('board.changed', { run: this.run })
    }, DEBOUNCE_MS)
  }

  stop(): void {
    this.abort?.abort()
    this.abort = null
    if (this.timer) clearTimeout(this.timer)
    if (this.retry) clearTimeout(this.retry)
    this.timer = this.retry = null
  }
}

let watcher: Watcher | null = null

export default function activate(orca: OrcaWorkerApi): void {
  watcher = new Watcher(orca)
  const w = watcher
  orca.panels.handle('board.snapshot', async ({ run }) => fetchSnapshot(await baseUrl(orca), run))
  orca.panels.handle('board.watch', async ({ run }) => {
    await w.watch(run || 'active')
    return { watching: w.run }
  })
}

export function deactivate(): void {
  watcher?.stop()
  watcher = null
}
