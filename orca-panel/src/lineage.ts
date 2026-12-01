// Pure helpers for the panel: no JSX and no Orca imports, so plain Node can test them
// (node --test src/lineage.test.ts) as well as `orca plugin test`.
import type { BoardDispatch, BoardRun, BoardSnapshot, BoardSourceView, BoardTask, FocusRequest } from './protocol'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export function statusTone(status: string | null | undefined): Tone {
  switch (status) {
    case 'completed':
    case 'succeeded':
    case 'done':
    case 'resolved':
      return 'success'
    case 'failed':
    case 'error':
    case 'abandoned':
      return 'danger'
    case 'blocked':
    case 'pending':
    case 'open':
      return 'warning'
    case 'dispatched':
    case 'running':
    case 'in_progress':
    case 'ready':
    case 'starting':
      return 'accent'
    default:
      return 'neutral'
  }
}

export interface TreeItem {
  key: string
  label: string
  description?: string
  icon?: string
  children?: TreeItem[]
}

/** Runs started from inside a worker, by that worker's dispatch id. */
type Started = Map<string, BoardRun[]>
const NONE: Started = new Map()

/** A run started from inside a worker: a leaf under that worker (the board draws it as a card there). */
function startedItem(r: BoardRun): TreeItem {
  return { key: `subrun:${r.id}`, label: `run: ${r.objective}`, description: `started here · ${r.activeWorkers} active`, icon: 'bot' }
}

function workerItem(d: BoardDispatch, children: Map<string, BoardDispatch[]>, started: Started = NONE): TreeItem {
  const subs = children.get(d.id) ?? []
  // Orca leaves worker_presence at 'working' after a dispatch settles: show presence only while the worker runs.
  const live = workerLive(d) && d.presence ? ` · ${d.presence}` : ''
  const item: TreeItem = {
    key: `dispatch:${d.id}`,
    label: d.agent ? `${d.agent} worker` : 'worker',
    description: `${d.status}${live}${d.lastError ? ` · ${d.lastError}` : ''}`,
    icon: d.status === 'failed' ? 'error' : 'agent'
  }
  const kids = foldDone(`dispatch:${d.id}`, subs.map((s) => [s, workerItem(s, children, started), workerDone(s, children, started)]))
  const runs = (started.get(d.id) ?? []).map(startedItem)
  if (kids.length || runs.length) item.children = [...runs, ...kids]
  return item
}

/** A dispatch that finished cleanly, runs nothing below it and started no run: folded into its parent's "N done" item. */
function workerDone(d: BoardDispatch, children: Map<string, BoardDispatch[]>, started: Started = NONE): boolean {
  return !workerLive(d) && (d.status === 'completed' || d.state === 'succeeded') && !started.has(d.id) &&
    (children.get(d.id) ?? []).every((s) => workerDone(s, children, started))
}

const DONE_PREFIX = 'done:'

/**
 * Folds finished children into one collapsed "N done" item at the end, as the board folds finished
 * work into "N done" chips. Live, failed and open children stay in place.
 */
function foldDone<T>(parentKey: string, kids: [T, TreeItem, boolean?][]): TreeItem[] {
  const open = kids.filter(([, , done]) => !done).map(([, i]) => i)
  const done = kids.filter(([, , done]) => done).map(([, i]) => i)
  if (!done.length) return open
  return [...open, { key: `${DONE_PREFIX}${parentKey}`, label: `${done.length} done`, icon: 'check', children: done }]
}

/** Builds the lineage tree: coordinator → tasks (by parent) → workers (by creator) and gates. */
export function lineage(snap: Extract<BoardSnapshot, { ok: true }>): TreeItem[] {
  if (!snap.run) return []
  const taskIds = new Set(snap.tasks.map((t) => t.id))
  const subtasks = new Map<string, BoardTask[]>()
  const roots: BoardTask[] = []
  for (const t of snap.tasks) {
    if (t.parentId && taskIds.has(t.parentId)) {
      subtasks.set(t.parentId, [...(subtasks.get(t.parentId) ?? []), t])
    } else roots.push(t)
  }
  const dispatchIds = new Set(snap.dispatches.map((d) => d.id))
  const byCreator = new Map<string, BoardDispatch[]>()
  const byTask = new Map<string, BoardDispatch[]>()
  for (const d of snap.dispatches) {
    if (d.creatorDispatchId && dispatchIds.has(d.creatorDispatchId)) {
      byCreator.set(d.creatorDispatchId, [...(byCreator.get(d.creatorDispatchId) ?? []), d])
    } else byTask.set(d.taskId, [...(byTask.get(d.taskId) ?? []), d])
  }
  const started: Started = new Map()
  for (const r of snap.runs) {
    if (r.startedBy && r.startedBy.run === snap.run.id) started.set(r.startedBy.dispatch, [...(started.get(r.startedBy.dispatch) ?? []), r])
  }
  const gatesByTask = new Map<string, typeof snap.gates>()
  const runGates: typeof snap.gates = []
  for (const g of snap.gates) {
    if (g.taskId && taskIds.has(g.taskId)) gatesByTask.set(g.taskId, [...(gatesByTask.get(g.taskId) ?? []), g])
    else runGates.push(g)
  }
  const gateItem = (g: (typeof snap.gates)[number]): TreeItem => ({
    key: `gate:${g.id}`,
    label: `gate: ${g.question}`,
    description: g.resolution ? `${g.status} · ${g.resolution}` : g.status,
    icon: g.status === 'pending' ? 'warning' : 'flag'
  })
  const taskDone = (t: BoardTask): boolean =>
    t.status === 'completed' &&
    (byTask.get(t.id) ?? []).every((d) => workerDone(d, byCreator, started)) &&
    (gatesByTask.get(t.id) ?? []).every((g) => g.status !== 'pending') &&
    (subtasks.get(t.id) ?? []).every(taskDone)
  const taskItem = (t: BoardTask): TreeItem => {
    const kids = foldDone<unknown>(`task:${t.id}`, [
      ...(byTask.get(t.id) ?? []).map((d): [unknown, TreeItem, boolean] => [d, workerItem(d, byCreator, started), workerDone(d, byCreator, started)]),
      ...(gatesByTask.get(t.id) ?? []).map((g): [unknown, TreeItem, boolean] => [g, gateItem(g), false]),
      ...(subtasks.get(t.id) ?? []).map((c): [unknown, TreeItem, boolean] => [c, taskItem(c), taskDone(c)])
    ])
    const item: TreeItem = {
      key: `task:${t.id}`,
      label: t.title,
      description: t.status,
      icon: t.status === 'completed' ? 'check' : t.status === 'failed' ? 'error' : 'blocks'
    }
    if (kids.length) item.children = kids
    return item
  }
  const r = snap.run
  // A run started from inside a worker of another run: that run first, as the board draws it left of the coordinator.
  const from: TreeItem[] = r.startedBy
    ? [{ key: `from:${r.startedBy.run}`, label: `started from: ${snap.runs.find((x) => x.id === r.startedBy!.run)?.objective ?? r.startedBy.run}`,
        description: `worker ${r.startedBy.dispatch}`, icon: 'bot' }]
    : []
  return [
    {
      key: `run:${r.id}`,
      label: r.objective,
      description: `coordinator · ${r.id}`,
      icon: 'bot',
      children: [...from, ...runGates.map(gateItem), ...foldDone<BoardTask>(`run:${r.id}`, roots.map((t) => [t, taskItem(t), taskDone(t)]))]
    }
  ]
}

export function collectKeys(items: TreeItem[]): string[] {
  const keys: string[] = []
  const walk = (list: TreeItem[]) => {
    for (const i of list) {
      // "N done" items start folded, like the board's done chips.
      if (i.children?.length && !i.key.slice(i.key.indexOf('/') + 1).startsWith(DONE_PREFIX)) {
        keys.push(i.key)
        walk(i.children)
      }
    }
  }
  walk(items)
  return keys
}

/** Prefixes every key of a tree, so trees from several sources can share one Tree control. */
export function prefixKeys(items: TreeItem[], prefix: string): TreeItem[] {
  return items.map((i) => ({ ...i, key: `${prefix}/${i.key}`, ...(i.children ? { children: prefixKeys(i.children, prefix) } : {}) }))
}

/**
 * The compact tree for several board sources: one top-level item per source (label, address, live or
 * unreachable), each holding that source's lineage tree.
 */
export function sourceTree(sources: BoardSourceView[], live: Record<string, boolean>): TreeItem[] {
  return sources.map((src) => {
    const snap = src.snapshot
    if (!snap.ok) {
      return { key: `source:${src.id}`, label: src.label, description: `unreachable · ${src.address ?? 'address refused'}`, icon: 'error' }
    }
    const state = live[src.id] ? 'live' : 'idle'
    const item: TreeItem = {
      key: `source:${src.id}`,
      label: src.label,
      description: `${state} · ${src.address}${snap.run ? '' : ' · no runs yet'}`,
      icon: 'database'
    }
    const kids = prefixKeys(lineage(snap), src.id)
    if (kids.length) item.children = kids
    return item
  })
}

const FINAL_STATES = ['succeeded', 'failed', 'stopped', 'abandoned', 'stop_unknown', 'done']

/** Whether a worker is running, by the board page's own rule (index.html isRunning). */
export function workerLive(d: BoardDispatch): boolean {
  return d.state === 'starting' || d.state === 'ready' || (d.presence === 'working' && !FINAL_STATES.includes(d.state ?? ''))
}

/**
 * "Show in Orca" for a compact tree item: the coordinator (the run item), a worker, or a task (its
 * current worker, else its latest). Null for anything else (a source, a gate, a task never dispatched).
 */
export function focusFor(sources: BoardSourceView[], key: string): FocusRequest | null {
  const slash = key.indexOf('/')
  if (slash <= 0) return null
  const src = sources.find((s) => s.id === key.slice(0, slash))
  const snap = src?.snapshot
  if (!src || !snap || !snap.ok || !snap.run) return null
  const rest = key.slice(slash + 1)
  const colon = rest.indexOf(':')
  const kind = rest.slice(0, colon)
  const id = rest.slice(colon + 1)
  const base = { source: src.id, run: snap.run.id }
  if (kind === 'run') {
    if (!snap.run.coordinatorHandles.length) return null
    return { ...base, kind: 'coordinator', handles: snap.run.coordinatorHandles, live: null }
  }
  let d: BoardDispatch | undefined
  if (kind === 'dispatch') d = snap.dispatches.find((x) => x.id === id)
  // A started run's coordinator is the worker's own terminal: show that worker.
  else if (kind === 'subrun') d = snap.dispatches.find((x) => x.id === snap.runs.find((r) => r.id === id)?.startedBy?.dispatch)
  else if (kind === 'task') {
    const mine = snap.dispatches.filter((x) => x.taskId === id)
    d = mine.find(workerLive) ?? mine[mine.length - 1]
  }
  if (!d || (!d.handles.length && !d.worktree)) return null
  const task = snap.tasks.find((t) => t.id === d!.taskId)
  return { ...base, kind: 'worker', handles: d.handles, worktree: d.worktree, title: task?.title ?? null, agent: d.agent, dispatch: d.id, live: workerLive(d) }
}
