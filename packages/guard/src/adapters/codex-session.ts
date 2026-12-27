// What the Codex hook and its masking filter share (spec 069 R14).
//
// The hook runs outside Codex's sandbox; the filter a command is piped into
// runs inside it, where the home folder can be read but not written
// (live/codex.md row 13). So everything the filter must write is in the
// project's .veilio, and what must not be there in the clear is encrypted
// with a key only the hook creates, under ~/.veilio.
import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  STORE_DIR,
  WRITTEN_RECORD_FILE,
  parseWrittenRecord,
  writtenRecordValue,
} from '../engine.ts'
import type { GuardIO } from '../guard.ts'
import { nodeIO } from '../hook/node-io.ts'
import { withLock, type Box } from '../session-state.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const short = (text: string) => sha(text).slice(0, 16)

// ── files under ~/.veilio, written by the hook only ─────────────────────────

const stash = (...parts: string[]) => join(homedir(), '.veilio', 'stash', ...parts)
const keyFile = (root: string, session: string) => stash(short(root), `codex-${short(session)}.key`)
export const callsDir = () => stash('codex-calls')

function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    writeSync(fd, text)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, path)
}

/** The file's text; throws unless it is a regular file only the user can read. */
function readPrivate(path: string): string {
  const st = lstatSync(path)
  if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error('not a private regular file')
  return readFileSync(path, 'utf8')
}

/** At the session's start, in the hook. A resumed session keeps its key: a
 *  new one could not open what the session already removed. */
export function createKey(root: string, session: string): void {
  writePrivate(keyFile(root, session), randomBytes(32).toString('hex'))
}

/** AES-256-GCM under the session's key; `name` binds a text to its file.
 *  Throws when there is no key, or the text was not sealed under it. */
export function sessionBox(root: string, session: string, name: string): Box {
  const hex = readPrivate(keyFile(root, session))
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('the session key is malformed')
  const key = Buffer.from(hex, 'hex')
  const aad = Buffer.from(`${session}\0${name}`)
  return {
    seal(text) {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv).setAAD(aad)
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
    },
    open(sealed) {
      const b = Buffer.from(sealed, 'base64')
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 })
      d.setAAD(aad).setAuthTag(b.subarray(12, 28))
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
    },
  }
}

/** Where the credentials a Codex session removed are kept, sealed. */
export const removedFileFor = (root: string, session: string) =>
  join(root, STORE_DIR, 'sessions', `codex-${short(session)}.removed`)

// ── a command piped into the filter ─────────────────────────────────────────

/** The command a filter was started for, as the hook saw it. */
export type Call = { session: string; root: string; cwd: string; command: string }

/** Kept for the filter, which is given only the id: Codex shows its arguments
 *  when it asks for approval. The same command of a session has the same id,
 *  so an approval given for the session holds. */
export function saveCall(call: Call): string {
  const id = sha(JSON.stringify([call.session, call.root, call.cwd, call.command])).slice(0, 32)
  writePrivate(join(callsDir(), `${id}.json`), JSON.stringify(call))
  return id
}

export function loadCall(id: string): Call {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('not a call id')
  const c = JSON.parse(readPrivate(join(callsDir(), `${id}.json`))) as Partial<Call>
  for (const k of ['session', 'root', 'cwd', 'command'] as const)
    if (typeof c[k] !== 'string') throw new Error('the call is malformed')
  return c as Call
}

/** `command` with its output piped into `filter`, in zsh and bash. Codex still
 *  sees the command itself, so its approval of dangerous commands and the
 *  user's own rules apply (live/codex.md rows 18-20). The exit code is the
 *  command's: the filter always ends with 0. */
export const pipedInto = (command: string, filter: string): string =>
  `set -o pipefail; { set +o pipefail; ${command}\n} 2>&1 | ${filter}`

/** Whether `shell` reads `command` as complete on its own. One that is not
 *  could close the braces around it and print past the filter (row 21). */
export function isComplete(command: string, shell: 'zsh' | 'bash'): Promise<boolean> {
  // -f: zsh reads its start-up files even under -n.
  const args = shell === 'zsh' ? ['-f', '-n', '-c', command] : ['-n', '-c', command]
  return new Promise((done) =>
    execFile(shell, args, { timeout: 5_000 }, (err) => done(err === null))
  )
}

// ── the guard's file access, writing nothing outside the project ────────────

/** nodeIO for a Codex session: the map's lock is in the project, and the record
 *  of the map Veilio wrote (~/.veilio) is kept sealed beside the session until
 *  the hook can write it. It counts only while it matches the map on disk. */
export function codexIO(root: string, session: string): GuardIO {
  const recordFile = join(homedir(), '.veilio', WRITTEN_RECORD_FILE)
  const noteFile = join(root, STORE_DIR, 'sessions', `codex-${short(session)}.record`)
  const box = sessionBox(root, session, 'record')
  const textOf = (path: string) => nodeIO.read(path).catch(() => '')
  const place = async () => (await nodeIO.realPath(root)) ?? root
  const onDisk = async () =>
    writtenRecordValue(
      sha(await textOf(join(root, STORE_DIR, 'map.json'))),
      sha(await textOf(join(root, STORE_DIR, 'aliases.json')))
    )
  return {
    ...nodeIO,
    exists: async (path) => path === recordFile || nodeIO.exists(path),
    read: async (path) => {
      if (path !== recordFile) return nodeIO.read(path)
      const record = parseWrittenRecord(await textOf(recordFile)) ?? {}
      try {
        const value = box.open(await nodeIO.read(noteFile))
        if (value === (await onDisk())) record[await place()] = value
      } catch {
        // No note, or not this session's: the record as it is.
      }
      return JSON.stringify(record)
    },
    write: async (path, text) => {
      if (path !== recordFile) return nodeIO.write(path, text)
      const value = parseWrittenRecord(text)?.[await place()]
      if (value !== undefined) await nodeIO.write(noteFile, box.seal(value))
    },
    exclusive: async (_key, fn) => {
      let entered = false
      const once = () => {
        entered = true
        return fn()
      }
      try {
        return await withLock(join(root, STORE_DIR, 'sessions', 'codex-map'), once)
      } catch (err) {
        // A read-only sandbox: nothing can be saved, so nothing needs the lock.
        const code = (err as { code?: string }).code ?? ''
        if (!entered && ['EPERM', 'EACCES', 'EROFS'].includes(code)) return fn()
        throw err
      }
    },
  }
}
