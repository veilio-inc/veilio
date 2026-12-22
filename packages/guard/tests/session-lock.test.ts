import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The interleaving the security review of 20df1a9 named: a waiter sees a
// stale lock, and before its rename another process has taken the stale one
// over and made a fresh lock. The rename then moves the FRESH lock aside; it
// must go back, and this waiter must not proceed as if it held the lock.
// renameSync is wrapped to make the lock fresh at exactly that moment.
let freshenNextLockRename = false
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof fs>()
  return {
    ...real,
    renameSync: (from: fs.PathLike, to: fs.PathLike) => {
      if (freshenNextLockRename && String(from).endsWith('.lock')) {
        freshenNextLockRename = false
        real.writeFileSync(String(from), 'fresh-holder')
        real.utimesSync(String(from), new Date(), new Date())
      }
      return real.renameSync(from, to)
    },
  }
})
const { sessionPath, startSession, updateSession } = await import('../src/session-state.ts')

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'guard-lock-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('a fresh lock renamed aside by a late takeover is put back, and the waiter does not write', () => {
  expect(startSession(root, 'copilot', 's1', Date.now()).ok).toBe(true)
  const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
  writeFileSync(lockPath, 'dead-holder')
  utimesSync(lockPath, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000))
  freshenNextLockRename = true
  const r = updateSession(root, 'copilot', 's1', (s) => s.minted.push('__MINE__1'), Date.now())
  expect(r.ok).toBe(false)
  expect(readFileSync(lockPath, 'utf8')).toBe('fresh-holder')
})
