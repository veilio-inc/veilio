// What the guard learns in one agent session, kept in a file (spec 069 R2).
//
// Claude Code keeps the guard in its process for the whole session. Copilot,
// Codex, Cursor and Antigravity start the hook program anew for every event,
// so the session's state lives in .veilio/sessions/<agent>-<session>.json:
// the credentials destroyed so far (as salted hashes: one redacted in a
// result must stay redacted when it comes back), the placeholders minted, and
// the files already indexed. The destroyed values themselves are kept too, in
// a file of the caller's choosing outside the project (`removed`, 0600): the
// core recognises one again in another form (reversed, encoded, spaced, a
// slice) only from the value, which a hash cannot give back (audit of
// 2026-11-25; before it, hashes only). The hashes say which values that file
// must hold, so losing it cannot reset what the session has destroyed. Only startSession
// creates the file, at the agent's session start; any later event that finds
// it missing, or any doubt about it (a link, loose permissions, corrupt or
// foreign content), is an error: the caller refuses or withholds until a new
// session starts (fail closed). A deleted file cannot reset what the session
// has destroyed.
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { STORE_DIR } from './engine.ts'
import { quarantineNumber, type Quarantined } from './scrub.ts'

export type Agent = 'copilot' | 'codex' | 'cursor' | 'antigravity'

export type SessionState = {
  version: 1
  agent: Agent
  session: string
  /** ms since the epoch */
  started: number
  /** hex, per file */
  salt: string
  /** sha256(salt, NUL, value) of each credential destroyed this session */
  destroyed: string[]
  /** placeholders minted this session */
  minted: string[]
  /** project path -> mtimeMs when indexed */
  indexed: Record<string, number>
  /** placeholder -> the name it stood for when shown (spec 085's shown set,
   *  T022d); absent in a file from before it */
  shown?: Record<string, string>
  /** why the guard was stopped at the session's start, for `veilio guard
   *  status`: no Copilot answer is known to reach the person (T022t) */
  stopped?: string
  /** what the guard had to say this session, each once (T022t) */
  notices?: string[]
  /** sha256(salt, NUL, name) -> its `__QUARANTINED__<n>`: the names masked
   *  for holding a removed credential, the names themselves only in the
   *  `removed` file (T022u); absent in a file from before it */
  quarantined?: Record<string, string>
}

/** Seals the `removed` file's text where it must lie in the project (Codex,
 *  R14). `open` throws on a text it did not seal. */
export type Box = { seal(text: string): string; open(sealed: string): string }

export type Loaded = { ok: true; state: SessionState } | { ok: false; reason: string }

const MAX_AGE_MS = 24 * 3600_000
const LOCK_WAIT_MS = 3_000
// Longer than any hook can live (the hook program's hard deadline is at most
// 25 s, hook/failclosed.ts DEADLINE_MS), so only a dead holder's lock is taken over.
const STALE_LOCK_MS = 60_000
const ID = /^[A-Za-z0-9._-]{1,200}$/

export function sessionPath(root: string, agent: Agent, session: string): string {
  return join(root, STORE_DIR, 'sessions', `${agent}-${session}.json`)
}

const hashOf = (salt: string, value: string) =>
  createHash('sha256').update(salt).update('\0').update(value).digest('hex')

export function hasDestroyed(state: SessionState, value: string): boolean {
  return state.destroyed.includes(hashOf(state.salt, value))
}

/** Whether `state` records `name` as quarantined (T022u), by its salted hash:
 *  called under updateSession's lock, it sees what parallel events wrote. */
export function isQuarantined(state: SessionState, name: string): boolean {
  return Object.hasOwn(state.quarantined ?? {}, hashOf(state.salt, name))
}

const code = (e: unknown) => (e as { code?: string }).code

/** A path that exists must not be a link; a missing one is fine. */
function linkAt(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch (e) {
    if (code(e) === 'ENOENT') return false
    throw e
  }
}

function idProblem(session: string): string | undefined {
  if (!ID.test(session) || session === '.' || session === '..')
    return 'the session id is not a plain name'
}

function dirProblem(root: string): string | undefined {
  if (linkAt(join(root, STORE_DIR)) || linkAt(join(root, STORE_DIR, 'sessions')))
    return 'the sessions folder is a link'
}

function fresh(agent: Agent, session: string, now: number): SessionState {
  const salt = randomBytes(16).toString('hex')
  return {
    version: 1,
    agent,
    session,
    started: now,
    salt,
    destroyed: [],
    minted: [],
    indexed: {},
    shown: {},
  }
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

function parse(text: string, agent: Agent, session: string): Loaded {
  let s: Partial<SessionState>
  try {
    s = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'the session file is not JSON' }
  }
  if (s === null || typeof s !== 'object')
    return { ok: false, reason: 'the session file is not an object' }
  if (s.version !== 1) return { ok: false, reason: 'the session file has an unknown version' }
  if (s.agent !== agent || s.session !== session)
    return { ok: false, reason: 'the session file belongs to another session' }
  if (typeof s.salt !== 'string' || !/^[0-9a-f]{32}$/.test(s.salt))
    return { ok: false, reason: 'the session file has no salt' }
  const indexed = s.indexed
  if (
    typeof s.started !== 'number' ||
    !isStringArray(s.destroyed) ||
    !isStringArray(s.minted) ||
    indexed === null ||
    typeof indexed !== 'object' ||
    Array.isArray(indexed) ||
    !Object.values(indexed).every((v) => typeof v === 'number') ||
    (s.shown !== undefined &&
      (s.shown === null ||
        typeof s.shown !== 'object' ||
        Array.isArray(s.shown) ||
        !Object.values(s.shown).every((v) => typeof v === 'string'))) ||
    (s.stopped !== undefined && typeof s.stopped !== 'string') ||
    (s.notices !== undefined && !isStringArray(s.notices)) ||
    (s.quarantined !== undefined &&
      (s.quarantined === null ||
        typeof s.quarantined !== 'object' ||
        Array.isArray(s.quarantined) ||
        !Object.values(s.quarantined).every(
          (v) => typeof v === 'string' && quarantineNumber(v) !== null
        )))
  )
    return { ok: false, reason: 'the session file is malformed' }
  return { ok: true, state: s as SessionState }
}

export function loadSession(root: string, agent: Agent, session: string): Loaded {
  const bad = idProblem(session)
  if (bad) return { ok: false, reason: bad }
  try {
    const dir = dirProblem(root)
    if (dir) return { ok: false, reason: dir }
    const path = sessionPath(root, agent, session)
    let st
    try {
      st = lstatSync(path)
    } catch (e) {
      if (code(e) === 'ENOENT')
        return {
          ok: false,
          reason: 'there is no state for this session: it did not start under the guard',
        }
      throw e
    }
    if (!st.isFile()) return { ok: false, reason: 'the session file is not a regular file' }
    if ((st.mode & 0o077) !== 0)
      return { ok: false, reason: 'the session file can be read by others (it must be 0600)' }
    return parse(readFileSync(path, 'utf8'), agent, session)
  } catch (e) {
    return { ok: false, reason: `the session file cannot be read (${code(e) ?? 'error'})` }
  }
}

/** The values in `path` that `state` destroyed, and its quarantined names
 *  with their placeholders, in placeholder order. One of its hashes without a
 *  value, or any doubt about the file, is an error: the caller fails closed. */
export function loadRemoved(
  path: string,
  state: SessionState,
  box?: Box
): { ok: true; values: string[]; quarantined: Quarantined[] } | { ok: false; reason: string } {
  const quarantine = state.quarantined ?? {}
  if (state.destroyed.length === 0 && Object.keys(quarantine).length === 0)
    return { ok: true, values: [], quarantined: [] }
  try {
    const st = lstatSync(path)
    if (!st.isFile() || (st.mode & 0o077) !== 0)
      return { ok: false, reason: 'the file of removed credentials is not a private regular file' }
    const text = readFileSync(path, 'utf8')
    const all: unknown = JSON.parse(box ? box.open(text) : text)
    if (!isStringArray(all))
      return { ok: false, reason: 'the file of removed credentials is malformed' }
    // A value with no hash is left from an update that did not finish: not this session's.
    const values = [...new Set(all)].filter((v) => hasDestroyed(state, v))
    const quarantined = [...new Set(all)].flatMap((v): Quarantined[] => {
      const own = quarantine[hashOf(state.salt, v)]
      return own === undefined ? [] : [[own, v]]
    })
    if (
      values.length < state.destroyed.length ||
      quarantined.length < Object.keys(quarantine).length
    )
      return { ok: false, reason: 'a credential this session removed is no longer on record' }
    quarantined.sort(([a], [b]) => quarantineNumber(a)! - quarantineNumber(b)!)
    return { ok: true, values, quarantined }
  } catch (e) {
    return {
      ok: false,
      reason: `the file of removed credentials cannot be read (${code(e) ?? 'error'})`,
    }
  }
}

/** Under the session's lock: `values` added to those in `path`, written whole
 *  (beside, 0600, rename) on every update, so the file is as fresh as the
 *  session's own. */
function saveRemoved(path: string, values: readonly string[], box?: Box): void {
  let kept: unknown = []
  try {
    const text = readFileSync(path, 'utf8')
    kept = JSON.parse(box ? box.open(text) : text)
  } catch {
    // none yet, or unreadable: what this update marks is written, and a hash
    // left without its value fails the next load
  }
  const all = [...new Set([...(isStringArray(kept) ? kept : []), ...values])]
  if (all.length === 0) return
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    const text = JSON.stringify(all)
    writeSync(fd, box ? box.seal(text) : text)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

type Held = { release: () => void; held: () => boolean }

/** One try at the lock: held, or undefined while someone else holds it. A
 *  holder that died leaves its lock; one older than any real update is taken
 *  over. */
function tryLock(lockPath: string, token: string): Held | undefined {
  try {
    const fd = openSync(lockPath, 'wx', 0o600)
    try {
      writeSync(fd, token)
    } finally {
      closeSync(fd)
    }
    // Released only while it is still this holder's: a lock taken over as
    // stale belongs to someone else by then.
    const held = () => {
      try {
        return readFileSync(lockPath, 'utf8') === token
      } catch {
        return false
      }
    }
    return { held, release: () => (held() ? unlinkSync(lockPath) : undefined) }
  } catch (e) {
    if (code(e) !== 'EEXIST') throw e
  }
  try {
    // A holder that died leaves its lock; one older than any real update is
    // taken over by renaming it away, which only one waiter can win.
    if (Date.now() - lstatSync(lockPath).mtimeMs > STALE_LOCK_MS) {
      const aside = `${lockPath}.${token}.stale`
      renameSync(lockPath, aside)
      // Between the look and the rename another waiter may have taken the
      // stale lock over and a new holder made a fresh one: a fresh lock
      // renamed aside goes back where it was (unless a newer one is there).
      if (Date.now() - lstatSync(aside).mtimeMs <= STALE_LOCK_MS) {
        try {
          linkSync(aside, lockPath)
        } catch (e) {
          if (code(e) !== 'EEXIST') throw e
        }
      }
      unlinkSync(aside)
    }
  } catch (e) {
    if (code(e) !== 'ENOENT') throw e
  }
  return undefined
}

function lock(path: string): Held | undefined {
  const lockPath = `${path}.lock`
  const token = `${process.pid}.${randomBytes(8).toString('hex')}`
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    const held = tryLock(lockPath, token)
    if (held) return held
    if (Date.now() > until) return undefined
    pause(2 + Math.floor(Math.random() * 8))
  }
}

/** `fn` run while holding the lock at `path`.lock, waiting without blocking
 *  the event loop (spec 069 T022f: the map and its record, across a
 *  session's hook processes). Throws when the lock stays held. */
export async function withLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${path}.lock`
  const token = `${process.pid}.${randomBytes(8).toString('hex')}`
  const until = Date.now() + LOCK_WAIT_MS
  let held = tryLock(lockPath, token)
  while (!held) {
    if (Date.now() > until) throw new Error('the map is locked by another hook')
    await new Promise((r) => setTimeout(r, 2 + Math.floor(Math.random() * 8)))
    held = tryLock(lockPath, token)
  }
  try {
    return await fn()
  } finally {
    held.release()
  }
}

/** Records a quarantined name under its placeholder, as `mark` does a value. */
type Quarantine = (name: string, placeholder: string) => void
/** What an update does to the state: `mark` records a destroyed value,
 *  `quarantine` a quarantined name (see updateSession). */
export type Change = (
  state: SessionState,
  mark: (value: string) => void,
  quarantine: Quarantine
) => void

/** Read, change and write the session's state under a lock, so two hook
 *  processes of one session keep both their changes. `mark` records a
 *  destroyed credential by its salted hash, and its value in `removed` when
 *  the caller names that file (see loadRemoved); `quarantine` a quarantined
 *  name the same way, with its placeholder (T022u). */
export function updateSession(
  root: string,
  agent: Agent,
  session: string,
  change: Change,
  now: number,
  removed?: string,
  box?: Box
): Loaded {
  return write(root, agent, session, change, now, 'update', removed, box)
}

/** At the agent's session start (Antigravity: its first model call): create
 *  the session's file, or keep the one a resumed session already has, and
 *  prune other sessions' files untouched for 24 hours. A resumed session
 *  whose file is gone fails closed: what it destroyed is not known. */
export function startSession(
  root: string,
  agent: Agent,
  session: string,
  now: number,
  options: { resumed?: boolean } = {}
): Loaded {
  const bad = idProblem(session)
  if (bad) return { ok: false, reason: bad }
  pruneSessions(root, now, sessionPath(root, agent, session))
  return write(root, agent, session, () => {}, now, options.resumed ? 'resume' : 'start')
}

function existingOrFresh(root: string, agent: Agent, session: string, now: number): Loaded {
  if (!linkAt(sessionPath(root, agent, session))) {
    try {
      lstatSync(sessionPath(root, agent, session))
    } catch (e) {
      if (code(e) === 'ENOENT') return { ok: true, state: fresh(agent, session, now) }
      throw e
    }
  }
  return loadSession(root, agent, session)
}

function write(
  root: string,
  agent: Agent,
  session: string,
  change: Change,
  now: number,
  mode: 'start' | 'resume' | 'update',
  removed?: string,
  box?: Box
): Loaded {
  const bad = idProblem(session)
  if (bad) return { ok: false, reason: bad }
  try {
    const dir = dirProblem(root)
    if (dir) return { ok: false, reason: dir }
    mkdirSync(join(root, STORE_DIR, 'sessions'), { recursive: true, mode: 0o700 })
    const path = sessionPath(root, agent, session)
    const lockHeld = lock(path)
    if (!lockHeld) return { ok: false, reason: 'the session file stayed locked' }
    try {
      const before = currentText(path)
      const loaded =
        mode === 'start'
          ? existingOrFresh(root, agent, session, now)
          : loadSession(root, agent, session)
      if (!loaded.ok) return loaded
      const state = loaded.state
      const marked: string[] = []
      change(
        state,
        (value) => {
          const h = hashOf(state.salt, value)
          if (!state.destroyed.includes(h)) state.destroyed.push(h)
          marked.push(value)
        },
        (name, placeholder) => {
          if (quarantineNumber(placeholder) === null)
            throw new Error('not a quarantine placeholder')
          ;(state.quarantined ??= {})[hashOf(state.salt, name)] = placeholder
          marked.push(name)
        }
      )
      const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      const fd = openSync(tmp, 'wx', 0o600)
      try {
        writeSync(fd, JSON.stringify(state))
      } finally {
        closeSync(fd)
      }
      // A lock lost to a takeover while this update ran: the other holder's
      // write stands, and this event fails closed instead of overwriting it.
      if (!lockHeld.held()) {
        unlinkSync(tmp)
        return { ok: false, reason: 'the session file was taken over during the update' }
      }
      // Compare and swap: a file changed since it was read here was written by
      // someone else; overwriting it would drop their entries.
      if (currentText(path) !== before) {
        unlinkSync(tmp)
        return { ok: false, reason: 'the session file changed during the update' }
      }
      // Values first: a hash is never on record without its value. After both
      // checks: an update that lost writes nothing (T022z4).
      try {
        if (removed !== undefined) saveRemoved(removed, marked, box)
      } catch (e) {
        unlinkSync(tmp)
        throw e
      }
      renameSync(tmp, path)
      return { ok: true, state }
    } finally {
      lockHeld.release()
    }
  } catch (e) {
    return { ok: false, reason: `the session file cannot be written (${code(e) ?? 'error'})` }
  }
}

function currentText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    if (code(e) === 'ENOENT') return null
    throw e
  }
}

/** Remove session files untouched for 24 hours. */
function pruneSessions(root: string, now: number, keep: string): void {
  const dir = join(root, STORE_DIR, 'sessions')
  if (dirProblem(root)) return
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(dir, name)
    if (path === keep) continue
    try {
      const st = lstatSync(path)
      if (st.isFile() && now - st.mtimeMs > MAX_AGE_MS) unlinkSync(path)
    } catch {
      // gone already, or unreadable: the next start tries again
    }
  }
}
