// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The worker is the only part that talks to the Orca Board server (docs/API.md); the panel
// never reaches the network or orchestration.db.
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
  }
  interface PluginPanelEvents {
    /** Posted (debounced) after the event stream reports a change for the watched run. */
    'board.changed': { run: string }
    /** Posted when the event stream drops or comes back. */
    'board.stream': { connected: boolean; error: string | null }
  }
}
