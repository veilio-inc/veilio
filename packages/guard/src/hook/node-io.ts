// The guard's file access for the hook program (spec 069 T013), the Node
// counterpart of what the Claude Code plugin builds from its Host
// (plugins/veilio-guard/hooks/register.ts).
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { GuardIO } from '../guard.ts'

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
  sleep: (ms) => sleep(ms),
  // The tracked files, as the plugin lists them; not a checkout: null.
  list: (root) =>
    new Promise((resolve) =>
      execFile('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 << 20 }, (err, stdout) =>
        resolve(err ? null : stdout.split('\0').filter(Boolean))
      )
    ),
}
