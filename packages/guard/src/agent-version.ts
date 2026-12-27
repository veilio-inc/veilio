// The agent versions each adapter was verified on, and how a version is
// judged against them (research R7, FR-019): at install (the CLI) and, on
// Copilot and Codex, which update after the install, in each session.
import { spawn } from 'node:child_process'
import { closeSync, openSync, readSync } from 'node:fs'

/** The agent versions each adapter's recorded payloads came from (research R7). */
export const VERIFIED = { copilot: '1.0.116', codex: '0.180.0' } as const

export type Version = [number, number, number]

export function parseVersion(text: string): Version | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Newer major or minor than verified: not verified (R7). */
export function newerThanVerified(seen: Version, verified: string): boolean {
  const v = parseVersion(verified)!
  return seen[0] > v[0] || (seen[0] === v[0] && seen[1] > v[1])
}

/** Any older version than verified, patch included: below the floor. */
export function olderThanVerified(seen: Version, verified: string): boolean {
  const v = parseVersion(verified)!
  const i = seen.findIndex((n, k) => n !== v[k])
  return i !== -1 && seen[i]! < v[i]!
}

/** `copilot --version`, given up on after `ms`: the version, or why it could
 *  not be read. Never waits on a child that keeps its output open. */
export function copilotVersion(ms: number): Promise<{ seen: Version } | { error: string }> {
  return new Promise((done) => {
    let out = ''
    let settled = false
    const finish = (r: { seen: Version } | { error: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn('copilot', ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      return done({ error: 'copilot could not be started' })
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ error: 'copilot --version did not answer in time' })
    }, ms)
    child.stdout!.on('data', (d: Buffer) => {
      if (out.length < 4096) out += d.toString('utf8')
    })
    child.on('error', () => finish({ error: 'copilot could not be started' }))
    child.on('close', (code) => {
      const seen = parseVersion(out)
      finish(code === 0 && seen ? { seen } : { error: 'no version printed' })
    })
  })
}

export type CodexSession = { session: string; cwd: string; version: Version | null }

/** What Codex wrote first in a session's own log (`transcript_path`), or null.
 *  shortcut: a resumed session's log keeps the version that began it, so an
 *  update between the two is not seen; read more when Codex tells a hook. */
export function codexSession(log: string): CodexSession | null {
  let fd: number | undefined
  try {
    fd = openSync(log, 'r')
    // 20 KB on Codex 0.180: it holds the model's instructions.
    const head = Buffer.alloc(1 << 20)
    const text = head.toString('utf8', 0, readSync(fd, head, 0, head.length, 0))
    const first = JSON.parse(text.slice(0, text.indexOf('\n'))) as {
      type?: unknown
      payload?: Record<string, unknown>
    }
    const p = first.payload ?? {}
    // A subagent's log names its parent's session, as its hooks do (row 15).
    const session = p.session_id ?? p.id
    if (first.type !== 'session_meta' || typeof session !== 'string' || typeof p.cwd !== 'string')
      return null
    return { session, cwd: p.cwd, version: parseVersion(String(p.cli_version)) }
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
