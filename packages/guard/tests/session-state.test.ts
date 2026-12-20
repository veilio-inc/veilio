import { execFile } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  hasDestroyed,
  loadRemoved,
  loadSession,
  sessionPath,
  startSession,
  updateSession,
} from '../src/session-state.ts'

// Spec 069 research R2 and data-model.md: the agents other than Claude Code
// start the hook program anew for every event, so what the guard learns in a
// session lives in a file. The credentials it destroyed are the part that
// matters for security: one redacted in a result must stay redacted when it
// comes back in the next result, so the set must survive between processes,
// and it must never hold the value itself.
const KEY = 'AKIAIOSFODNN7EXAMPLE'
const NOW = Date.parse('2026-11-02T12:00:00Z')
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'guard-session-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const start = (session: string, now = NOW) => startSession(root, 'copilot', session, now)
const update = (session: string, fn: Parameters<typeof updateSession>[3], now = NOW) =>
  updateSession(root, 'copilot', session, fn, now)
const load = (session: string) => loadSession(root, 'copilot', session)

describe('session state file', () => {
  it('lives in .veilio/sessions/<agent>-<session>.json with mode 0600', () => {
    start('s1')
    const r = update('s1', (s) => s.minted.push('__CLS__1'))
    expect(r.ok).toBe(true)
    const path = sessionPath(root, 'copilot', 's1')
    expect(path).toBe(join(root, '.veilio/sessions/copilot-s1.json'))
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const loaded = load('s1')
    expect(loaded.ok && loaded.state.minted).toEqual(['__CLS__1'])
  })

  it('starts empty, with its own salt, at the session start', () => {
    const a = start('new-1')
    const b = start('new-2')
    expect(a.ok && a.state.destroyed).toEqual([])
    expect(a.ok && b.ok && a.state.salt).not.toBe(b.ok && b.state.salt)
  })

  it('keeps a destroyed credential as a salted hash, never the value', () => {
    start('s1')
    update('s1', (s, mark) => mark(KEY))
    const text = readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8')
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(KEY.slice(4, 16))
    const loaded = load('s1')
    expect(loaded.ok && hasDestroyed(loaded.state, KEY)).toBe(true)
    expect(loaded.ok && hasDestroyed(loaded.state, 'AKIAIOSFODNN7EXAMPLF')).toBe(false)
  })

  it('the same value hashes differently in two sessions (a salt per file)', () => {
    start('s1')
    start('s2')
    update('s1', (s, mark) => mark(KEY))
    update('s2', (s, mark) => mark(KEY))
    const one = JSON.parse(readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8'))
    const two = JSON.parse(readFileSync(sessionPath(root, 'copilot', 's2'), 'utf8'))
    expect(one.destroyed[0]).not.toBe(two.destroyed[0])
  })

  it.each([
    ['../escape', 'a session id with a path in it'],
    ['a/b', 'a slash'],
    ['', 'an empty id'],
    ['x'.repeat(201), 'an id past 200 characters'],
  ])('refuses %j (%s) instead of writing outside the sessions folder', (id) => {
    expect(start(id).ok).toBe(false)
    expect(update(id, () => {}).ok).toBe(false)
    expect(load(id).ok).toBe(false)
    expect(existsSync(join(root, '.veilio'))).toBe(false)
  })

  it('refuses a session file that is a link', () => {
    mkdirSync(join(root, '.veilio/sessions'), { recursive: true })
    writeFileSync(join(root, 'elsewhere.json'), '{}')
    symlinkSync(join(root, 'elsewhere.json'), sessionPath(root, 'copilot', 's1'))
    expect(load('s1').ok).toBe(false)
    expect(start('s1').ok).toBe(false)
    expect(update('s1', () => {}).ok).toBe(false)
    expect(readFileSync(join(root, 'elsewhere.json'), 'utf8')).toBe('{}')
  })

  it('refuses a sessions folder that is a link', () => {
    mkdirSync(join(root, '.veilio'))
    mkdirSync(join(root, 'other'))
    symlinkSync(join(root, 'other'), join(root, '.veilio/sessions'))
    expect(start('s1').ok).toBe(false)
    expect(update('s1', () => {}).ok).toBe(false)
    expect(existsSync(join(root, 'other/copilot-s1.json'))).toBe(false)
  })

  it.each([
    ['not JSON', '{nope'],
    [
      'an unknown version',
      JSON.stringify({
        version: 2,
        agent: 'copilot',
        session: 's1',
        started: NOW,
        salt: 'ab'.repeat(16),
        destroyed: [],
        minted: [],
        indexed: {},
      }),
    ],
    ['a missing salt', JSON.stringify({ version: 1, agent: 'copilot', session: 's1' })],
    [
      'another session’s file',
      JSON.stringify({
        version: 1,
        agent: 'codex',
        session: 's9',
        started: NOW,
        salt: 'ab'.repeat(16),
        destroyed: [],
        minted: [],
        indexed: {},
      }),
    ],
    [
      'a quarantine under a placeholder of another kind (T022u)',
      JSON.stringify({
        version: 1,
        agent: 'copilot',
        session: 's1',
        started: NOW,
        salt: 'ab'.repeat(16),
        destroyed: [],
        minted: [],
        indexed: {},
        quarantined: { ['ab'.repeat(32)]: '__CLS__1' },
      }),
    ],
    [
      'a shown set that is not names (T022d)',
      JSON.stringify({
        version: 1,
        agent: 'copilot',
        session: 's1',
        started: NOW,
        salt: 'ab'.repeat(16),
        destroyed: [],
        minted: [],
        indexed: {},
        shown: { __CLS__1: 7 },
      }),
    ],
  ])('fails closed on %s: no state, and the file is left for the next session start', (_, text) => {
    mkdirSync(join(root, '.veilio/sessions'), { recursive: true })
    writeFileSync(sessionPath(root, 'copilot', 's1'), text, { mode: 0o600 })
    expect(load('s1').ok).toBe(false)
    expect(start('s1').ok).toBe(false)
    expect(update('s1', (s) => s.minted.push('__CLS__1')).ok).toBe(false)
    expect(readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8')).toBe(text)
  })

  it('a file anyone else can read is refused, as the map is', () => {
    start('s1')
    chmodSync(sessionPath(root, 'copilot', 's1'), 0o644)
    expect(load('s1').ok).toBe(false)
  })

  it('a session start removes session files untouched for 24 hours, and keeps newer ones', () => {
    start('old')
    start('new')
    const oldPath = sessionPath(root, 'copilot', 'old')
    utimesSync(oldPath, new Date(NOW - 25 * 3600_000), new Date(NOW - 25 * 3600_000))
    start('another')
    expect(existsSync(oldPath)).toBe(false)
    expect(existsSync(sessionPath(root, 'copilot', 'new'))).toBe(true)
  })

  it('a file deleted mid-session fails closed instead of starting over (security review)', () => {
    start('s1')
    update('s1', (s, mark) => mark(KEY))
    rmSync(sessionPath(root, 'copilot', 's1'))
    expect(load('s1').ok).toBe(false)
    expect(update('s1', () => {}).ok).toBe(false)
  })

  it('a resumed session keeps what it had destroyed', () => {
    start('s1')
    update('s1', (s, mark) => mark(KEY))
    const again = start('s1')
    expect(again.ok && hasDestroyed(again.state, KEY)).toBe(true)
  })

  it('never removes a lock another process holds, and waits for it instead', () => {
    start('s1')
    const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
    writeFileSync(lockPath, 'someone-else')
    expect(update('s1', () => {}).ok).toBe(false)
    expect(readFileSync(lockPath, 'utf8')).toBe('someone-else')
  })

  it('a holder whose lock was taken over leaves the new holder’s lock alone', () => {
    start('s1')
    const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
    update('s1', () => writeFileSync(lockPath, 'the-new-holder'))
    expect(readFileSync(lockPath, 'utf8')).toBe('the-new-holder')
  })

  it('takes over a lock left by a process that died', () => {
    start('s1')
    const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
    writeFileSync(lockPath, 'dead-holder')
    utimesSync(lockPath, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000))
    expect(update('s1', (s) => s.minted.push('__CLS__1')).ok).toBe(true)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('a session start never prunes its own file, however old (security review)', () => {
    start('long')
    update('long', (s, mark) => mark(KEY))
    const path = sessionPath(root, 'copilot', 'long')
    utimesSync(path, new Date(NOW - 30 * 3600_000), new Date(NOW - 30 * 3600_000))
    const again = start('long')
    expect(again.ok && hasDestroyed(again.state, KEY)).toBe(true)
  })

  it('a resumed session whose file is gone fails closed instead of starting fresh', () => {
    start('s1')
    rmSync(sessionPath(root, 'copilot', 's1'))
    expect(startSession(root, 'copilot', 's1', NOW, { resumed: true }).ok).toBe(false)
    expect(existsSync(sessionPath(root, 'copilot', 's1'))).toBe(false)
  })

  it('an update whose lock was taken over meanwhile fails closed and keeps the other write', () => {
    start('s1')
    const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
    const r = update('s1', (s) => {
      s.minted.push('__MINE__1')
      writeFileSync(lockPath, 'the-new-holder')
    })
    expect(r.ok).toBe(false)
    const loaded = load('s1')
    expect(loaded.ok && loaded.state.minted).toEqual([])
  })

  it('an update fails closed when the file changed under it, keeping the other write', () => {
    start('s1')
    const path = sessionPath(root, 'copilot', 's1')
    const r = update('s1', (s) => {
      s.minted.push('__MINE__1')
      const other = JSON.parse(readFileSync(path, 'utf8'))
      other.minted.push('__THEIRS__1')
      writeFileSync(path, JSON.stringify(other), { mode: 0o600 })
    })
    expect(r.ok).toBe(false)
    const loaded = load('s1')
    expect(loaded.ok && loaded.state.minted).toEqual(['__THEIRS__1'])
  })

  // T022z4: an update that loses writes nothing, the removed values included.
  it.each([
    ['its lock was taken over', (path: string) => writeFileSync(`${path}.lock`, 'the-new-holder')],
    ['the file changed under it', (path: string) => writeFileSync(path, '{}', { mode: 0o600 })],
  ])('an update that fails because %s leaves the removed values unwritten', (_, lose) => {
    start('s1')
    const removed = join(root, 'removed.json')
    const r = updateSession(
      root,
      'copilot',
      's1',
      (_s, mark) => {
        mark(KEY)
        lose(sessionPath(root, 'copilot', 's1'))
      },
      NOW,
      removed
    )
    expect(r.ok).toBe(false)
    expect(existsSync(removed)).toBe(false)
    expect(
      readdirSync(join(root, '.veilio', 'sessions')).filter((n) => n.endsWith('.tmp'))
    ).toEqual([])
  })

  it('a lock younger than any hook can live is never taken over', () => {
    start('s1')
    const lockPath = `${sessionPath(root, 'copilot', 's1')}.lock`
    writeFileSync(lockPath, 'slow-but-alive')
    utimesSync(lockPath, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000))
    expect(update('s1', () => {}).ok).toBe(false)
    expect(readFileSync(lockPath, 'utf8')).toBe('slow-but-alive')
  })

  it('two processes writing at once both keep their entries', async () => {
    const run = promisify(execFile)
    const mod = pathToFileURL(resolve(import.meta.dirname, '../src/session-state.ts')).href
    const writer = (n: number) =>
      `import { updateSession } from '${mod}'\n` +
      `for (let i = 0; i < 20; i++) {\n` +
      `  const r = updateSession(${JSON.stringify(root)}, 'copilot', 'shared', (s) => s.minted.push('__P${n}__' + i), Date.now())\n` +
      `  if (!r.ok) { console.error(r.reason); process.exit(1) }\n` +
      `}\n`
    start('shared')
    await Promise.all(
      [1, 2, 3, 4].map((n) => run('node', ['--input-type=module', '-e', writer(n)]))
    )
    const r = load('shared')
    expect(r.ok && r.state.minted.length).toBe(80)
  })
})

// T022u: a name that holds a removed credential is masked under a quarantine
// placeholder of its own. Each Copilot event is a new process, so which name
// went under which number is kept for the session: the name only in the file
// of removed values outside the project, the project's file a salted hash.
describe('the quarantine, kept for the next event (T022u)', () => {
  const NAME = 'Qm7vX2kLp9RtWorker'
  let removed: string
  beforeEach(() => {
    removed = join(root, 'home', 'copilot-s1.removed')
  })
  const keep = (fn: Parameters<typeof updateSession>[3]) =>
    updateSession(root, 'copilot', 's1', fn, NOW, removed)
  const loaded = () => {
    const r = load('s1')
    if (!r.ok) throw new Error(r.reason)
    return loadRemoved(removed, r.state)
  }

  it('each name comes back under its own placeholder; the project file holds no name', () => {
    start('s1')
    keep((s, mark, quarantine) => {
      mark(KEY)
      quarantine(NAME, '__QUARANTINED__2')
      quarantine('BrambleView', '__QUARANTINED__1')
    })
    const text = readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8')
    expect(text).not.toContain(NAME)
    expect(text).not.toContain(NAME.slice(0, 12))
    expect(text).not.toContain('BrambleView')
    const r = loaded()
    expect(r.ok && r.values).toEqual([KEY])
    expect(r.ok && r.quarantined).toEqual([
      ['__QUARANTINED__1', 'BrambleView'],
      ['__QUARANTINED__2', NAME],
    ])
    expect(statSync(removed).mode & 0o777).toBe(0o600)
  })

  it('a quarantined name missing from the file of removed values fails closed', () => {
    start('s1')
    keep((s, mark, quarantine) => {
      mark(KEY)
      quarantine(NAME, '__QUARANTINED__1')
    })
    writeFileSync(removed, JSON.stringify([KEY]), { mode: 0o600 })
    expect(loaded().ok).toBe(false)
  })

  it('a quarantine with nothing destroyed is still read from that file', () => {
    start('s1')
    keep((s, mark, quarantine) => quarantine(NAME, '__QUARANTINED__1'))
    rmSync(removed)
    expect(loaded().ok).toBe(false)
  })
})
