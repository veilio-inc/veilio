import { execFile } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
  loadSession,
  pruneSessions,
  sessionPath,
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

const update = (session: string, fn: Parameters<typeof updateSession>[3], now = NOW) =>
  updateSession(root, 'copilot', session, fn, now)

describe('session state file', () => {
  it('lives in .veilio/sessions/<agent>-<session>.json with mode 0600', () => {
    const r = update('s1', (s) => s.minted.push('__CLS__1'))
    expect(r.ok).toBe(true)
    const path = sessionPath(root, 'copilot', 's1')
    expect(path).toBe(join(root, '.veilio/sessions/copilot-s1.json'))
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const loaded = loadSession(root, 'copilot', 's1', NOW)
    expect(loaded.ok && loaded.state.minted).toEqual(['__CLS__1'])
  })

  it('starts empty, with its own salt, when there is no file yet', () => {
    const a = loadSession(root, 'copilot', 'new-1', NOW)
    const b = loadSession(root, 'copilot', 'new-2', NOW)
    expect(a.ok && a.state.destroyed).toEqual([])
    expect(a.ok && b.ok && a.state.salt).not.toBe(b.ok && b.state.salt)
  })

  it('keeps a destroyed credential as a salted hash, never the value', () => {
    update('s1', (s, mark) => mark(KEY))
    const text = readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8')
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(KEY.slice(4, 16))
    const loaded = loadSession(root, 'copilot', 's1', NOW)
    expect(loaded.ok && hasDestroyed(loaded.state, KEY)).toBe(true)
    expect(loaded.ok && hasDestroyed(loaded.state, 'AKIAIOSFODNN7EXAMPLF')).toBe(false)
  })

  it('the same value hashes differently in two sessions (a salt per file)', () => {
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
    expect(update(id, () => {}).ok).toBe(false)
    expect(loadSession(root, 'copilot', id, NOW).ok).toBe(false)
    expect(existsSync(join(root, '.veilio'))).toBe(false)
  })

  it('refuses a session file that is a link', () => {
    mkdirSync(join(root, '.veilio/sessions'), { recursive: true })
    writeFileSync(join(root, 'elsewhere.json'), '{}')
    symlinkSync(join(root, 'elsewhere.json'), sessionPath(root, 'copilot', 's1'))
    const r = loadSession(root, 'copilot', 's1', NOW)
    expect(r.ok).toBe(false)
    expect(update('s1', () => {}).ok).toBe(false)
    expect(readFileSync(join(root, 'elsewhere.json'), 'utf8')).toBe('{}')
  })

  it('refuses a sessions folder that is a link', () => {
    mkdirSync(join(root, '.veilio'))
    mkdirSync(join(root, 'other'))
    symlinkSync(join(root, 'other'), join(root, '.veilio/sessions'))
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
  ])('fails closed on %s: no state, and the file is left for the next session start', (_, text) => {
    mkdirSync(join(root, '.veilio/sessions'), { recursive: true })
    writeFileSync(sessionPath(root, 'copilot', 's1'), text, { mode: 0o600 })
    expect(loadSession(root, 'copilot', 's1', NOW).ok).toBe(false)
    expect(update('s1', (s) => s.minted.push('__CLS__1')).ok).toBe(false)
    expect(readFileSync(sessionPath(root, 'copilot', 's1'), 'utf8')).toBe(text)
  })

  it('a file anyone else can read is refused, as the map is', () => {
    update('s1', () => {})
    chmodSync(sessionPath(root, 'copilot', 's1'), 0o644)
    expect(loadSession(root, 'copilot', 's1', NOW).ok).toBe(false)
  })

  it('removes session files older than 24 hours, and keeps newer ones', () => {
    update('old', () => {}, NOW - 25 * 3600_000)
    update('new', () => {}, NOW - 1 * 3600_000)
    const oldPath = sessionPath(root, 'copilot', 'old')
    utimesSync(oldPath, new Date(NOW - 25 * 3600_000), new Date(NOW - 25 * 3600_000))
    pruneSessions(root, NOW)
    expect(existsSync(oldPath)).toBe(false)
    expect(existsSync(sessionPath(root, 'copilot', 'new'))).toBe(true)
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
    await Promise.all(
      [1, 2, 3, 4].map((n) => run('node', ['--input-type=module', '-e', writer(n)]))
    )
    const r = loadSession(root, 'copilot', 'shared', Date.now())
    expect(r.ok && r.state.minted.length).toBe(80)
  })
})
