// Where the built-in local source finds Orca's orchestration.db. The same order as orca_board/paths.py
// (read it for the sources in Orca's code), with one rule first: inside Orca's own worker,
// ORCA_USER_DATA_PATH is the data folder of the Orca that runs this plugin (Orca sets it to
// app.getPath('userData') for every worker, src/main/plugins/workers/parent-process/plugin-worker-env.ts).
// When it is set it is the answer, even when the file is not there yet (Orca creates it the first time an
// orchestration runs): a stale ~/.orca/orchestration.db of an orcad must never win over it.
//
// Pure functions of (platform, environment, home), so tests can check every OS on any OS.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export const DB_NAME = 'orchestration.db'

type Env = Record<string, string | undefined>

/** Every place Orca may keep orchestration.db, most specific first, no duplicates (orca_board/paths.py). */
export function candidates(platform: string = process.platform, env: Env = process.env, home: string = homedir()): string[] {
  const p = platform === 'win32' ? win32 : posix
  const dirs: string[] = []
  for (const name of ['ORCA_USER_DATA_PATH', 'ORCA_USER_DATA']) if (env[name]) dirs.push(env[name]!)
  // orcad, the background service: the same layout on every OS.
  if (env.XDG_DATA_HOME) dirs.push(p.join(env.XDG_DATA_HOME, 'Orca'))
  dirs.push(p.join(home, '.orca'))
  // The desktop app's Electron userData folder.
  if (platform === 'darwin') dirs.push(p.join(home, 'Library', 'Application Support', 'orca'))
  else if (platform === 'win32') dirs.push(p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'orca'))
  else dirs.push(p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'orca'))
  const out: string[] = []
  for (const d of dirs) {
    const path = p.join(d, DB_NAME)
    if (!out.includes(path)) out.push(path)
  }
  return out
}

/**
 * The database the local source reads: `<ORCA_USER_DATA_PATH>/orchestration.db` when Orca set that
 * variable (whether or not the file exists yet), else the first candidate that exists, else the first
 * candidate (so a "no runs yet" state names a real place).
 */
export function locateDb(platform: string = process.platform, env: Env = process.env, home: string = homedir(),
  exists: (path: string) => boolean = existsSync): string {
  const p = platform === 'win32' ? win32 : posix
  if (env.ORCA_USER_DATA_PATH) return p.join(env.ORCA_USER_DATA_PATH, DB_NAME)
  const found = candidates(platform, env, home)
  return found.find((path) => exists(path)) ?? found[0]
}
