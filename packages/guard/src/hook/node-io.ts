// The guard's file access for the hook program (spec 069 T013), the Node
// counterpart of what the Claude Code plugin builds from its Host
// (plugins/veilio-guard/hooks/register.ts).
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { access, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { GuardIO } from '../guard.ts'
import { withLock } from '../session-state.ts'

export const nodeIO: GuardIO = {
  read: (path) => readFile(path, 'utf8'),
  // Replaced whole, never read half-written by a hook running beside this one,
  // and the user's alone (spec 069 R2, review of T014a-b).
  write: async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(temp, text, { mode: 0o600, flag: 'wx' })
      await rename(temp, path)
    } catch (err) {
      await rm(temp, { force: true })
      throw err
    }
  },
  exists: (path) =>
    access(path).then(
      () => true,
      () => false
    ),
  realPath: (path) =>
    realpath(path).then(
      (p) => p,
      () => undefined
    ),
  // Links followed, as the plugin's are (spec 074: the search pass, T022j).
  isFile: (path) =>
    stat(path).then(
      (s) => s.isFile(),
      () => false
    ),
  fileSize: (path) =>
    stat(path).then(
      (s) => s.size,
      () => undefined
    ),
  sleep: (ms) => sleep(ms),
  // Under the user's own ~/.veilio, never the project: a lock there could be
  // planted by the repository, and .veilio may not exist yet.
  exclusive: async (key, fn) => {
    const dir = join(homedir(), '.veilio', 'locks')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return withLock(join(dir, createHash('sha256').update(key).digest('hex').slice(0, 32)), fn)
  },
  // The tracked files, as the plugin lists them; not a checkout: null.
  list: (root) =>
    new Promise((resolve) =>
      execFile('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 << 20 }, (err, stdout) =>
        resolve(err ? null : stdout.split('\0').filter(Boolean))
      )
    ),
}
