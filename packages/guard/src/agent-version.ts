// The agent versions each adapter was verified on, and how a version is
// judged against them (research R7, FR-019): at install (the CLI) and, on
// Copilot, which updates itself after the install, at each session start.
import { spawn } from 'node:child_process'

/** The agent versions each adapter's recorded payloads came from (research R7). */
export const VERIFIED = { copilot: '1.0.116' } as const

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
