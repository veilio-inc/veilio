import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PROGRAM,
  indexMark,
  isIndexing,
  runIndexing,
  startIndexing,
} from '../../src/adapters/indexing.ts'
import { openForIndex } from '../../src/adapters/copilot.ts'
import { createKey, openSession, rememberSession } from '../../src/adapters/codex-session.ts'
import { Guard } from '../../src/guard.ts'
import { nodeIO } from '../../src/hook/node-io.ts'
import { STAMP, hash } from '../../src/hook/stamp.ts'
import { sessionPath, startSession } from '../../src/session-state.ts'
import { useHome } from '../fixtures/temp-home.ts'

// A project too large for the hooks' time: its index is finished by a program
// of its own (2026-12-28). No file is indexed before the test does it.
const SESSION = 'i1'
const NAMES = Array.from(
  { length: 12 },
  (_, i) => `QuillHarbor${String.fromCharCode(65 + i)}Ledger`
)

let root: string
let home: string
let restoreHome: () => void

const mark = () => {
  mkdirSync(dirname(indexMark(root)), { recursive: true })
  writeFileSync(indexMark(root), '')
}
const names = () => {
  const path = join(root, '.veilio', 'map.json')
  if (!existsSync(path)) return []
  return Object.values((JSON.parse(readFileSync(path, 'utf8')) as { map: object }).map)
}
const session = async (indexer = false) => {
  const opened = await openSession(root, root, SESSION, false, indexer)
  if ('stopped' in opened) throw new Error(opened.stopped)
  return opened
}
const cat = (g: Guard, stdout: string) =>
  g.afterTool(
    'Bash',
    { tool: 'Bash', command: 'cat notes' },
    { result: { stdout } },
    Date.now() + 9_000
  )

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-index-project-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-index-home-')))
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, 'src'))
  NAMES.forEach((name, i) =>
    writeFileSync(join(root, 'src', `part${i}.ts`), `export class ${name} {}\n`)
  )
  execFileSync('git', ['add', '-A'], { cwd: root })
  const started = startSession(root, 'codex', SESSION, Date.now())
  if (!started.ok) throw new Error(started.reason)
  if (!startSession(root, 'copilot', SESSION, Date.now()).ok) throw new Error('no session')
  createKey(root, SESSION)
  rememberSession(root, started.state, false)
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe.each(['codex', 'copilot'] as const)('the index a %s session could not finish', (agent) => {
  it('is finished and saved, and the hooks take it over', async () => {
    await runIndexing(agent, root, root, SESSION)
    expect(names()).toEqual(expect.arrayContaining(NAMES))
    expect(isIndexing(root)).toBe(false)
    const { g } = await session()
    await g.index!.start()
    expect(g.index!.state).toBe('complete')
  })

  it('goes on in a program of its own after the hook that started it', async () => {
    startIndexing(agent, root, root, SESSION)
    const until = Date.now() + 20_000
    while (Date.now() < until && (names().length < NAMES.length || isIndexing(root)))
      await new Promise((r) => setTimeout(r, 50))
    expect(names()).toEqual(expect.arrayContaining(NAMES))
    expect(isIndexing(root)).toBe(false)
  }, 30_000)

  it('is left alone by a second program, and by one of no session', async () => {
    mark()
    await runIndexing(agent, root, root, SESSION)
    expect(names()).toEqual([])
    expect(isIndexing(root)).toBe(true)
    rmSync(indexMark(root))
    const r = spawnSync(process.execPath, [PROGRAM, 'index', agent, root, root, 'none'], {
      env: { ...process.env, HOME: homedir() },
      encoding: 'utf8',
    })
    expect([r.status, r.stdout, names()]).toEqual([0, '', []])
    expect(isIndexing(root)).toBe(false)
  })

  it('is taken up again when the program died', async () => {
    mark()
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(indexMark(root), old, old)
    expect(isIndexing(root)).toBe(false)
    await runIndexing(agent, root, root, SESSION)
    expect(names()).toEqual(expect.arrayContaining(NAMES))
  })

  it('never puts a value the session removed into the map', async () => {
    const opened = agent === 'codex' ? await session() : await openForIndex(root, SESSION)
    if ('stopped' in opened) throw new Error(opened.stopped)
    const { g, keep } = opened
    g.destroyed.learn([`${NAMES[3]}-9f8e7d6c5b4a`, NAMES[3]!])
    expect(keep()).toBe(true)
    await runIndexing(agent, root, root, SESSION)
    expect(names()).not.toContain(NAMES[3])
    expect(names()).toEqual(expect.arrayContaining(NAMES.filter((n) => n !== NAMES[3])))
    expect(isIndexing(root)).toBe(false)
  })
})

describe('a session file set back while another program has the session open', () => {
  it.each([
    ['the indexer', true],
    ['a hook', false],
  ])('is not taken by %s, and the next hook stops', async (_who, indexer) => {
    const file = sessionPath(root, 'codex', SESSION)
    const other = await session(indexer)
    const before = readFileSync(file, 'utf8')
    const hook = await session()
    hook.g.destroyed.learn(['Tr0ub4dor-horse-9'])
    expect(hook.keep()).toBe(true)
    writeFileSync(file, before)
    expect(other.keep()).toBe(false)
    await expect(session()).rejects.toThrow(/changed outside Veilio/)
  })

  it('what the hooks removed stays in their copy when the indexer saves', async () => {
    const other = await session(true)
    const hook = await session()
    hook.g.destroyed.learn(['Tr0ub4dor-horse-9'])
    expect(hook.keep()).toBe(true)
    expect(other.keep()).toBe(true)
    expect((await session()).g.destroyed.values).toContain('Tr0ub4dor-horse-9')
  })
})

describe('a hook, while the index is being finished', () => {
  it('withholds a file it cannot place at once, and says to wait', async () => {
    mark()
    const { g } = await session()
    const out = await cat(g, 'see src/gone.ts\n')
    expect(out).toMatchObject({ deny: expect.stringMatching(/goes on by itself: run the command/) })
    // It did not go through the project itself.
    expect(g.index!.indexed.size).toBe(0)
  })

  it('indexes the file a result names, and leaves the saved index to the program', async () => {
    mark()
    const { g } = await session()
    const out = await cat(g, `src/part0.ts: ${NAMES[0]}\n`)
    expect(JSON.stringify(out)).not.toContain(NAMES[0])
    expect(names()).toContain(NAMES[0])
    expect(existsSync(join(root, '.veilio', 'index.json'))).toBe(false)
  })

  it('finds the file of a path that is masked already', async () => {
    writeFileSync(join(root, 'src', `${NAMES[0]}.ts`), 'export const a = 1\n')
    execFileSync('git', ['add', '-A'], { cwd: root })
    const first = new Guard(nodeIO, {
      rawOnly: [],
      mcpRestore: [],
      savedIndex: { hash, stamp: STAMP },
    })
    await first.load(root, home)
    await first.indexFiles(['src/part0.ts'], Date.now() + 9_000)
    mark()
    const { g } = await session()
    const placeholder = Object.entries(g.map).find(([, name]) => name === NAMES[0])![0]
    const text = `src/${placeholder}.ts\n`
    expect(await cat(g, text)).toEqual({ result: { stdout: text } })
  })
})
