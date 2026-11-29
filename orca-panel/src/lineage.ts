// Pure helpers for the panel: no JSX and no Orca imports, so plain Node can test them
// (node --test src/lineage.test.ts) as well as `orca plugin test`.
import type { BoardDispatch, BoardSnapshot, BoardSourceView, BoardTask } from './protocol'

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

function workerItem(d: BoardDispatch, children: Map<string, BoardDispatch[]>): TreeItem {
  const subs = children.get(d.id) ?? []
  const live = d.presence ? ` · ${d.presence}` : ''
  const item: TreeItem = {
    key: `dispatch:${d.id}`,
    label: d.agent ? `${d.agent} worker` : 'worker',
    description: `${d.status}${live}${d.lastError ? ` · ${d.lastError}` : ''}`,
    icon: d.status === 'failed' ? 'error' : 'agent'
  }
  if (subs.length) item.children = subs.map((s) => workerItem(s, children))
  return item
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
  const taskItem = (t: BoardTask): TreeItem => {
    const kids = [
      ...(byTask.get(t.id) ?? []).map((d) => workerItem(d, byCreator)),
      ...(gatesByTask.get(t.id) ?? []).map(gateItem),
      ...(subtasks.get(t.id) ?? []).map(taskItem)
    ]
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
  return [
    {
      key: `run:${r.id}`,
      label: r.objective,
      description: `coordinator · ${r.id}`,
      icon: 'bot',
      children: [...runGates.map(gateItem), ...roots.map(taskItem)]
    }
  ]
}

export function collectKeys(items: TreeItem[]): string[] {
  const keys: string[] = []
  const walk = (list: TreeItem[]) => {
    for (const i of list) {
      if (i.children?.length) {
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
