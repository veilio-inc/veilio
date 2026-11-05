import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { restoreOnDisk, stashBefore, takeStash, writtenPaths } from '../src/restore-on-disk.ts'
import type { Adapter } from '../src/hook/adapter.ts'

// Spec 069 T017 (research R11): Copilot writes rewritten arguments back into
// the conversation history, so names are never restored through them. The
// tool writes with placeholders; after it, the guard restores each file it
// wrote, on disk, with the strict restore an edit has - and puts a file back
// as it was when that restore refuses.

const CANARY = 'ZorblaxQuintLedger'

describe('writtenPaths: the files a tool call writes', () => {
  const cwd = '/p'
  it('apply_patch: every Add, Update, Delete and Move to header, the moved-from file too', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: /p/src/new.ts',
      '+x',
      '*** Update File: src/old.ts',
      '*** Move to: src/renamed.ts',
      '@@',
      '-a',
      '+b',
      '*** Delete File: /p/src/gone.ts',
      '*** End Patch',
    ].join('\n')
    expect(writtenPaths('apply_patch', patch, cwd)!.sort()).toEqual(
      ['/p/src/gone.ts', '/p/src/new.ts', '/p/src/old.ts', '/p/src/renamed.ts'].sort()
    )
  })

  it('a header with leading spaces is read; a header-like line that does not parse makes the paths unknown', () => {
    expect(
      writtenPaths(
        'apply_patch',
        '*** Begin Patch\n  *** Update File: src/a.ts\n*** End Patch\n',
        cwd
      )
    ).toEqual(['/p/src/a.ts'])
    expect(
      writtenPaths('apply_patch', '*** Begin Patch\n***Update File: src/a.ts\n*** End Patch\n', cwd)
    ).toBeNull()
    expect(
      writtenPaths('apply_patch', '*** Begin Patch\n*** Update File:\n*** End Patch\n', cwd)
    ).toBeNull()
    // Any case: a header the patch tool may accept is never skipped.
    expect(
      writtenPaths(
        'apply_patch',
        '*** Begin Patch\n*** update file: src/a.ts\n*** End Patch\n',
        cwd
      )
    ).toBeNull()
  })

  it('edit and create: their path, made absolute', () => {
    expect(writtenPaths('edit', { path: 'src/a.ts', old_str: 'x', new_str: 'y' }, cwd)).toEqual([
      '/p/src/a.ts',
    ])
    expect(writtenPaths('create', { path: '/p/src/b.ts', file_text: 'z' }, cwd)).toEqual([
      '/p/src/b.ts',
    ])
  })

  it('a tool that writes nothing names nothing; a shell command cannot be named', () => {
    expect(writtenPaths('view', { path: 'src/a.ts' }, cwd)).toEqual([])
    expect(writtenPaths('rg', { pattern: 'x' }, cwd)).toEqual([])
    expect(writtenPaths('bash', { command: 'sed -i s/a/b/ src/a.ts' }, cwd)).toBeNull()
  })

  it('a patch with no header, or arguments of the wrong shape, cannot be named', () => {
    expect(writtenPaths('apply_patch', '*** Begin Patch\n*** End Patch\n', cwd)).toEqual([])
    expect(writtenPaths('apply_patch', { not: 'a string' }, cwd)).toBeNull()
    expect(writtenPaths('edit', { old_str: 'x' }, cwd)).toBeNull()
  })
})

describe('restoreOnDisk', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-restore-')))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // The strict restore, as the guard's check for a write gives it.
  const MAP: Record<string, string> = { __CLS__1: CANARY }
  const check = async (_path: string, text: string) => {
    const unknown = /__[A-Z]+__\d+/g.exec(text.replace(/__CLS__1\b/g, ''))
    if (unknown) return { deny: `${unknown[0]} is not in the map` }
    return { text: text.replace(/__CLS__1\b/g, MAP.__CLS__1!) }
  }

  it('restores each written file on disk with the real names', async () => {
    const a = join(dir, 'a.ts')
    writeFileSync(a, 'export class Old {}\n')
    const before = await stashBefore([a])
    writeFileSync(a, 'export class __CLS__1 {}\n')
    const r = await restoreOnDisk(before, check)
    expect(readFileSync(a, 'utf8')).toBe(`export class ${CANARY} {}\n`)
    expect(r.restored).toEqual([a])
    expect(r.putBack).toEqual([])
  })

  it('an unknown placeholder puts the file back as it was, and says so', async () => {
    const a = join(dir, 'a.ts')
    writeFileSync(a, 'export class Old {}\n')
    const before = await stashBefore([a])
    writeFileSync(a, 'export class __CLS__1 extends __CLS__99 {}\n')
    const r = await restoreOnDisk(before, check)
    expect(readFileSync(a, 'utf8')).toBe('export class Old {}\n')
    expect(r.putBack).toEqual([{ path: a, reason: expect.stringContaining('__CLS__99') }])
  })

  it('a file the tool created is removed again when its restore refuses', async () => {
    const b = join(dir, 'new.ts')
    const before = await stashBefore([b])
    writeFileSync(b, 'export class __CLS__99 {}\n')
    const r = await restoreOnDisk(before, check)
    expect(existsSync(b)).toBe(false)
    expect(r.putBack.map((p) => p.path)).toEqual([b])
  })

  it('a file the tool deleted stays deleted; one it did not touch is left alone', async () => {
    const gone = join(dir, 'gone.ts')
    const same = join(dir, 'same.ts')
    writeFileSync(gone, 'x\n')
    writeFileSync(same, 'export class __CLS__7 {}\n') // a placeholder already there before
    const before = await stashBefore([gone, same])
    rmSync(gone)
    const r = await restoreOnDisk(before, check)
    expect(existsSync(gone)).toBe(false)
    expect(readFileSync(same, 'utf8')).toBe('export class __CLS__7 {}\n')
    expect(r.restored).toEqual([])
  })

  it('the stash outlives the event: written 0600, read once, then gone', async () => {
    const a = join(dir, 'a.ts')
    writeFileSync(a, 'before\n')
    const stashDir = join(dir, '.veilio', 'sessions', 'copilot-s1')
    await stashBefore([a], { dir: stashDir, key: 'k1' })
    const files = (): string[] => (existsSync(stashDir) ? readdirSync(stashDir) : [])
    expect(files()).toHaveLength(1)
    expect(statSync(join(stashDir, files()[0]!)).mode & 0o777).toBe(0o600)
    const taken = await takeStash({ dir: stashDir, key: 'k1' })
    expect(taken!.get(a)).toBe('before\n')
    expect(await takeStash({ dir: stashDir, key: 'k1' })).toBeNull()
  })
})

describe('Copilot: writes', () => {
  let root: string
  let home: string
  let savedHome: string | undefined
  let copilot: Adapter
  const FIXTURES = join(import.meta.dirname, 'fixtures', 'copilot', '1.0.105')
  const recorded = (name: string): Record<string, unknown> => ({
    ...(JSON.parse(
      readFileSync(join(FIXTURES, `${name}.json`), 'utf8').replaceAll('<project>', root)
    ) as Record<string, unknown>),
    sessionId: 's1',
  })

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-copilot-writes-')))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-copilot-home-')))
    savedHome = process.env.HOME
    process.env.HOME = home
    execFileSync('git', ['init', '-q'], { cwd: root })
    mkdirSync(join(root, 'src'))
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
    writeFileSync(
      join(root, '.veilio', 'map.json'),
      JSON.stringify({ version: 1, map: { __CLS__1: CANARY } })
    )
    writeFileSync(
      join(root, 'src', 'ledger.ts'),
      `export class ${CANARY} {\n  settle() { return "ok" }\n}\n`
    )
    execFileSync('git', ['add', '-A'], { cwd: root })
    copilot = (await import('../src/adapters/copilot.ts')) as Adapter
    await copilot.run(recorded('sessionStart'))
  })
  afterEach(() => {
    process.env.HOME = savedHome
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('a patch is restored on disk after the tool, its result masked, its arguments never rewritten', async () => {
    const patch = `*** Begin Patch\n*** Add File: ${root}/src/use.ts\n+import { __CLS__1 } from './ledger'\n*** End Patch\n`
    const pre = { ...recorded('preToolUse-apply_patch'), toolArgs: patch }
    const before = await copilot.run(pre)
    expect(before.kind).toBe('allow')
    // The tool writes what the model wrote: placeholders.
    writeFileSync(join(root, 'src', 'use.ts'), "import { __CLS__1 } from './ledger'\n")
    const post = {
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: {
        resultType: 'success',
        textResultForLlm: `Created 1 file(s): ${root}/src/use.ts`,
      },
    }
    const after = await copilot.run(post)
    expect(readFileSync(join(root, 'src', 'use.ts'), 'utf8')).toBe(
      `import { ${CANARY} } from './ledger'\n`
    )
    const out = JSON.stringify(copilot.format(after, post))
    expect(out).not.toContain(CANARY)
    expect(out).not.toContain('modifiedArgs')
  })

  it('preToolUse refuses an edit the map cannot restore', async () => {
    const patch = `*** Begin Patch\n*** Update File: ${root}/src/ledger.ts\n@@\n-  settle() { return "ok" }\n+  __FN__99() { return "ok" }\n*** End Patch\n`
    const a = await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
    expect(a.kind).toBe('refuse')
  })

  it('a shell command carrying a placeholder is refused: its writes cannot be named', async () => {
    const withPlaceholder = await copilot.run({
      ...recorded('preToolUse-bash'),
      toolArgs: { command: "sed -i 's/__CLS__1/Other/' src/ledger.ts", description: 'rename' },
    })
    expect(withPlaceholder.kind).toBe('refuse')
    const plain = await copilot.run({
      ...recorded('preToolUse-bash'),
      toolArgs: { command: 'git status --short', description: 'status' },
    })
    expect(plain.kind).toBe('allow')
  })

  it('a written file whose restore refuses is put back, and the result says so', async () => {
    const patch = `*** Begin Patch\n*** Add File: ${root}/src/bad.ts\n+export const x = 1\n*** End Patch\n`
    expect(
      (await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })).kind
    ).toBe('allow')
    // Between the check and the write, the file came out with a placeholder no map holds.
    writeFileSync(join(root, 'src', 'bad.ts'), 'export const x = __VAR__42\n')
    const post = {
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: {
        resultType: 'success',
        textResultForLlm: `Created 1 file(s): ${root}/src/bad.ts`,
      },
    }
    const after = await copilot.run(post)
    expect(existsSync(join(root, 'src', 'bad.ts'))).toBe(false)
    expect(JSON.stringify(copilot.format(after, post))).toMatch(/put back|not written/i)
  })
})
