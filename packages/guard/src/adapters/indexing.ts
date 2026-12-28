// The first index of a large project takes minutes, and an agent's hooks have
// seconds. What the session's start could not finish goes on in a program of
// its own, `veilio-guard index <agent> <root> <cwd> <session>`, started by that
// hook. One at a time works on a project, whichever agent started it.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from 'node:fs'
import { homedir, setPriority } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Guard } from '../guard.ts'
import { nodeIO } from '../hook/node-io.ts'

export type IndexedAgent = 'codex' | 'copilot'
/** The session as one batch uses it: the guard, knowing all the session
 *  removed, and what keeps what it learned. */
export type OpenedForIndex = { g: Guard; keep: () => boolean } | { stopped: string }

/** The hook program itself, which also filters, checks and indexes. */
export const PROGRAM = fileURLToPath(
  new URL(`../hook/main${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url)
)

/** The project `cwd` is in, as Guard.load finds it (Codex's openSession
 *  checks that the two agree). */
export async function rootOf(cwd: string): Promise<string> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if ((await nodeIO.exists(join(dir, '.veilio'))) || (await nodeIO.exists(join(dir, '.git'))))
      return dir
    if (dirname(dir) === dir) return cwd
  }
}

/** There while a program of its own finishes `root`'s index. */
export const indexMark = (root: string) =>
  join(
    homedir(),
    '.veilio',
    'stash',
    createHash('sha256').update(root).digest('hex').slice(0, 16),
    'indexing'
  )

async function open(agent: IndexedAgent, root: string, cwd: string, session: string) {
  if (agent === 'copilot') {
    const { openForIndex } = await import('./copilot.ts')
    return { opened: await openForIndex(cwd, session), settle: async () => undefined }
  }
  const { openSession, settleRecord } = await import('./codex-session.ts')
  const settle = () => settleRecord(root)
  await settle()
  return { opened: await openSession(root, cwd, session, false, true), settle }
}

/** One batch: a command that adds names meanwhile makes it start over. */
const BATCH_MS = 5_000
/** Batches in a row that got no further before it gives up. */
const TRIES = 5
const LONGEST_MS = 30 * 60_000
/** A mark not renewed for this long is a dead program's: above what the
 *  largest file takes, since nothing renews it meanwhile. */
const DEAD_MS = 120_000

/** Whether such a program is at work on `root`. Read by Codex's filter too, which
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
export function startIndexing(
  agent: IndexedAgent,
  root: string,
  cwd: string,
  session: string
): void {
  if (isIndexing(root)) return
  const child = spawn(process.execPath, [PROGRAM, 'index', agent, root, cwd, session], {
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
export async function runIndexing(
  agent: IndexedAgent,
  root: string,
  cwd: string,
  session: string
): Promise<void> {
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
      const now = await open(agent, root, cwd, session).catch(() => undefined)
      if (!now) {
        stuck++
        continue
      }
      if ('stopped' in now.opened) return
      const { g, keep } = now.opened
      const had = g.index?.indexed.size ?? 0
      stuck = had > most ? 0 : stuck + 1
      most = Math.max(most, had)
      await g.indexProject(Date.now() + BATCH_MS).catch(() => undefined)
      const kept = keep()
      await now.settle()
      if (!kept || (g.index?.state !== 'indexing' && !g.index?.dirty)) return
    }
  } finally {
    rmSync(mark, { force: true })
  }
}
