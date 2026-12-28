// The first index of a large project takes minutes, and Codex's hooks have
// seconds. What the session's start could not finish goes on in a program of
// its own, `veilio-guard index <root> <cwd> <session>`, started by that hook.
import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from 'node:fs'
import { setPriority } from 'node:os'
import { dirname } from 'node:path'
import { indexMark, openSession, settleRecord } from './codex-session.ts'

/** One batch: a command that adds names meanwhile makes it start over. */
const BATCH_MS = 5_000
/** Batches in a row that got no further before it gives up. */
const TRIES = 5
const LONGEST_MS = 30 * 60_000
/** A mark not renewed for this long is a dead program's: above what the
 *  largest file takes, since nothing renews it meanwhile. */
const DEAD_MS = 120_000

/** Whether such a program is at work on `root`. Read by the filter too, which
 *  may read outside the project but not write there. */
export function isIndexing(root: string): boolean {
  try {
    return Date.now() - statSync(indexMark(root)).mtimeMs < DEAD_MS
  } catch {
    return false
  }
}

/** Starts it, apart from the hook: it goes on when the hook has ended. A
 *  failed start leaves the index to the hooks, as before. */
export function startIndexing(program: string, root: string, cwd: string, session: string): void {
  if (isIndexing(root)) return
  const child = spawn(process.execPath, [program, 'index', root, cwd, session], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('error', () => undefined)
  child.unref()
}

/** The program: batch after batch, each saved, until the index is complete. A
 *  batch opens the session as a hook does, so what the session removed or
 *  holds back since the last one never gets into the map. */
export async function runIndexing(root: string, cwd: string, session: string): Promise<void> {
  const mark = indexMark(root)
  if (isIndexing(root)) return
  try {
    mkdirSync(dirname(mark), { recursive: true, mode: 0o700 })
    rmSync(mark, { force: true })
    closeSync(openSync(mark, 'wx', 0o600))
  } catch {
    return // another one was first
  }
  try {
    setPriority(10)
  } catch {
    // It only runs less politely.
  }
  try {
    const until = Date.now() + LONGEST_MS
    let most = -1
    for (let stuck = 0; stuck < TRIES && Date.now() < until;) {
      utimesSync(mark, new Date(), new Date())
      await settleRecord(root)
      const opened = await openSession(root, cwd, session, false, true).catch(() => undefined)
      if (opened && 'stopped' in opened) return
      if (!opened) {
        stuck++
        continue
      }
      const { g, keep } = opened
      const had = g.index?.indexed.size ?? 0
      stuck = had > most ? 0 : stuck + 1
      most = Math.max(most, had)
      await g.indexProject(Date.now() + BATCH_MS).catch(() => undefined)
      const kept = keep()
      await settleRecord(root)
      if (!kept || (g.index?.state !== 'indexing' && !g.index?.dirty)) return
    }
  } finally {
    rmSync(mark, { force: true })
  }
}
