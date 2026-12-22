import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Guard, type GuardIO } from '../src/guard.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { writeRecordedMap } from './fixtures/recorded-map.ts'
import { useHome } from './fixtures/temp-home.ts'

// Spec 069 R2 and the review of T014a-b: the hook programs run in parallel
// (Copilot runs one turn's tools at once), so a file the guard writes is
// replaced whole - never read half-written - and is the user's alone.
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'veilio-node-io-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('writes by temp file and rename, mode 0600, leaving no temp file behind', async () => {
  const path = join(dir, '.veilio', 'index.json')
  await nodeIO.write(path, 'first')
  await nodeIO.write(path, 'second')
  expect(readFileSync(path, 'utf8')).toBe('second')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(readdirSync(join(dir, '.veilio'))).toEqual(['index.json'])
})

// Spec 069 T022j: what the core's search pass asks of the disk (spec 074), as
// the Claude Code plugin answers it: links followed, a missing path is no file.
it('isFile and fileSize: a file, a link to it, a folder, a missing path', async () => {
  mkdirSync(join(dir, 'secrets'))
  writeFileSync(join(dir, 'secrets', 'db_password'), 'xq9mk2plzrvnw7\n')
  symlinkSync(join(dir, 'secrets', 'db_password'), join(dir, 'link'))
  expect(await nodeIO.isFile!(join(dir, 'secrets', 'db_password'))).toBe(true)
  expect(await nodeIO.isFile!(join(dir, 'link'))).toBe(true)
  expect(await nodeIO.isFile!(join(dir, 'secrets'))).toBe(false)
  expect(await nodeIO.isFile!(join(dir, 'missing'))).toBe(false)
  expect(await nodeIO.fileSize!(join(dir, 'link'))).toBe(15)
  expect(await nodeIO.fileSize!(join(dir, 'missing'))).toBeUndefined()
})

// Spec 069 T022q: the Node IO answers what the core asks of the disk as the
// Claude Code plugin's IO does (plugins/veilio-guard/hooks/register.ts).
describe('parity with the plugin IO (T022q)', () => {
  let root: string
  let home: string
  let restoreHome: () => void
  const mapPath = () => join(root, '.veilio', 'map.json')
  const mode = (path: string) => statSync(path).mode & 0o777
  const guard = (io: GuardIO = nodeIO) => new Guard(io, { rawOnly: [], mcpRestore: [] })
  // A chmod that changes nothing, as on a file system that ignores modes.
  const noChmod: GuardIO = { ...nodeIO, chmod: async () => {} }
  /** The session reads a file that declares a new name, so the map is saved. */
  const read = (g: Guard) => {
    const path = join(root, 'src', 'QuasarLedgerFake.ts')
    const content = 'export class QuasarLedgerFake {}\n'
    return g.afterTool(
      'Read',
      { tool: 'Read', file_path: path },
      {
        result: {
          type: 'text',
          file: { filePath: path, content, numLines: 1, startLine: 1, totalLines: 1 },
        },
      },
      Date.now() + 15_000
    )
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-node-io-root-')))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-node-io-home-')))
    restoreHome = useHome(home)
    execFileSync('git', ['init', '-q'], { cwd: root })
    writeFileSync(join(root, 'README.md'), 'A project.\n')
    execFileSync('git', ['add', 'README.md'], { cwd: root })
  })
  afterEach(() => {
    restoreHome()
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('a map with names and mode 0644 is made owner-only at load, and the guard stays on', async () => {
    writeRecordedMap(root, home, { __CLS__1: 'PaymentGateway' })
    chmodSync(mapPath(), 0o644)
    const g = guard()
    await g.load(root, home)
    expect(g.state).toBe('on')
    expect(mode(mapPath())).toBe(0o600)
  })

  it('a map with names that stays 0644 stops the guard; one that is 0600 does not', async () => {
    writeRecordedMap(root, home, { __CLS__1: 'PaymentGateway' })
    chmodSync(mapPath(), 0o600)
    const ok = guard(noChmod)
    await ok.load(root, home)
    expect(ok.state).toBe('on')
    chmodSync(mapPath(), 0o644)
    const g = guard(noChmod)
    await g.load(root, home)
    expect(g.state).toBe('stopped')
    expect(g.stoppedReason).toContain('readable by other users')
  })

  it('.veilio/.gitignore as a link that leads nowhere stops a save, and the link is left', async () => {
    mkdirSync(join(root, '.veilio'))
    symlinkSync(join(root, 'elsewhere'), join(root, '.veilio', '.gitignore'))
    const g = guard()
    await g.load(root, home)
    // The save throws, so the hook fails closed and nothing is passed on.
    await expect(read(g)).rejects.toThrow('.veilio/.gitignore does not keep the map out of git')
    expect(g.state).toBe('stopped')
    expect(lstatSync(join(root, '.veilio', '.gitignore')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(root, 'elsewhere'))).toBe(false)
  })

  it('git is run with core.fsmonitor off: the repository cannot start a program', async () => {
    const marker = join(root, 'ran')
    const monitor = join(root, 'monitor.sh')
    writeFileSync(monitor, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    execFileSync('git', ['config', 'core.fsmonitor', monitor], { cwd: root })
    expect(await nodeIO.list!(root)).toEqual(['README.md'])
    expect(existsSync(marker)).toBe(false)
    expect(await nodeIO.listVeilio!(root)).toEqual([])
    expect(existsSync(marker)).toBe(false)
  })

  it('listVeilio: only what git tracks under .veilio, any letter case', async () => {
    mkdirSync(join(root, '.Veilio'))
    writeFileSync(join(root, '.Veilio', 'map.json'), '{}')
    execFileSync('git', ['add', '.Veilio/map.json'], { cwd: root })
    expect(await nodeIO.listVeilio!(root)).toEqual(['.Veilio/map.json'])
  })

  it('an older version’s off record is removed at load', async () => {
    mkdirSync(join(home, '.veilio'), { recursive: true })
    const state = join(home, '.veilio', 'guard-state.json')
    writeFileSync(state, JSON.stringify({ projects: { [root]: { enabled: false } } }))
    const g = guard()
    await g.load(root, home)
    expect(existsSync(state)).toBe(false)
    expect(g.state).toBe('on')
  })
})
