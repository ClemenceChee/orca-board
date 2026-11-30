// "Show in Orca": bring Orca to an agent the board shows (a worker or the coordinator), with its workspace
// shown and its terminal focused. The views ask the worker with `board.focusAgent`, since the host methods
// it needs (terminal.focus, workspace.open, workspace.list, terminal.list) are offered to workers only.
//
// What the board knows about an agent is its terminal handle (`terminal_handle` / `assignee_handle` of a
// dispatch, `coordinator_handle(s)` of a run), the worker's worktree (`worktree_id`, "<repo id>::<path>")
// and its task title. In order, focusAgent tries:
//   1. terminal.focus with each handle as it is;
//   2. the workspaces whose path is the worktree's (workspace.list), and in each one the terminal
//      (terminal.list) whose id is the handle, or carries the same terminal uuid (a host prefix), or
//      whose title names the task, then terminal.focus on it;
//   3. workspace.open on the first matched workspace;
//   4. else a message for the view: the terminal is closed, or the agent is not found in this Orca.
// For a run read from a board server (another Orca), workspaces on ssh: and runtime: hosts are tried
// first; for the local source, this machine's. Nothing here reads board data: the caller passes it.

/** The host methods focusAgent uses. terminal.focus is the one a view needs to offer the action at all. */
export const JUMP_METHODS = ['terminal.focus', 'terminal.list', 'workspace.list', 'workspace.open'] as const

export interface JumpHost {
  has?(name: string): boolean
  call(name: string, params: unknown): Promise<any>
}

/** The `orca.host` of a worker, or null on an Orca without the host API. */
export function jumpHost(orca: unknown): JumpHost | null {
  const host = (orca as { host?: JumpHost } | null)?.host
  return host && typeof host.call === 'function' ? host : null
}

const offers = (host: JumpHost | null, name: string): boolean => {
  if (!host) return false
  try {
    return typeof host.has === 'function' ? host.has(name) === true : false
  } catch {
    return false
  }
}

/** Whether this Orca lets the plugin's worker focus a terminal: the views show "Show in Orca" only then. */
export function canJump(host: JumpHost | null): boolean {
  return offers(host, 'terminal.focus')
}

export interface FocusInput {
  kind: 'worker' | 'coordinator'
  /** Terminal handles in the order to try (the local copy's first for a run on several sources). */
  handles: string[]
  /** The worker's worktree: its `worktree_id` ("<repo id>::<path>") or the path alone. */
  worktree: string | null
  /** The task's title, to recognise its terminal by title. */
  title: string | null
  /** The plugin source the run was read from; `remote` when it is a board server (another Orca). */
  remote: boolean
  /** Whether the board shows the agent as running; only changes the message when nothing is found. */
  live: boolean | null
}

export interface FocusAnswer {
  ok: boolean
  /** How far it got: the terminal focused, only its workspace shown, or nothing. */
  shown: 'terminal' | 'workspace' | 'none'
  message: string
}

const HANDLE = /^[A-Za-z0-9_.:@\/-]{1,200}$/
const MAX_HANDLES = 8
const MAX_PATH = 2048
const MAX_TITLE = 300

export class JumpError extends Error {
  code = 'invalid_params'
}

/** Checks what a view sent; anything off the shape is refused, never guessed at. */
export function readFocusInput(input: unknown): FocusInput {
  const i = (input ?? {}) as Record<string, unknown>
  if (i.kind !== 'worker' && i.kind !== 'coordinator') throw new JumpError('kind must be worker or coordinator')
  const raw = i.handles === undefined ? [] : i.handles
  if (!Array.isArray(raw) || raw.length > MAX_HANDLES) throw new JumpError(`handles must be a list of at most ${MAX_HANDLES}`)
  const handles: string[] = []
  for (const h of raw) {
    if (typeof h !== 'string' || !HANDLE.test(h)) throw new JumpError('a terminal handle has an unexpected shape')
    if (!handles.includes(h)) handles.push(h)
  }
  const text = (v: unknown, max: number, name: string): string | null => {
    if (v == null || v === '') return null
    if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw new JumpError(`${name} has an unexpected shape`)
    return v
  }
  const worktree = text(i.worktree, MAX_PATH, 'worktree')
  const title = text(i.title, MAX_TITLE, 'title')
  if (i.remote !== undefined && typeof i.remote !== 'boolean') throw new JumpError('remote must be true or false')
  if (i.live !== undefined && i.live !== null && typeof i.live !== 'boolean') throw new JumpError('live must be true or false')
  if (!handles.length && !worktree) throw new JumpError('nothing to find: no terminal handle and no worktree')
  return { kind: i.kind, handles, worktree, title, remote: i.remote === true, live: typeof i.live === 'boolean' ? i.live : null }
}

/** The path part of a `worktree_id` ("<repo id>::<path>"), or the value itself. */
export function worktreePath(worktree: string | null): string | null {
  if (!worktree) return null
  const i = worktree.indexOf('::')
  const path = (i >= 0 ? worktree.slice(i + 2) : worktree).trim()
  return path || null
}

/** A path as compared: forward slashes, no trailing slash, drive letters and Windows paths in lower case. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    let s = p.replace(/\\/g, '/').replace(/\/+$/, '')
    if (/^[A-Za-z]:\//.test(s) || p.includes('\\')) s = s.toLowerCase()
    return s
  }
  return norm(a) === norm(b)
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const uuidOf = (s: string) => (UUID.exec(s)?.[0] ?? '').toLowerCase()

/** Whether a terminal id Orca lists is one of the handles: the same id, or the same terminal uuid. */
export function sameTerminal(id: string, handle: string): boolean {
  if (id === handle) return true
  const u = uuidOf(handle)
  return !!u && uuidOf(id) === u
}

const isRemoteHost = (hostId: unknown) => typeof hostId === 'string' && /^(ssh|runtime):/.test(hostId)

interface Workspace { id: string; path: string; hostId: string | null }

const codeOf = (err: unknown) => String((err as { code?: unknown })?.code ?? '')

/** Errors that mean the access is missing or not approved yet: said as such, not as "not found". */
const ACCESS = new Set(['capability_denied', 'consent_required'])
export const NEEDS_ACCESS = 'Podwatch needs its new access for this: approve it in Settings → Plugins → Podwatch'
export const DESKTOP_ONLY = 'Only the Orca desktop app can show a terminal'
export const CLOSED = "This agent's terminal is closed"
export const NOT_FOUND = 'Not found in this Orca'

/** Brings Orca to the agent. Never throws for what the host answers: the answer says what happened. */
export async function focusAgent(host: JumpHost | null, input: FocusInput): Promise<FocusAnswer> {
  const who = input.kind === 'coordinator' ? 'the coordinator' : 'this worker'
  if (!canJump(host)) return { ok: false, shown: 'none', message: 'This Orca cannot show a terminal for a plugin; update Orca' }
  const h = host as JumpHost
  let access = false
  let desktopOnly = false
  let movedNot = false
  const call = async (name: string, params: unknown): Promise<any> => {
    try {
      return await h.call(name, params)
    } catch (err) {
      const code = codeOf(err)
      if (ACCESS.has(code)) access = true
      else if (code === 'not_permitted') desktopOnly = true
      return null
    }
  }
  const focus = async (terminalId: string): Promise<boolean> => {
    const r = await call('terminal.focus', { terminalId })
    if (r && r.focused === true) return true
    if (r && r.focused === false) movedNot = true
    return false
  }
  const done = (shown: FocusAnswer['shown'], message: string): FocusAnswer => ({ ok: shown !== 'none', shown, message })

  // 1. The handles as the board has them.
  for (const handle of input.handles) {
    if (await focus(handle)) return done('terminal', `Showing ${who} in Orca`)
    if (access) return done('none', NEEDS_ACCESS)
  }

  // 2. The workspace of its worktree, and the terminal in it.
  const path = worktreePath(input.worktree)
  let matched: Workspace[] = []
  if (path && offers(h, 'workspace.list')) {
    const listed = await call('workspace.list', {})
    const rows: Workspace[] = (Array.isArray(listed?.workspaces) ? listed.workspaces : [])
      .filter((w: any) => w && typeof w.id === 'string' && typeof w.path === 'string' && samePath(w.path, path))
      .map((w: any) => ({ id: w.id, path: w.path, hostId: typeof w.hostId === 'string' ? w.hostId : null }))
    // A run from another Orca: its workspaces as this Orca reaches them (ssh:, runtime:) first.
    const rank = (w: Workspace) => (isRemoteHost(w.hostId) === input.remote ? 0 : 1)
    matched = rows.sort((a, b) => rank(a) - rank(b))
  }
  if (access) return done('none', NEEDS_ACCESS)
  if (matched.length && offers(h, 'terminal.list')) {
    const want = (input.title ?? '').trim().toLowerCase()
    for (const ws of matched) {
      const listed = await call('terminal.list', { workspaceId: ws.id })
      const terms: { id: string; title?: string }[] = (Array.isArray(listed?.terminals) ? listed.terminals : [])
        .filter((t: any) => t && typeof t.id === 'string')
      let hit = terms.find((t) => input.handles.some((handle) => sameTerminal(t.id, handle)))
      if (!hit && want.length >= 4) {
        const titled = terms.filter((t) => typeof t.title === 'string' && t.title.toLowerCase().includes(want))
        if (titled.length === 1) hit = titled[0]
      }
      // A handle already tried as it is would answer the same again.
      if (hit && !input.handles.includes(hit.id) && (await focus(hit.id))) return done('terminal', `Showing ${who} in Orca`)
    }
  }
  if (access) return done('none', NEEDS_ACCESS)

  // 3. Its workspace, without the terminal.
  if (matched.length && offers(h, 'workspace.open')) {
    const r = await call('workspace.open', { workspaceId: matched[0].id })
    if (r && r.opened === true) {
      return done('workspace', input.live === false ? "Opened its workspace; this agent's terminal is closed" : 'Opened its workspace; its terminal is not there any more')
    }
  }
  if (access) return done('none', NEEDS_ACCESS)

  // 4. Nothing to show.
  if (desktopOnly) return done('none', DESKTOP_ONLY)
  if (movedNot) return done('none', 'Orca did not move to the terminal; try again')
  if (input.live === false) return done('none', CLOSED)
  return done('none', input.remote ? `${NOT_FOUND}: the agent runs on another Orca` : input.live ? NOT_FOUND : `${NOT_FOUND}; its terminal may be closed`)
}
