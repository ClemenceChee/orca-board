// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The worker is the only part that talks to the Orca Board server (docs/reference/api.md); no
// view reaches the network or orchestration.db. The full board page (index.html) is plain
// JavaScript and calls the board.get / board.stream.* requests by name.
export {}

/** One run in the run picker. */
export interface BoardRun {
  id: string
  objective: string
  activeWorkers: number
  pendingGates: number
  lastActivity: string | null
}

export interface BoardTask {
  id: string
  parentId: string | null
  title: string
  status: string
  deps: string[]
}

export interface BoardDispatch {
  id: string
  taskId: string
  status: string
  state: string | null
  presence: string | null
  agent: string | null
  creatorDispatchId: string | null
  lastError: string | null
}

export interface BoardGate {
  id: string
  taskId: string | null
  question: string
  status: string
  resolution: string | null
}

/** A message reduced to its routing and subject; bodies never leave the server. */
export interface BoardMessage {
  seq: number
  type: string
  subject: string
  from: string
  to: string
  at: string
}

export type BoardSnapshot =
  | {
      ok: true
      baseUrl: string
      generatedAt: string
      runs: BoardRun[]
      run: (BoardRun & { taskCounts: Record<string, number> }) | null
      tasks: BoardTask[]
      dispatches: BoardDispatch[]
      gates: BoardGate[]
      messages: BoardMessage[]
    }
  | { ok: false; baseUrl: string; error: string }

declare module 'orca' {
  interface PluginRequests {
    /** One run's board from GET /api/snapshot. `run` is a run id or "active". */
    'board.snapshot': { input: { run: string }; output: BoardSnapshot }
    /** Follows GET /api/events for `run` and posts board.changed when something moves. */
    'board.watch': { input: { run: string }; output: { watching: string } }
    /** Full board: one GET of an allowlisted endpoint (src/relay.ts), relayed as the server sent it. */
    'board.get': {
      input: { path: string; query?: Record<string, string>; baseUrl?: string }
      output: { status: number; text: string; more?: { id: string; chunks: number }; error?: string }
    }
    /** Full board: chunk `index` (1-based after the first) of a long board.get answer. */
    'board.get.chunk': { input: { id: string; index: number }; output: { text: string } }
    /** Full board: follow GET /api/events; events arrive as board.sse for this stream id. */
    'board.stream.open': {
      input: { stream: string; run?: string; since?: string; baseUrl?: string }
      output: { stream: string }
    }
    'board.stream.keep': { input: { stream: string }; output: { alive: boolean } }
    'board.stream.close': { input: { stream: string }; output: { closed: boolean } }
  }
  interface PluginPanelEvents {
    /** Posted (debounced) after the event stream reports a change for the watched run. */
    'board.changed': { run: string }
    /** Posted when the event stream drops or comes back. */
    'board.stream': { connected: boolean; error: string | null }
    /** Full board: a batch of SSE events for one stream; `error` set means the stream ended. */
    'board.sse': { stream: string; events: { event: string; data: string }[]; error?: string }
  }
}
