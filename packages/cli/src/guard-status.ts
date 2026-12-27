// `veilio guard status` (spec 069 T025, research R12): where the guard is
// installed, and in which of this project's sessions of the last day it ran.
// Codex skips hooks nobody has trusted without saying so, so its own session
// logs are read, to find the sessions the guard has nothing of.
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { codexSession, loadSession } from '@veilio-inc/guard'
import type { Io } from './commands.js'
import { codexInstalled } from './guard-install-codex.js'
import { copilotInstalled, realDeps, type GuardDeps } from './guard-install.js'
import { printable } from './reservations.js'
import { STORE_DIR, findProjectRoot } from './store.js'

/** The guard keeps a session's state this long after its last event. */
const DAY_MS = 24 * 3600_000

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const changed = (path: string): number => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** The Codex sessions in `root` whose log changed in the last day. A log is
 *  filed by the day its session began: those of the last seven are read. */
function codexSessions(codexHome: string, root: string, now: number): Map<string, number> {
  const found = new Map<string, number>()
  for (let day = 0; day < 7; day++) {
    const d = new Date(now - day * DAY_MS)
    const two = (n: number) => String(n).padStart(2, '0')
    const dir = join(
      codexHome,
      'sessions',
      String(d.getFullYear()),
      two(d.getMonth() + 1),
      two(d.getDate())
    )
    for (const name of list(dir)) {
      const log = join(dir, name)
      const at = changed(log)
      if (!name.endsWith('.jsonl') || now - at > DAY_MS) continue
      const s = codexSession(log)
      if (!s) continue
      let cwd = s.cwd
      try {
        cwd = realpathSync(cwd)
      } catch {
        // the folder is gone; its name still tells
      }
      if (cwd === root || cwd.startsWith(root + sep))
        found.set(s.session, Math.max(at, found.get(s.session) ?? 0))
    }
  }
  return found
}

export function runGuardStatus(io: Io, deps: GuardDeps = realDeps, now = Date.now()): number {
  const home = io.home ?? homedir()
  const root = realpathSync(findProjectRoot(io.cwd))
  const installed = { copilot: copilotInstalled(home, deps), codex: codexInstalled(home, deps) }
  const say = (is: boolean) => (is ? 'installed' : 'not installed')
  io.stdout(`Copilot: ${say(installed.copilot)}\nCodex: ${say(installed.codex)}\n`)

  const lines: { at: number; text: string }[] = []
  const add = (agent: string, at: number, text: string) =>
    lines.push({ at, text: `${new Date(at).toLocaleString()}  ${agent}: ${text}` })
  const logs = codexSessions(deps.codexHome ?? join(home, '.codex'), root, now)
  let unguarded = 0
  for (const name of list(join(root, STORE_DIR, 'sessions'))) {
    const m = /^(copilot|codex)-([\w.-]+)\.json$/.exec(name)
    if (!m) continue
    const agent = m[1] as 'copilot' | 'codex'
    const at = changed(join(root, STORE_DIR, 'sessions', name))
    if (now - at > DAY_MS) continue
    if (agent === 'codex') logs.delete(m[2]!)
    const s = loadSession(root, agent, m[2]!)
    add(
      agent === 'codex' ? 'Codex' : 'Copilot',
      at,
      printable(
        !s.ok
          ? `the guard refused everything: ${s.reason}`
          : s.state.stopped !== undefined
            ? `the guard stopped and refused everything: ${s.state.stopped}`
            : ['guarded', ...(s.state.notices ?? [])].join('; ')
      )
    )
  }
  for (const at of logs.values()) {
    unguarded++
    add('Codex', at, 'NOT guarded: the guard did not run')
  }
  io.stdout(
    lines.length === 0
      ? `No Copilot or Codex session in ${root} in the last day.\n`
      : `Sessions in ${root} in the last day:\n${lines
          .sort((a, b) => b.at - a.at)
          .map((l) => `  ${l.text}\n`)
          .join('')}`
  )
  if (unguarded > 0)
    io.stdout(
      installed.codex
        ? 'Codex runs the hooks only once you trust them: open Codex, type /hooks, trust the four Veilio hooks, then start a new session.\n'
        : 'To guard Codex, run veilio guard install --agent codex.\n'
    )
  return 0
}
