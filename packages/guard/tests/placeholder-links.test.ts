import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Adapter } from '../src/hook/adapter.ts'
import { linksDirFor } from '../src/adapters/copilot.ts'
import { linkPlaceholders } from '../src/placeholder-links.ts'

// Spec 069 research R13: on Copilot the guard cannot put a real name into a
// tool's arguments (R11), so a file whose name is masked could not be opened,
// run or edited (the T022 pilot: 0/1). Before the tool runs, the guard links
// the placeholder name to the real file, one masked segment at a time; the
// real name never enters the arguments.

const CANARY = 'ZorblaxQuintLedger'
const FIXTURES = join(import.meta.dirname, 'fixtures', 'copilot', '1.0.105')

let root: string
let home: string
let savedHome: string | undefined
let copilot: Adapter

const recorded = (name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...(JSON.parse(
    readFileSync(join(FIXTURES, `${name}.json`), 'utf8').replaceAll('<project>', root)
  ) as Record<string, unknown>),
  sessionId: 's1',
  ...over,
})
const pre = (toolName: string, toolArgs: unknown) =>
  copilot.run(recorded('preToolUse-view', { toolName, toolArgs }))
const post = (toolName: string, toolArgs: unknown, text: string) =>
  copilot.run(
    recorded('postToolUse-view', {
      toolName,
      toolArgs,
      toolResult: { resultType: 'success', textResultForLlm: text },
    })
  )
const reason = (a: unknown) => (a as { reason?: string }).reason ?? ''
const isLink = (p: string) => existsSync(p) && lstatSync(p).isSymbolicLink()
const write = (rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true })
  writeFileSync(join(root, rel), text)
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-links-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-links-home-')))
  savedHome = process.env.HOME
  process.env.HOME = home
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, '.veilio'))
  writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  writeFileSync(
    join(root, '.veilio', 'map.json'),
    JSON.stringify({
      version: 1,
      map: {
        __CLS__1: CANARY,
        __PKG__16: 'vellumExpiry',
        __PKG__9: 'vellumGate',
        __PKG__20: 'brineVault',
        __PKG__21: 'id_rsa',
      },
    })
  )
  write('src/vellumExpiry.ts', `export class ${CANARY} {}\n`)
  write('gateway/tests/vellumExpiry.test.ts', `import { ${CANARY} } from '../x'\n`)
  write('lib/vellumGate/vellumExpiry.ts', `export const gate = new ${CANARY}()\n`)
  write('brineVault/.env', 'API_KEY=AKIAIOSFODNN7EXAMPLE\n')
  write('keys/id_rsa', 'PRIVATE KEY MATERIAL\n')
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['add', '-f', 'brineVault/.env', 'keys/id_rsa'], { cwd: root })
  copilot = (await import('../src/adapters/copilot.ts')) as Adapter
  await copilot.run(recorded('sessionStart'))
})
afterEach(() => {
  process.env.HOME = savedHome
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe('placeholder-named links (R13)', () => {
  it('a view of a masked file name links it to the real file, and the tool may run', async () => {
    const a = await pre('view', { path: join(root, 'src', '__PKG__16.ts') })
    expect(a.kind).toBe('allow')
    const link = join(root, 'src', '__PKG__16.ts')
    expect(isLink(link)).toBe(true)
    expect(readlinkSync(link)).toBe('vellumExpiry.ts')
    expect(readFileSync(link, 'utf8')).toContain(CANARY)
  })

  it('a masked folder and a masked file in it: one link per segment', async () => {
    const a = await pre('view', { path: 'lib/__PKG__9/__PKG__16.ts' })
    expect(a.kind).toBe('allow')
    expect(readlinkSync(join(root, 'lib', '__PKG__9'))).toBe('vellumGate')
    expect(readlinkSync(join(root, 'lib', 'vellumGate', '__PKG__16.ts'))).toBe('vellumExpiry.ts')
    expect(readFileSync(join(root, 'lib', '__PKG__9', '__PKG__16.ts'), 'utf8')).toContain('gate')
  })

  it('a shell command whose placeholders are all file names may run (the pilot test command)', async () => {
    const a = await pre('bash', {
      command: 'npx vitest run --root gateway tests/__PKG__16.test.ts',
    })
    expect(a.kind).toBe('allow')
    expect(isLink(join(root, 'gateway', 'tests', '__PKG__16.test.ts'))).toBe(true)
  })

  it('a shell command with a placeholder that names no file is still refused', async () => {
    const a = await pre('bash', { command: 'grep -rn __CLS__1 src' })
    expect(a.kind).toBe('refuse')
  })

  it('a placeholder the map does not know is refused, with a reason', async () => {
    const a = await pre('view', { path: 'src/__PKG__99.ts' })
    expect(a.kind).toBe('refuse')
    expect(reason(a)).toMatch(/__PKG__99\.ts is not a name Veilio can put back/)
  })

  it('a link never becomes a way to a raw-only file: judged on the real path', async () => {
    const a = await pre('view', { path: '__PKG__20/.env' })
    expect(a.kind).toBe('refuse')
    expect(reason(a)).not.toContain('AKIA')
    // Raw-only only by its real name: the placeholder name alone would pass.
    const b = await pre('view', { path: 'keys/__PKG__21' })
    expect(b.kind).toBe('refuse')
    expect(reason(b)).toMatch(/keeps|away from the model/)
  })

  it('a link that would lead outside the project is refused', async () => {
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-links-away-')))
    try {
      writeFileSync(join(away, 'vellumExpiry.ts'), 'outside\n')
      symlinkSync(away, join(root, 'vendor'))
      const r = await linkPlaceholders(['vendor/__PKG__16.ts'], {
        root,
        files: ['vendor/vellumExpiry.ts'],
        dir: linksDirFor(root, 's1'),
        restore: (seg) => seg.replace('__PKG__16', 'vellumExpiry'),
      })
      expect(r).toEqual({ deny: expect.stringMatching(/outside the project/) })
      expect(existsSync(join(away, '__PKG__16.ts'))).toBe(false)
    } finally {
      rmSync(away, { recursive: true, force: true })
    }
  })

  it('something already under the placeholder name is never replaced', async () => {
    write('src/__PKG__16.ts', 'mine\n')
    const a = await pre('view', { path: 'src/__PKG__16.ts' })
    expect(a.kind).toBe('refuse')
    expect(lstatSync(join(root, 'src', '__PKG__16.ts')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(root, 'src', '__PKG__16.ts'), 'utf8')).toBe('mine\n')
  })

  it('an existing link to the same file is reused', async () => {
    await pre('view', { path: 'src/__PKG__16.ts' })
    expect((await pre('view', { path: 'src/__PKG__16.ts' })).kind).toBe('allow')
  })

  it('a new file under a placeholder name is still refused', async () => {
    const a = await pre('create', { path: 'src/__PKG__77.ts', file_text: 'x' })
    expect(a.kind).toBe('refuse')
    expect(existsSync(join(root, 'src', '__PKG__77.ts'))).toBe(false)
  })

  it('an edit through the link restores the real file on disk', async () => {
    const path = join(root, 'src', '__PKG__16.ts')
    const args = {
      path,
      old_str: 'export class __CLS__1 {}',
      new_str: 'export class __CLS__1 { x = 1 }',
    }
    expect((await pre('edit', args)).kind).toBe('allow')
    // The tool edits through the link: the real file, masked for it.
    writeFileSync(path, readFileSync(path, 'utf8').replace(args.old_str, args.new_str))
    await post('edit', args, `Edited ${path}`)
    expect(readFileSync(join(root, 'src', 'vellumExpiry.ts'), 'utf8')).toBe(
      `export class ${CANARY} { x = 1 }\n`
    )
    expect(isLink(path)).toBe(true)
  })

  it('a tool that replaced the link with a new file: its content goes onto the real file, the link comes back', async () => {
    const path = join(root, 'src', '__PKG__16.ts')
    const args = {
      path,
      old_str: 'export class __CLS__1 {}',
      new_str: 'export class __CLS__1 { y = 2 }',
    }
    expect((await pre('edit', args)).kind).toBe('allow')
    // Write-new-and-rename: the link itself is replaced by a regular file.
    const edited = readFileSync(path, 'utf8').replace(args.old_str, args.new_str)
    writeFileSync(join(root, 'src', '.tmp-edit'), edited)
    renameSync(join(root, 'src', '.tmp-edit'), path)
    expect(isLink(path)).toBe(false)
    await post('edit', args, `Edited ${path}`)
    expect(readFileSync(join(root, 'src', 'vellumExpiry.ts'), 'utf8')).toBe(
      `export class ${CANARY} { y = 2 }\n`
    )
    expect(isLink(path)).toBe(true)
  })

  it('the links stay across turns (agentStop) and go at sessionEnd', async () => {
    await pre('view', { path: 'lib/__PKG__9/__PKG__16.ts' })
    await copilot.run(recorded('agentStop'))
    expect(isLink(join(root, 'lib', '__PKG__9'))).toBe(true)
    await copilot.run(recorded('sessionEnd'))
    expect(existsSync(join(root, 'lib', '__PKG__9'))).toBe(false)
    expect(existsSync(join(root, 'lib', 'vellumGate', '__PKG__16.ts'))).toBe(false)
    expect(readFileSync(join(root, 'lib', 'vellumGate', 'vellumExpiry.ts'), 'utf8')).toContain(
      'gate'
    )
    const dir = linksDirFor(root, 's1')
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
  })

  it('at sessionEnd a link that now points elsewhere, or became a file, is left alone', async () => {
    await pre('view', { path: 'src/__PKG__16.ts' })
    const link = join(root, 'src', '__PKG__16.ts')
    rmSync(link)
    symlinkSync('elsewhere.ts', link)
    await copilot.run(recorded('sessionEnd'))
    expect(readlinkSync(link)).toBe('elsewhere.ts')
  })

  it('a session start removes the links of a Copilot process that has exited, and leaves a live one', async () => {
    const link = join(root, 'src', '__PKG__16.ts')
    const plant = (owner: number, session: string) => {
      const dir = linksDirFor(root, session)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'k.json'), JSON.stringify({ owner, link, target: 'vellumExpiry.ts' }))
    }
    symlinkSync('vellumExpiry.ts', link)
    plant(process.pid, 'live')
    await copilot.run(recorded('sessionStart', { sessionId: 's9', source: 'new' }))
    expect(isLink(link)).toBe(true)
    plant(spawnSync('true').pid!, 'dead')
    await copilot.run(recorded('sessionStart', { sessionId: 's9', source: 'resume' }))
    expect(isLink(link)).toBe(false)
  })

  it('a search result that lists a file and its link once each keeps only the real one', async () => {
    await pre('view', { path: 'src/__PKG__16.ts' })
    const args = { pattern: 'class', paths: 'src', output_mode: 'content' }
    const both = `${root}/src/vellumExpiry.ts:1:export class ${CANARY} {}\n${root}/src/__PKG__16.ts:1:export class ${CANARY} {}`
    const a = await post('rg', args, both)
    const out = JSON.stringify(copilot.format(a, recorded('postToolUse-rg')))
    expect(out.match(/export class/g)).toHaveLength(1)
    // A search on the link alone keeps its line.
    const only = `${root}/src/__PKG__16.ts:1:export class ${CANARY} {}`
    const b = await post('rg', { ...args, paths: 'src/__PKG__16.ts' }, only)
    expect(JSON.stringify(copilot.format(b, recorded('postToolUse-rg')))).toMatch(/export class/)
  })
})
