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
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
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
import { Guard, type GuardIO } from '../guard.ts'
import { parseMapFile } from '../mapfile.ts'
import { nodeIO } from '../hook/node-io.ts'
import { STAMP, hash } from '../hook/stamp.ts'
import { isIndexing } from './codex-index.ts'
import {
  hasDestroyed,
  isQuarantined,
  loadRemoved,
  loadSession,
  updateSession,
  withLock,
  type Box,
  type SessionState,
} from '../session-state.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const short = (text: string) => sha(text).slice(0, 16)

// ── files under ~/.veilio, written by the hook only ─────────────────────────

const stash = (...parts: string[]) => join(homedir(), '.veilio', 'stash', ...parts)
const keyFile = (root: string, session: string) => stash(short(root), `codex-${short(session)}.key`)
/** There while a program of its own finishes `root`'s index (codex-index.ts). */
export const indexMark = (root: string) => stash(short(root), 'codex-indexing')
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

/** At the session's start, in the hook. A session that has a key keeps it: a
 *  new one could not open what the session already removed. */
export function createKey(root: string, session: string): void {
  if (existsSync(keyFile(root, session))) return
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

/** Calls of sessions long over: a day old. */
export function pruneCalls(): void {
  try {
    for (const name of readdirSync(callsDir())) {
      const path = join(callsDir(), name)
      const st = lstatSync(path)
      if (st.isFile() && Date.now() - st.mtimeMs > 24 * 3600_000) unlinkSync(path)
    }
  } catch {
    // None yet, or one that cannot be removed: the next start tries again.
  }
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
 *  command's: the filter always ends with 0.
 *
 *  The hook judged the command from `cwd`, the folder Codex named: the one the
 *  model chose (live, 2026-12-28). Should it run in any other, `check` judges it
 *  again, and it starts only when that ends with 0 (security review, same day). `-ef` is a builtin's test: no program starts in `cwd` itself. */
export const pipedInto = (command: string, filter: string, cwd: string, check: string): string =>
  `set -o pipefail; { set +o pipefail; [ . -ef ${quote(cwd)} ] || ${check} || exit 1; ${command}\n} 2>&1 | ${filter}`

/** `word` as one word of a shell command. */
export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** Whether every shell here that Codex can run it in reads `command` as
 *  complete on its own. One that does not could close the braces around it and
 *  print past the filter (row 21). Codex does not say which shell it takes, and
 *  $SHELL may name another, so all are asked; none here is a no. */
export async function isComplete(
  command: string,
  shells: readonly ('zsh' | 'bash')[] = ['zsh', 'bash']
): Promise<boolean> {
  const answers = await Promise.all(
    shells.map((shell) => {
      // -f: zsh reads its start-up files even under -n.
      const args = shell === 'zsh' ? ['-f', '-n', '-c', command] : ['-n', '-c', command]
      return new Promise<boolean | undefined>((done) =>
        execFile(shell, args, { timeout: 5_000 }, (err) =>
          done(err?.code === 'ENOENT' ? undefined : err === null)
        )
      )
    })
  )
  return answers.includes(true) && !answers.includes(false)
}

// ── the guard's file access, writing nothing outside the project ────────────

const noteFor = (root: string, session: string) =>
  join(root, STORE_DIR, 'sessions', `codex-${short(session)}.record`)
const recordPath = () => join(homedir(), '.veilio', WRITTEN_RECORD_FILE)
const textOf = (path: string) => nodeIO.read(path).catch(() => '')
const placeOf = async (root: string) => (await nodeIO.realPath(root)) ?? root
const valueOnDisk = async (root: string) =>
  writtenRecordValue(
    sha(await textOf(join(root, STORE_DIR, 'map.json'))),
    sha(await textOf(join(root, STORE_DIR, 'aliases.json')))
  )

type Snapshot = { value: string | null; aliases: string; map: Record<string, string> }
const snapshotFile = (root: string) => stash(short(root), 'codex-map.json')
/** A name with no shell syntax, no space and no option in it. */
const PLAIN = /^[\p{L}\p{N}_$@./][\p{L}\p{N}_$@./-]*$/u

/**
 * In the hook: a map a filter added names to goes into the record of maps
 * Veilio wrote (~/.veilio), which the filter cannot write. The sandbox can
 * change the map, and read every key the filter has, so no word of the
 * filter's is taken for it (security review, 2026-12-27): the hook compares
 * the map with the last one it saw recorded. Only new placeholders for plain
 * names may have come; any other change leaves the map unrecorded, and its
 * names then restore only once shown.
 */
export async function settleRecord(root: string): Promise<void> {
  try {
    await nodeIO.exclusive!(recordPath(), async () => {
      const mapText = await textOf(join(root, STORE_DIR, 'map.json'))
      const aliases = sha(await textOf(join(root, STORE_DIR, 'aliases.json')))
      const parsed = mapText === '' ? null : parseMapFile(mapText)
      if (parsed && !parsed.ok) return
      const map: Record<string, string> = parsed ? parsed.stored.map : {}
      const value = writtenRecordValue(sha(mapText), aliases)
      const record = parseWrittenRecord(await textOf(recordPath())) ?? {}
      const place = await placeOf(root)
      const keep = (recorded: string | null) =>
        writePrivate(
          snapshotFile(root),
          JSON.stringify({ value: recorded, aliases, map } satisfies Snapshot)
        )
      let last: Snapshot | null = null
      try {
        last = JSON.parse(readPrivate(snapshotFile(root))) as Snapshot
      } catch {
        // none yet
      }
      if (record[place] === value) {
        if (last?.value !== value) keep(value)
        return
      }
      // A project with no map yet: what its first save must have grown from.
      if (mapText === '' && record[place] === undefined) return keep(null)
      const same = last !== null && last.value === (record[place] ?? null)
      if (!same || last!.aliases !== aliases) return
      const before = new Map(Object.entries(last!.map))
      const added = Object.entries(map).filter(([p]) => !before.has(p))
      if (
        Object.keys(map).length - added.length !== before.size ||
        [...before].some(([p, name]) => map[p] !== name) ||
        added.some(([p, name]) => !/^__[A-Z0-9_]+__\d+$/.test(p) || !PLAIN.test(name))
      )
        return
      record[place] = value
      await nodeIO.write(recordPath(), `${JSON.stringify(record, null, 2)}\n`)
      keep(value)
    })
  } catch {
    // Not recorded: the safe side.
  }
}

/** nodeIO for a Codex session: the map's lock is in the project, where hook and
 *  filter can both hold it. In the filter, the record of the map Veilio wrote
 *  (~/.veilio) is kept as a note beside the session, for this session's filters
 *  only and while it matches the map on disk; the hook never reads it. */
export function codexIO(root: string, session: string, inFilter: boolean): GuardIO {
  const recordFile = recordPath()
  const noteFile = noteFor(root, session)
  const exclusive: NonNullable<GuardIO['exclusive']> = async (_key, fn) => {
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
  }
  const io: GuardIO = { ...nodeIO, exclusive }
  if (!inFilter) return io
  const box = sessionBox(root, session, 'record')
  return {
    ...io,
    exists: async (path) => path === recordFile || nodeIO.exists(path),
    read: async (path) => {
      if (path !== recordFile) return nodeIO.read(path)
      const record = parseWrittenRecord(await textOf(recordFile)) ?? {}
      try {
        const value = box.open(await nodeIO.read(noteFile))
        if (value === (await valueOnDisk(root))) record[await placeOf(root)] = value
      } catch {
        // No note, or not this session's: the record as it is.
      }
      return JSON.stringify(record)
    },
    write: async (path, text) => {
      if (path !== recordFile) return nodeIO.write(path, text)
      const value = parseWrittenRecord(text)?.[await placeOf(root)]
      if (value !== undefined) await nodeIO.write(noteFile, box.seal(value))
    },
  }
}

// ── the hook's own copy of the session's state ──────────────────────────────

/** What the hook last knew of a session. The session's file is in the project,
 *  where a sandboxed program can change it (security review, 2026-12-27). */
type Known = Pick<SessionState, 'salt' | 'stopped' | 'destroyed' | 'quarantined' | 'shown'>
const knownFile = (root: string, session: string) =>
  stash(short(root), `codex-${short(session)}.known`)

function readKnown(root: string, session: string): Known | null {
  try {
    return JSON.parse(readPrivate(knownFile(root, session))) as Known
  } catch {
    return null
  }
}

/** The filters may have added to a session's state, never taken from it. */
function intact(known: Known, state: SessionState): boolean {
  const destroyed = new Set(state.destroyed)
  return (
    known.salt === state.salt &&
    (known.stopped === undefined || state.stopped !== undefined) &&
    known.destroyed.every((h) => destroyed.has(h)) &&
    Object.entries(known.quarantined ?? {}).every(([h, p]) => state.quarantined?.[h] === p)
  )
}

function saveKnown(root: string, session: string, state: SessionState): void {
  const { salt, stopped, destroyed, quarantined, shown } = state
  writePrivate(
    knownFile(root, session),
    JSON.stringify({ salt, stopped, destroyed, quarantined, shown } satisfies Known)
  )
}

/** At the session's start. One that goes on is taken only as the hook left it:
 *  otherwise its copy stays, and every later event is refused. */
export function rememberSession(root: string, state: SessionState, resumed: boolean): void {
  const known = readKnown(root, state.session)
  if (known ? intact({ ...known, stopped: undefined }, state) : !resumed)
    saveKnown(root, state.session, state)
}

// ── the guard, as one event or one block of output uses it ──────────────────

export type Opened = {
  g: Guard
  /** Saves what `g` learned and showed. False only when something that must
   *  stay removed could not be kept: then nothing is passed on. */
  keep: () => boolean
}

/** The guard for `session`, knowing all that the session removed and showed so
 *  far, or why there is none. */
export async function openSession(
  root: string,
  cwd: string,
  session: string,
  inFilter: boolean,
  /** The program that finishes the project's index, not a hook or a filter. */
  indexer = false
): Promise<Opened | { stopped: string }> {
  const again = 'Start a new Codex session'
  const loaded = loadSession(root, 'codex', session)
  if (!loaded.ok)
    return { stopped: `Veilio could not read this session's state (${loaded.reason}). ${again}.` }
  const state = loaded.state
  if (state.stopped !== undefined) return { stopped: `Veilio guard stopped: ${state.stopped}.` }
  const known = inFilter ? null : readKnown(root, session)
  if (!inFilter && !(known && intact(known, state)))
    return { stopped: `This session's state was changed outside Veilio. ${again}.` }
  // A name only a filter says was shown is taken when it is plain, the bar the
  // record of the map has too: shown names go into commands.
  const shownIn = (s: SessionState) =>
    Object.entries(s.shown ?? {}).filter(
      ([p, name]) => inFilter || known!.shown?.[p] === name || PLAIN.test(name)
    )
  const box = sessionBox(root, session, 'removed')
  const removedFile = removedFileFor(root, session)
  const g = new Guard(codexIO(root, session, inFilter), {
    rawOnly: [],
    mcpRestore: [],
    savedIndex: { hash, stamp: STAMP, elsewhere: !indexer && isIndexing(root) },
  })
  await g.load(cwd, homedir())
  // The session's files and the map must be the same project's.
  if (g.root !== root) throw new Error('another project')
  if (g.state === 'stopped') return { stopped: `Veilio guard stopped: ${g.stoppedReason}.` }
  const removed = loadRemoved(removedFile, state, box)
  if (!removed.ok)
    return { stopped: `Veilio could not read this session's state (${removed.reason}). ${again}.` }
  g.destroyed.learn(removed.values)
  g.restoreQuarantine(removed.quarantined)
  g.rememberShown(Object.fromEntries(shownIn(state)))
  const keep = () => {
    // The copy as another hook may have left it since: a file set back to
    // before that is not taken (security review, 2026-12-28).
    const latest = inFilter ? null : readKnown(root, session)
    const saved = updateSession(
      root,
      'codex',
      session,
      (s, mark, quarantine) => {
        for (const value of g.destroyed.learned) mark(value)
        for (const [own, name] of g.quarantined) quarantine(name, own)
        // Merged, so a parallel event's entries stay; a name quarantined since
        // it was shown is dropped (as copilot.ts keeps it).
        const held = new Set(g.quarantined.map(([, name]) => name))
        s.shown = Object.fromEntries(
          Object.entries({ ...Object.fromEntries(shownIn(s)), ...g.shownNames() }).filter(
            ([, name]) => !held.has(name) && !isQuarantined(s, name)
          )
        )
        s.notices = [...new Set([...(s.notices ?? []), ...g.notices.splice(0)])]
      },
      Date.now(),
      removedFile,
      box
    )
    if (saved.ok && !inFilter) {
      if (!latest || !intact(known!, saved.state) || !intact(latest, saved.state)) return false
      // A parallel hook that saved after this one keeps its newer copy; the
      // indexer, at work beside the hooks for minutes, leaves it to them.
      const newest = readKnown(root, session)
      if (!indexer && newest && intact(newest, saved.state)) saveKnown(root, session, saved.state)
    }
    // In a read-only sandbox nothing can be saved: that matters only when
    // there was something the session did not know.
    return (
      saved.ok ||
      (g.destroyed.learned.every((v) => hasDestroyed(state, v)) &&
        g.quarantined.every(([, name]) => isQuarantined(state, name)))
    )
  }
  return { g, keep }
}
