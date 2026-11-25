import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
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
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WRITTEN_RECORD_FILE, writtenRecordValue } from '@veilio-inc/engine'
import { Guard, type GuardIO } from '../src/guard.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { withLock } from '../src/session-state.ts'
import { writeRecordedMap } from './fixtures/recorded-map.ts'
import { useHome } from './fixtures/temp-home.ts'

// Spec 069 T022f (code review of the CE main merge, correctness #3): Copilot
// runs each hook event in a process of its own, and a save is two writes -
// the map, then the record of maps Veilio wrote (spec 085). A second hook
// that read the map between the two saw a map its record did not match, so
// its own save went unrecorded and the project stayed "not recorded" for
// good. The lock under ~/.veilio/locks holds the two together.

const sha = (t: string) => createHash('sha256').update(t).digest('hex')

let root: string
let home: string
let restoreHome: () => void

const mapPath = () => join(root, '.veilio', 'map.json')
const mapText = () => readFileSync(mapPath(), 'utf8')
const savedNames = () => Object.values((JSON.parse(mapText()) as { map: object }).map)
const recordText = () => readFileSync(join(home, '.veilio', WRITTEN_RECORD_FILE), 'utf8')
const recordedHash = () => (JSON.parse(recordText()) as Record<string, string>)[root]
const lockFile = () => join(home, '.veilio', 'locks', `${sha(mapPath()).slice(0, 32)}.lock`)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-maplock-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-maplock-home-')))
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, '.veilio'))
  writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  writeFileSync(join(root, 'README.md'), 'A project.\n')
  // A listing with no file counts as "no git": one is tracked.
  execFileSync('git', ['add', 'README.md'], { cwd: root })
  writeRecordedMap(root, home, { __CLS__1: 'PaymentGateway' })
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

/** One hook process: the Node IO, with a hook after its map write and a
 *  signal when it asks for the lock. */
function hookProcess() {
  const on = {
    mapWritten: null as null | (() => Promise<void>),
    lockAsked: null as null | (() => void),
  }
  const io: GuardIO = {
    ...nodeIO,
    write: async (path, text) => {
      await nodeIO.write(path, text)
      const run = on.mapWritten
      if (path === mapPath() && run) {
        on.mapWritten = null
        await run()
      }
    },
    exclusive: (key, fn) => {
      on.lockAsked?.()
      return nodeIO.exclusive!(key, fn)
    },
  }
  return { guard: new Guard(io, { rawOnly: [], mcpRestore: [] }), on }
}

/** The session reads a file that declares `name` (a new name is saved). */
async function reads(guard: Guard, name: string): Promise<string> {
  const path = join(root, 'src', `${name}.ts`)
  const out = await guard.afterTool(
    'Read',
    { tool: 'Read', file_path: path },
    {
      result: {
        type: 'text',
        file: {
          filePath: path,
          content: `export class ${name} {}\n`,
          numLines: 1,
          startLine: 1,
          totalLines: 1,
        },
      },
    },
    Date.now() + 15_000
  )
  return JSON.stringify(out)
}

/** Settles once `other` has asked for the lock and had time to run on if the
 *  lock did not hold it, or, with no lock asked, when what it was doing is over. */
const until = (other: ReturnType<typeof hookProcess>, work: Promise<unknown>) =>
  Promise.race([
    new Promise<void>((asked) => (other.on.lockAsked = asked)).then(
      () => new Promise<void>((r) => setTimeout(r, 200))
    ),
    work.then(
      () => undefined,
      () => undefined
    ),
  ])

async function expectRecorded(): Promise<void> {
  expect(recordedHash()).toBe(writtenRecordValue(sha(mapText()), sha('')))
  const fresh = new Guard(nodeIO, { rawOnly: [], mcpRestore: [] })
  await fresh.load(root, home)
  expect(fresh.notices.join('\n')).not.toMatch(/was not written by Veilio/)
}

describe('the map and its record across hook processes (T022f)', () => {
  it('a second hook saving between the first one’s map write and its record: the map stays recorded', async () => {
    const a = hookProcess()
    const b = hookProcess()
    await a.guard.load(root, home)
    await b.guard.load(root, home)
    let second: Promise<string> | undefined
    a.on.mapWritten = async () => {
      second = reads(b.guard, 'NebulaRouterFake')
      await until(b, second)
    }
    await reads(a.guard, 'QuasarLedgerFake')
    expect(second).toBeDefined()
    await second
    expect(savedNames()).toEqual(
      expect.arrayContaining(['PaymentGateway', 'QuasarLedgerFake', 'NebulaRouterFake'])
    )
    await expectRecorded()
  })

  it('a second hook loading between the first one’s map write and its record does not see an unrecorded map', async () => {
    const a = hookProcess()
    const b = hookProcess()
    await a.guard.load(root, home)
    let loading: Promise<void> | undefined
    a.on.mapWritten = async () => {
      loading = b.guard.load(root, home)
      await until(b, loading)
    }
    await reads(a.guard, 'QuasarLedgerFake')
    expect(loading).toBeDefined()
    await loading
    expect(b.guard.notices.join('\n')).not.toMatch(/was not written by Veilio/)
    await reads(b.guard, 'NebulaRouterFake')
    await expectRecorded()
  })

  it('a lock that never frees: the save fails, and neither the map nor the record is written', async () => {
    const { guard } = hookProcess()
    await guard.load(root, home)
    const [map, record] = [mapText(), recordText()]
    mkdirSync(join(home, '.veilio', 'locks'), { recursive: true })
    writeFileSync(lockFile(), 'another-hook')
    const out = await reads(guard, 'QuasarLedgerFake').then(
      (text) => ({ text, failed: '' }),
      (err: unknown) => ({ text: '', failed: String(err) })
    )
    expect(out.failed).toMatch(/the map is locked by another hook/)
    expect(out.text).not.toContain('QuasarLedgerFake')
    expect(mapText()).toBe(map)
    expect(recordText()).toBe(record)
    expect(readFileSync(lockFile(), 'utf8')).toBe('another-hook')
  }, 15_000)
})

describe('withLock', () => {
  const path = () => join(home, 'thing')

  it('two holders run one after the other', async () => {
    const log: string[] = []
    let free!: () => void
    const first = withLock(path(), async () => {
      log.push('first in')
      await new Promise<void>((r) => (free = r))
      log.push('first out')
    })
    const second = withLock(path(), async () => void log.push('second in'))
    await new Promise((r) => setTimeout(r, 50))
    expect(log).toEqual(['first in'])
    free()
    await Promise.all([first, second])
    expect(log).toEqual(['first in', 'first out', 'second in'])
    expect(existsSync(`${path()}.lock`)).toBe(false)
  })

  it('a lock older than any real update (its holder died) is taken over', async () => {
    writeFileSync(`${path()}.lock`, 'dead-holder')
    const old = new Date(Date.now() - 120_000)
    utimesSync(`${path()}.lock`, old, old)
    expect(await withLock(path(), async () => 'ran')).toBe('ran')
    expect(existsSync(`${path()}.lock`)).toBe(false)
  }, 15_000)

  it('a lock that stays held throws, and the holder’s lock is left', async () => {
    writeFileSync(`${path()}.lock`, 'live-holder')
    let ran = false
    await expect(withLock(path(), async () => void (ran = true))).rejects.toThrow(
      /the map is locked by another hook/
    )
    expect(ran).toBe(false)
    expect(readFileSync(`${path()}.lock`, 'utf8')).toBe('live-holder')
  }, 15_000)
})
