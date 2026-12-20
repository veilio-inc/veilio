import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  chmodSync,
  readdirSync,
  lstatSync,
  symlinkSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  dropStash,
  readStash,
  restoreOnDisk,
  stashBefore,
  stashKeys,
  writtenPaths,
} from '../src/restore-on-disk.ts'
import type { Adapter } from '../src/hook/adapter.ts'
import { restoreRedactionLines } from '../src/restore-on-disk.ts'
import { Guard } from '../src/guard.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { writeRecordedMap } from './fixtures/recorded-map.ts'
import { removedFileFor, stashDirFor } from '../src/adapters/copilot.ts'
import { useHome } from './fixtures/temp-home.ts'

// chmod cannot make a write fail for root (act's container); as a user it does.
const AS_ROOT = process.getuid?.() === 0

// Spec 069 T017 (research R11): Copilot writes rewritten arguments back into
// the conversation history, so names are never restored through them. The
// tool writes with placeholders; after it, the guard restores each file it
// wrote, on disk, with the strict restore an edit has - and puts a file back
// as it was when that restore refuses.

const CANARY = 'ZorblaxQuintLedger'

// nodeIO keeps its locks under the home folder whatever home a guard is
// loaded with: every test here gets a temporary one, never the real
// ~/.veilio (069 T022z6).
let restoreLaunchHome: () => void
let tempHome: string
beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'veilio-restore-home-'))
  restoreLaunchHome = useHome(tempHome)
})
afterEach(() => {
  restoreLaunchHome()
  rmSync(tempHome, { recursive: true, force: true })
})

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

  // Code review of T022u: one file that cannot be put back stopped the rest,
  // and the caller then dropped the stash with files still holding placeholders.
  it.skipIf(AS_ROOT)(
    'a file that cannot be put back does not stop the rest, and the restore fails so the stash stays',
    async () => {
      const locked = join(dir, 'locked')
      mkdirSync(locked)
      const a = join(locked, 'a.ts')
      const b = join(dir, 'b.ts')
      writeFileSync(a, 'export class Old {}\n')
      writeFileSync(b, 'export class Other {}\n')
      const before = await stashBefore([a, b])
      writeFileSync(a, 'export class __CLS__99 {}\n')
      writeFileSync(b, 'export class __CLS__99 {}\n')
      chmodSync(locked, 0o500)
      try {
        await expect(restoreOnDisk(before, check)).rejects.toThrow()
      } finally {
        chmodSync(locked, 0o700)
      }
      expect(readFileSync(b, 'utf8')).toBe('export class Other {}\n')
    }
  )

  it('a file the tool deleted is written back with its own mode when the restore refuses', async () => {
    const gone = join(dir, 'gone.ts')
    const bad = join(dir, 'bad.ts')
    writeFileSync(gone, 'private\n', { mode: 0o600 })
    chmodSync(gone, 0o600)
    writeFileSync(bad, 'export class Old {}\n')
    const before = await stashBefore([gone, bad])
    rmSync(gone)
    writeFileSync(bad, 'export class __CLS__99 {}\n')
    await restoreOnDisk(before, check)
    expect(readFileSync(gone, 'utf8')).toBe('private\n')
    expect(statSync(gone).mode & 0o777).toBe(0o600)
  })

  it('two identical calls at once: only one keeps a stash, the other is refused', async () => {
    const a = join(dir, 'a.ts')
    writeFileSync(a, 'before\n')
    const where = { dir: join(dir, 'stashes'), key: 'k1' }
    const both = await Promise.allSettled([stashBefore([a], where), stashBefore([a], where)])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(
      String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)
    ).toMatch(/still pending/)
  })

  it('the stash outlives the event: written 0600, read until dropped, then gone', async () => {
    const a = join(dir, 'a.ts')
    writeFileSync(a, 'before\n')
    const stashDir = join(dir, '.veilio', 'sessions', 'copilot-s1')
    await stashBefore([a], { dir: stashDir, key: 'k1' })
    const files = (): string[] => (existsSync(stashDir) ? readdirSync(stashDir) : [])
    expect(files()).toHaveLength(1)
    expect(statSync(join(stashDir, files()[0]!)).mode & 0o777).toBe(0o600)
    const taken = await readStash({ dir: stashDir, key: 'k1' })
    expect(taken!.get(a)!.baseline).toBe('before\n')
    expect(await readStash({ dir: stashDir, key: 'k1' })).not.toBeNull()
    expect(await stashKeys(stashDir)).toEqual(['k1'])
    await dropStash({ dir: stashDir, key: 'k1' })
    expect(await readStash({ dir: stashDir, key: 'k1' })).toBeNull()
    expect(await stashKeys(stashDir)).toEqual([])
  })
})

// Phase-end review: a file's own redactions come back line by line, never by
// guessing a token's value. A line holding a redaction token is restored only
// from the one original line its masked line came from.
describe('redaction tokens restored line by line', () => {
  const IBAN = 'DE89370400440532013000'
  const GB = 'GB29NWBK60161331926819'
  it('a line holding a token, untouched, comes back from its original line; the edited line stays', () => {
    const original = `a\niban = "${IBAN}"\n`
    const baseline = 'a\niban = "__REDACTED_IBAN__"\n'
    expect(restoreRedactionLines('A2\niban = "__REDACTED_IBAN__"\n', original, baseline)).toEqual({
      text: `A2\niban = "${IBAN}"\n`,
    })
  })

  it('two lines masked alike from different originals cannot be told apart: refused', () => {
    const original = 'x = A\nx = B\n'
    const baseline = 'x = __REDACTED_CREDENTIAL_1__\nx = __REDACTED_CREDENTIAL_1__\n'
    expect(restoreRedactionLines(baseline, original, baseline)).toEqual({
      deny: expect.stringMatching(/cannot be told apart/),
    })
  })

  it('a, a with more, and a again: each line maps to its own original', () => {
    const original = 'a = A, X\nb = A, X, B\nc = A, X\n'
    const baseline =
      'a = __REDACTED_CREDENTIAL_1__, X\nb = __REDACTED_CREDENTIAL_1__, X, __REDACTED_CREDENTIAL_2__\nc = __REDACTED_CREDENTIAL_1__, X\n'
    expect(restoreRedactionLines(`${baseline}// more\n`, original, baseline)).toEqual({
      text: `${original}// more\n`,
    })
  })

  it('token text already in the original stays as it is; a real one comes back', () => {
    const original = 'doc: __REDACTED_CREDENTIAL_1001__\nk = SECRET\n'
    const baseline = 'doc: __REDACTED_CREDENTIAL_1001__\nk = __REDACTED_CREDENTIAL_1__\n'
    expect(restoreRedactionLines(`${baseline}x\n`, original, baseline)).toEqual({
      text: `${original}x\n`,
    })
  })

  it('two IBAN lines with different values come back each to its own, an edit elsewhere kept', () => {
    const original = `p = ${IBAN}\nq = ${GB}\nz\n`
    const baseline = 'p = __REDACTED_IBAN__\nq = __REDACTED_IBAN__\nz\n'
    expect(
      restoreRedactionLines(
        'p = __REDACTED_IBAN__\nq = __REDACTED_IBAN__\nzz\n',
        original,
        baseline
      )
    ).toEqual({
      text: `p = ${IBAN}\nq = ${GB}\nzz\n`,
    })
  })

  it('an edit to a line holding a credential is refused: the model is told to ask the user', () => {
    const r = restoreRedactionLines(
      'k = __REDACTED_CREDENTIAL_1__ // edited\n',
      'k = SECRET\n',
      'k = __REDACTED_CREDENTIAL_1__\n'
    )
    expect(r).toEqual({
      deny: expect.stringMatching(
        /an edit to a line holding a credential cannot be restored; ask the user/
      ),
    })
  })

  it('a file whose masking changed its line count, holding a token: refused', () => {
    const r = restoreRedactionLines(
      'key = __REDACTED_PRIVATE_KEY_1__\n',
      'key = -----BEGIN\nabc\n-----END\n',
      'key = __REDACTED_PRIVATE_KEY_1__\n'
    )
    expect(r).toEqual({ deny: expect.stringMatching(/line/) })
  })

  it('a file with no token in what was written is left as it is', () => {
    expect(restoreRedactionLines('x\n', 'a\nb\n', 'a\n')).toEqual({ text: 'x\n' })
  })

  it('a long CSV line returns fast', () => {
    const row = Array.from({ length: 20000 }, (_, i) =>
      i % 2 ? '__REDACTED_CREDENTIAL_1__' : 'v'
    ).join(',')
    const orig = row.replaceAll('__REDACTED_CREDENTIAL_1__', 'S3cr3tValue')
    const started = Date.now()
    expect(restoreRedactionLines(`${row}\nedited\n`, `${orig}\nx\n`, `${row}\nx\n`)).toEqual({
      text: `${orig}\nedited\n`,
    })
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('restoreWritten: redaction tokens of every form', () => {
  it('an unnumbered token the original does not hold is refused; one it holds is kept', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-rw-')))
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir })
      const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [] })
      await g.load(dir, dir)
      expect(g.restoreWritten('iban = __REDACTED_IBAN__\n', 'iban = x\n')).toEqual({
        deny: expect.stringMatching(/__REDACTED_IBAN__/),
      })
      expect(g.restoreWritten('card = __REDACTED_PAYMENT_CARD__\n', '')).toEqual({
        deny: expect.stringMatching(/PAYMENT_CARD/),
      })
      expect(g.restoreWritten('doc: __REDACTED_IBAN__\n', 'doc: __REDACTED_IBAN__\n')).toEqual({
        text: 'doc: __REDACTED_IBAN__\n',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Copilot: writes', () => {
  let root: string
  let home: string
  let restoreHome: () => void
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
    restoreHome = useHome(home)
    execFileSync('git', ['init', '-q'], { cwd: root })
    mkdirSync(join(root, 'src'))
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
    writeRecordedMap(root, home, { __CLS__1: CANARY })
    writeFileSync(
      join(root, 'src', 'ledger.ts'),
      `export class ${CANARY} {\n  settle() { return "ok" }\n}\n`
    )
    execFileSync('git', ['add', '-A'], { cwd: root })
    copilot = (await import('../src/adapters/copilot.ts')) as Adapter
    await copilot.run(recorded('sessionStart'))
  })
  afterEach(() => {
    restoreHome()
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

  // Code review of T018: an edit must match the file, which holds real names,
  // while the model writes placeholders - so the file is masked on disk first.
  it('edit on an existing file: old_str with a placeholder matches, and the real name comes back', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const args = {
      path,
      old_str: 'export class __CLS__1 {',
      new_str: 'export class __CLS__1 extends Base {',
    }
    const pre = { ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args }
    expect((await copilot.run(pre)).kind).toBe('allow')
    // The tool edits what is on disk now: the masked file.
    const onDisk = readFileSync(path, 'utf8')
    expect(onDisk).toContain(args.old_str)
    writeFileSync(path, onDisk.replace(args.old_str, args.new_str))
    const post = {
      ...recorded('postToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
      toolResult: { resultType: 'success', textResultForLlm: `Edited ${path}` },
    }
    await copilot.run(post)
    expect(readFileSync(path, 'utf8')).toBe(
      `export class ${CANARY} extends Base {\n  settle() { return "ok" }\n}\n`
    )
  })

  it('apply_patch on an existing file: context lines with a placeholder match, and the file is restored', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const patch = `*** Begin Patch\n*** Update File: ${path}\n@@ export class __CLS__1 {\n-  settle() { return "ok" }\n+  close() { return "ok" }\n*** End Patch\n`
    expect(
      (await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })).kind
    ).toBe('allow')
    expect(readFileSync(path, 'utf8')).toContain('export class __CLS__1 {')
    writeFileSync(path, readFileSync(path, 'utf8').replace('settle()', 'close()'))
    const post = {
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: { resultType: 'success', textResultForLlm: `Modified 1 file(s): ${path}` },
    }
    await copilot.run(post)
    expect(readFileSync(path, 'utf8')).toBe(
      `export class ${CANARY} {\n  close() { return "ok" }\n}\n`
    )
  })

  it('an edit the tool did not apply leaves the file as it was: masked before, unmasked after', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    const args = { path, old_str: 'no such text', new_str: 'x' }
    expect(
      (
        await copilot.run({
          ...recorded('preToolUse-apply_patch'),
          toolName: 'edit',
          toolArgs: args,
        })
      ).kind
    ).toBe('allow')
    expect(readFileSync(path, 'utf8')).not.toContain(CANARY) // masked for the tool
    // The edit fails: the tool changes nothing.
    await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
      toolResult: { resultType: 'failure', textResultForLlm: 'old_str not found' },
    })
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  // T022y3 (audit B2): a tool that ran and failed has no postToolUse either.
  // Copilot sends postToolUseFailure, and the call's file goes back there, so
  // the corrected edit that follows is not refused.
  const failure = (tool: string, toolArgs: unknown, error: string) => ({
    ...recorded('postToolUseFailure-view'),
    toolName: tool,
    toolArgs,
    error,
  })

  it('a failed edit puts its file back at once, and a corrected edit is allowed', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    const pre = (toolArgs: unknown) =>
      copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs })
    const args = { path, old_str: 'settle() { return "nope" }', new_str: 'x' }
    expect((await pre(args)).kind).toBe('allow')
    expect(readFileSync(path, 'utf8')).not.toContain(CANARY) // masked for the tool
    expect(
      await copilot.run(failure('edit', args, 'No match found for old_str'), 'postToolUseFailure')
    ).toEqual({
      kind: 'allow',
    })
    expect(readFileSync(path, 'utf8')).toBe(original)
    expect(readdirSync(stashDirFor(root, 's1'), { recursive: true }).length).toBe(0)
    // The same edit again, and a corrected one, are edits like any other.
    expect((await pre(args)).kind).toBe('allow')
    await copilot.run(failure('edit', args, 'No match found for old_str'), 'postToolUseFailure')
    expect((await pre({ path, old_str: 'return "ok"', new_str: 'return "paid"' })).kind).toBe(
      'allow'
    )
  })

  it('a failed apply_patch puts its file back at once', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    const patch = `*** Begin Patch\n*** Update File: ${path}\n@@\n-no such line\n+x\n*** End Patch\n`
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
    expect(readFileSync(path, 'utf8')).not.toContain(CANARY)
    await copilot.run(failure('apply_patch', patch, 'Failed to find context'), 'postToolUseFailure')
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  it('a tool that changed its file before failing: the real name comes back with the change', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const args = { path, old_str: 'return "ok"', new_str: 'return "paid"' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    writeFileSync(path, readFileSync(path, 'utf8').replace('return "ok"', 'return "paid"'))
    await copilot.run(failure('edit', args, 'Failed after writing'), 'postToolUseFailure')
    expect(readFileSync(path, 'utf8')).toBe(
      `export class ${CANARY} {\n  settle() { return "paid" }\n}\n`
    )
  })

  // T022z1: the restore at a failure is the one after a tool, with what the
  // session removed learned first - or the file goes back as it was.
  describe('a failed tool, after the session removed a credential', () => {
    const secret = ['Tr0ub4dor', '3xq'].join('&')
    const destroy = () =>
      copilot.run({
        ...recorded('postToolUse-bash'),
        toolResult: { resultType: 'success', textResultForLlm: `password = "${secret}"\n` },
      })

    it('a placeholder standing for text with that credential glued inside is not written back', async () => {
      await destroy()
      // The model can force a failure after a write: a patch whose first file
      // applies and whose second does not.
      const conf = join(root, 'src', 'conf.ts')
      const patch = `*** Begin Patch\n*** Add File: ${conf}\n+export const p = 1\n*** Update File: ${root}/src/ledger.ts\n@@\n-no such line\n+x\n*** End Patch\n`
      expect(await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })).toEqual(
        {
          kind: 'allow',
        }
      )
      // A map entry that holds the credential inside other text, and a file
      // that reached its placeholder some other way than the arguments.
      writeRecordedMap(root, home, {
        __CLS__1: CANARY,
        __VAR__5: `postgres://admin:${secret}@db.example/app`,
      })
      writeFileSync(conf, 'export const p = "__VAR__5"\n')
      await copilot.run(
        failure('apply_patch', patch, 'Failed to find context'),
        'postToolUseFailure'
      )
      expect(existsSync(conf) ? readFileSync(conf, 'utf8') : '').not.toContain(secret)
    })

    it('whose record of removed credentials is gone: the changed file is put back as it was', async () => {
      await destroy()
      const path = join(root, 'src', 'ledger.ts')
      const original = readFileSync(path, 'utf8')
      const args = { path, old_str: 'return "ok"', new_str: 'return "paid"' }
      expect(
        (
          await copilot.run({
            ...recorded('preToolUse-apply_patch'),
            toolName: 'edit',
            toolArgs: args,
          })
        ).kind
      ).toBe('allow')
      writeFileSync(path, readFileSync(path, 'utf8').replace('return "ok"', 'return "paid"'))
      rmSync(removedFileFor(root, 's1'))
      await copilot.run(failure('edit', args, 'Failed after writing'), 'postToolUseFailure')
      expect(readFileSync(path, 'utf8')).toBe(original)
    })
  })

  // T022z7: the sweeps restore with the same knowledge - what the stash's
  // session removed is learned first, or the file goes back as it was.
  describe('a turn end, after the session removed a credential', () => {
    const secret = ['Tr0ub4dor', '3xq'].join('&')
    const destroy = () =>
      copilot.run({
        ...recorded('postToolUse-bash'),
        toolResult: { resultType: 'success', textResultForLlm: `password = "${secret}"\n` },
      })
    const conf = () => join(root, 'src', 'conf.ts')
    const started = async () => {
      await destroy()
      const patch = `*** Begin Patch\n*** Add File: ${conf()}\n+export const p = 1\n*** End Patch\n`
      expect(await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })).toEqual(
        {
          kind: 'allow',
        }
      )
    }

    it('a placeholder standing for text with that credential glued inside is not written back', async () => {
      await started()
      writeRecordedMap(root, home, {
        __CLS__1: CANARY,
        __VAR__5: `postgres://admin:${secret}@db.example/app`,
      })
      writeFileSync(conf(), 'export const p = "__VAR__5"\n')
      await copilot.run(recorded('agentStop'))
      expect(existsSync(conf()) ? readFileSync(conf(), 'utf8') : '').not.toContain(secret)
    })

    it('whose record of removed credentials is gone: a changed file is left as it is, not restored', async () => {
      await started()
      writeFileSync(conf(), `export const p = "__CLS__1"\n`)
      rmSync(removedFileFor(root, 's1'))
      await copilot.run(recorded('agentStop'))
      // A sweep never reverts: the file keeps its placeholder.
      expect(readFileSync(conf(), 'utf8')).toBe('export const p = "__CLS__1"\n')
    })
  })

  it('a failed tool leaves the files of another call that is still running masked', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const args = { path, old_str: 'export class __CLS__1 {', new_str: 'x' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    // Another tool of the same turn fails meanwhile.
    await copilot.run(recorded('postToolUseFailure-view'), 'postToolUseFailure')
    expect(readFileSync(path, 'utf8')).not.toContain(CANARY)
  })

  // What stays (audit B2): a declined edit sends no event, so until the turn
  // ends its file is masked and another edit to it is refused.
  it('an edit that never ran: another edit to its file is refused until the turn ends', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const pre = (toolArgs: unknown) =>
      copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs })
    await pre({ path, old_str: 'export class __CLS__1 {', new_str: 'x' })
    const other = { path, old_str: 'return "ok"', new_str: 'return "paid"' }
    expect((await pre(other)).kind).toBe('refuse')
    await copilot.run(recorded('agentStop'))
    expect((await pre(other)).kind).toBe('allow')
  })

  // Code review of T020: a tool that never runs (refused by Copilot, declined
  // by the user, cut off at the deadline) has no postToolUse, so the files
  // masked for it are restored when the turn ends.
  it.each(['agentStop', 'sessionEnd'])(
    'an edit that never ran: its masked file is restored at %s',
    async (end) => {
      const path = join(root, 'src', 'ledger.ts')
      const original = readFileSync(path, 'utf8')
      const args = { path, old_str: 'export class __CLS__1 {', new_str: 'x' }
      await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
      expect(readFileSync(path, 'utf8')).not.toContain(CANARY)
      const answer = await copilot.run(recorded(end))
      expect(answer.kind).toBe('allow')
      expect(readFileSync(path, 'utf8')).toBe(original)
      expect(existsSync(stashDirFor(root, 's1'))).toBe(false)
    }
  )

  it('a restore cut short is finished when the turn ends', async () => {
    const a = join(root, 'src', 'ledger.ts')
    const b = join(root, 'src', 'use.ts')
    const patch = `*** Begin Patch\n*** Update File: ${a}\n@@\n-  settle() { return "ok" }\n+  settle() { return "done" }\n*** Add File: ${b}\n+import { __CLS__1 } from './ledger'\n*** End Patch\n`
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
    // The tool wrote both files with placeholders; the after-tool event never came.
    writeFileSync(a, readFileSync(a, 'utf8').replace('"ok"', '"done"'))
    writeFileSync(b, "import { __CLS__1 } from './ledger'\n")
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(a, 'utf8')).toBe(
      `export class ${CANARY} {\n  settle() { return "done" }\n}\n`
    )
    expect(readFileSync(b, 'utf8')).toBe(`import { ${CANARY} } from './ledger'\n`)
  })

  it.skipIf(AS_ROOT)(
    'an edit refused after its file was masked (the session could not be saved): the file goes back at once',
    async () => {
      const path = join(root, 'src', 'ledger.ts')
      const original = readFileSync(path, 'utf8')
      const sessions = join(root, '.veilio', 'sessions')
      // The stash (under the home directory) can be written, the session file cannot.
      chmodSync(sessions, 0o555)
      try {
        const args = { path, old_str: 'export class __CLS__1 {', new_str: 'x' }
        const a = await copilot.run({
          ...recorded('preToolUse-apply_patch'),
          toolName: 'edit',
          toolArgs: args,
        })
        expect(a.kind).toBe('refuse')
        expect(readFileSync(path, 'utf8')).toBe(original)
        const left = stashDirFor(root, 's1')
        expect(existsSync(left) ? readdirSync(left) : []).toEqual([])
      } finally {
        chmodSync(sessions, 0o755)
      }
    }
  )

  it.skipIf(AS_ROOT)(
    'an after-tool restore that fails partway keeps its stash, and the turn end finishes it',
    async () => {
      const a = join(root, 'src', 'ledger.ts')
      const sub = join(root, 'src', 'sub')
      mkdirSync(sub)
      const b = join(sub, 'use.ts')
      const patch = `*** Begin Patch\n*** Update File: ${a}\n@@\n-  settle() { return "ok" }\n+  settle() { return "done" }\n*** Add File: ${b}\n+import { __CLS__1 } from '../ledger'\n*** End Patch\n`
      await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
      writeFileSync(a, readFileSync(a, 'utf8').replace('"ok"', '"done"'))
      writeFileSync(b, "import { __CLS__1 } from '../ledger'\n")
      chmodSync(sub, 0o555) // its restore cannot be written
      const post = {
        ...recorded('postToolUse-apply_patch'),
        toolArgs: patch,
        toolResult: { resultType: 'success', textResultForLlm: 'Done' },
      }
      await expect(copilot.run(post)).rejects.toThrow()
      chmodSync(sub, 0o755)
      await copilot.run(recorded('agentStop'))
      expect(readFileSync(b, 'utf8')).toBe(`import { ${CANARY} } from '../ledger'\n`)
      expect(readFileSync(a, 'utf8')).toBe(
        `export class ${CANARY} {\n  settle() { return "done" }\n}\n`
      )
    }
  )

  // Security review: a repository can carry a .veilio folder of its own. A
  // stash planted there, or one naming a path outside the project, is never
  // written from.
  it('a stash planted in the project is ignored: the stashes live under the home directory', async () => {
    // Well formed, owned by this process, naming a project file: only its
    // location keeps it from being written.
    const target = join(root, 'src', 'ledger.ts')
    const before = readFileSync(target, 'utf8')
    const planted = join(root, '.veilio', 'sessions', 'copilot-s1.stash')
    mkdirSync(planted, { recursive: true })
    const entries = [
      [target, { original: Buffer.from('planted\n').toString('base64'), baseline: before }],
    ]
    writeFileSync(
      join(planted, 'k.json'),
      JSON.stringify({ owner: process.ppid, session: 's1', entries })
    )
    await copilot.run(recorded('agentStop'))
    await copilot.run({ ...recorded('sessionStart'), source: 'resume' })
    expect(readFileSync(target, 'utf8')).toBe(before)
    expect(stashDirFor(root, 's1').startsWith(home)).toBe(true)
  })

  it('a stash naming a path outside the project writes nothing', async () => {
    const target = join(home, 'victim.txt')
    writeFileSync(target, 'mine\n')
    const dir = stashDirFor(root, 's1')
    mkdirSync(dir, { recursive: true })
    const inside = join(root, 'src', 'ledger.ts')
    const before = readFileSync(inside, 'utf8')
    const entry = [
      [inside, { original: Buffer.from('changed\n').toString('base64'), baseline: before }],
      [target, { original: Buffer.from('planted\n').toString('base64'), baseline: 'mine\n' }],
    ]
    writeFileSync(join(dir, 'k.json'), JSON.stringify({ owner: process.ppid, entries: entry }))
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(target, 'utf8')).toBe('mine\n')
    expect(readFileSync(inside, 'utf8')).toBe(before)
  })

  // Code review of the turn-end restore: a stash is its process's own.
  const plant = (owner: number, files: [string, string, string][], session = 's1') => {
    const dir = stashDirFor(root, session)
    mkdirSync(dir, { recursive: true })
    const entries = files.map(([path, original, baseline]) => [
      path,
      { original: Buffer.from(original).toString('base64'), baseline },
    ])
    writeFileSync(join(dir, 'k.json'), JSON.stringify({ owner, session, entries }))
  }
  const deadPid = () => spawnSync('true').pid!

  it('a turn end leaves the stash of another Copilot process that is still running', async () => {
    const path = join(root, 'src', 'ledger.ts')
    writeFileSync(path, 'masked for a tool still running\n')
    plant(process.pid, [[path, 'original\n', 'masked for a tool still running\n']])
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(path, 'utf8')).toBe('masked for a tool still running\n')
  })

  it('a session start restores the stash of a process that has exited, and leaves a live one', async () => {
    const path = join(root, 'src', 'ledger.ts')
    writeFileSync(path, 'masked\n')
    plant(process.pid, [[path, 'original\n', 'masked\n']])
    await copilot.run({ ...recorded('sessionStart'), source: 'resume' })
    expect(readFileSync(path, 'utf8')).toBe('masked\n')
    plant(deadPid(), [[path, 'original\n', 'masked\n']])
    await copilot.run({ ...recorded('sessionStart'), source: 'resume' })
    expect(readFileSync(path, 'utf8')).toBe('original\n')
  })

  it('a sweep never reverts a file that changed since: it is left as it is, and its stash kept', async () => {
    const path = join(root, 'src', 'ledger.ts')
    // The user edited the masked file, with text the map cannot restore.
    writeFileSync(path, 'my own edit __FN__99\n')
    plant(deadPid(), [[path, 'original\n', 'masked\n']])
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(path, 'utf8')).toBe('my own edit __FN__99\n')
    expect(readdirSync(stashDirFor(root, 's1'))).toEqual(['k.json'])
  })

  it('a restored file keeps its mode', async () => {
    const path = join(root, 'src', 'run.sh')
    writeFileSync(path, `echo ${CANARY}\n`)
    chmodSync(path, 0o775)
    const args = { path, old_str: 'echo', new_str: 'printf' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    expect(readFileSync(path, 'utf8')).toBe('echo __CLS__1\n') // masked: written whole
    expect(statSync(path).mode & 0o777).toBe(0o775)
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(path, 'utf8')).toBe(`echo ${CANARY}\n`)
    expect(statSync(path).mode & 0o777).toBe(0o775)
  })

  it('an edit that writes outside the project is refused before anything is masked', async () => {
    const outside = join(home, 'elsewhere.ts')
    writeFileSync(outside, `export class ${CANARY} {}\n`)
    const args = { path: outside, old_str: 'export', new_str: 'x' }
    const a = await copilot.run({
      ...recorded('preToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
    })
    expect(a.kind).toBe('refuse')
    expect(readFileSync(outside, 'utf8')).toBe(`export class ${CANARY} {}\n`)
  })

  it.skipIf(AS_ROOT)(
    'an edit whose files cannot all be prepared puts the masked ones back at once',
    async () => {
      const a = join(root, 'src', 'ledger.ts')
      const original = readFileSync(a, 'utf8')
      const sub = join(root, 'src', 'ro')
      mkdirSync(sub)
      const b = join(sub, 'b.ts')
      writeFileSync(b, `export const x = new ${CANARY}()\n`)
      chmodSync(sub, 0o555) // b cannot be written masked
      try {
        const patch = `*** Begin Patch\n*** Update File: ${a}\n@@\n-  settle() { return "ok" }\n+  settle() { return "done" }\n*** Update File: ${b}\n@@\n-x\n+y\n*** End Patch\n`
        const r = await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
        expect(r.kind).toBe('refuse')
        expect(readFileSync(a, 'utf8')).toBe(original)
        expect(readFileSync(b, 'utf8')).toBe(`export const x = new ${CANARY}()\n`)
        const left = stashDirFor(root, 's1')
        expect(existsSync(left) ? readdirSync(left) : []).toEqual([])
      } finally {
        chmodSync(sub, 0o755)
      }
    }
  )

  // Security review: two identical calls share a stash key.
  it('an identical edit while the first is still pending is refused, and the first is left alone', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const args = { path, old_str: 'export class __CLS__1 {', new_str: 'x' }
    const pre = { ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args }
    expect((await copilot.run(pre)).kind).toBe('allow')
    const masked = readFileSync(path, 'utf8')
    expect((await copilot.run(pre)).kind).toBe('refuse')
    expect(readFileSync(path, 'utf8')).toBe(masked)
    expect(readdirSync(stashDirFor(root, 's1'))).toHaveLength(1)
  })

  it('a symlinked file stays a symlink: its target is masked and restored', async () => {
    const real = join(root, 'src', 'ledger.ts')
    const link = join(root, 'src', 'alias.ts')
    symlinkSync(real, link)
    const args = { path: link, old_str: 'export class __CLS__1 {', new_str: 'x' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).not.toContain(CANARY)
    await copilot.run(recorded('agentStop'))
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toContain(CANARY)
  })

  it('a path through a symlinked folder that leads out of the project is refused', async () => {
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-away-')))
    try {
      writeFileSync(join(away, 'a.ts'), `export class ${CANARY} {}\n`)
      symlinkSync(away, join(root, 'src', 'vendor'))
      const path = join(root, 'src', 'vendor', 'a.ts')
      const args = { path, old_str: 'export', new_str: 'x' }
      const r = await copilot.run({
        ...recorded('preToolUse-apply_patch'),
        toolName: 'edit',
        toolArgs: args,
      })
      expect(r.kind).toBe('refuse')
      expect(readFileSync(join(away, 'a.ts'), 'utf8')).toBe(`export class ${CANARY} {}\n`)
    } finally {
      rmSync(away, { recursive: true, force: true })
    }
  })

  it.skipIf(AS_ROOT)('a read-only file is not masked: the edit is refused', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    chmodSync(path, 0o444)
    try {
      const args = { path, old_str: 'export class __CLS__1 {', new_str: 'x' }
      const r = await copilot.run({
        ...recorded('preToolUse-apply_patch'),
        toolName: 'edit',
        toolArgs: args,
      })
      expect(r.kind).toBe('refuse')
      expect(readFileSync(path, 'utf8')).toBe(original)
    } finally {
      chmodSync(path, 0o644)
    }
  })

  // Code review of 2026-12-20: a file the guard cannot read is not one that
  // did not exist, which a refused restore would then delete.
  it.skipIf(AS_ROOT)('a file that cannot be read is not edited: the call is refused', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    chmodSync(path, 0o200)
    try {
      const r = await copilot.run({
        ...recorded('preToolUse-apply_patch'),
        toolName: 'create',
        toolArgs: { path, file_text: 'export class __CLS__1 {}\n' },
      })
      expect(r.kind).toBe('refuse')
    } finally {
      chmodSync(path, 0o644)
    }
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  it('after a partial sweep, only the files left stay in the stash', async () => {
    const a = join(root, 'src', 'a.ts')
    const b = join(root, 'src', 'b.ts')
    writeFileSync(a, 'masked a\n') // untouched since masking: restorable
    writeFileSync(b, 'my edit __FN__99\n') // changed, cannot be restored
    plant(deadPid(), [
      [a, 'original a\n', 'masked a\n'],
      [b, 'original b\n', 'masked b\n'],
    ])
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(a, 'utf8')).toBe('original a\n')
    // The user writes into a afterwards: a later sweep never touches it.
    writeFileSync(a, 'masked a\n')
    await copilot.run(recorded('agentStop'))
    expect(readFileSync(a, 'utf8')).toBe('masked a\n')
    expect(readFileSync(b, 'utf8')).toBe('my edit __FN__99\n')
  })

  it("another session's stash is restored with that session's own state", async () => {
    await copilot.run({ ...recorded('sessionStart'), sessionId: 's2' })
    const path = join(root, 'src', 'use.ts')
    // The tool of s2 created the file with a placeholder, then Copilot was killed.
    writeFileSync(path, "import { __CLS__1 } from './ledger'\n")
    const dir = stashDirFor(root, 's2')
    mkdirSync(dir, { recursive: true })
    const entries = [[path, { original: null, baseline: null }]]
    writeFileSync(join(dir, 'k.json'), JSON.stringify({ owner: deadPid(), session: 's2', entries }))
    await copilot.run({ ...recorded('sessionStart'), source: 'resume' })
    expect(readFileSync(path, 'utf8')).toBe(`import { ${CANARY} } from './ledger'\n`)
  })

  // T022b pilot: masking a file for an edit redacts what the secret scan takes
  // for a credential; those tokens must not be left in the file afterwards.
  it('an edit to a file holding a credential: untouched redactions come back as they were', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = `export class ${CANARY} {\n  settle() { return "ok" }\n}\nconst k = 'AKIAIOSFODNN7EXAMPLE'\nconst j = 'AKIAIOSFODNN7EXAMPLE' + settleTag\n`
    writeFileSync(path, original)
    const args = { path, old_str: 'return "ok"', new_str: 'return "done"' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    const masked = readFileSync(path, 'utf8')
    expect(masked).not.toContain('AKIAIOSFODNN7EXAMPLE')
    writeFileSync(path, masked.replace('return "ok"', 'return "done"'))
    await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
      toolResult: { resultType: 'success', textResultForLlm: `Edited ${path}` },
    })
    expect(readFileSync(path, 'utf8')).toBe(original.replace('return "ok"', 'return "done"'))
  })

  it('an edit to a line holding a credential is refused, and the file put back', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = `export class ${CANARY} {}\nconst j = 'AKIAIOSFODNN7EXAMPLE' + settleTag\n`
    writeFileSync(path, original)
    const args = { path, old_str: 'settleTag', new_str: 'settleTag // tagged' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    const masked = readFileSync(path, 'utf8')
    writeFileSync(path, masked.replace(/^(const j = .*)$/m, '$1 // tagged'))
    const after = await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
      toolResult: { resultType: 'success', textResultForLlm: `Edited ${path}` },
    })
    expect(readFileSync(path, 'utf8')).toBe(original)
    expect(JSON.stringify(after)).toMatch(/ask the user/)
  })

  it('a redaction written into a file it did not come from is refused, and the files are put back', async () => {
    const a = join(root, 'src', 'ledger.ts')
    const b = join(root, 'src', 'keys.ts')
    writeFileSync(b, "export const k = 'AKIAIOSFODNN7EXAMPLE'\n")
    const before = readFileSync(a, 'utf8')
    const patch = `*** Begin Patch\n*** Update File: ${a}\n@@\n-  settle() { return "ok" }\n+  settle() { return "ok" }\n*** End Patch\n`
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
    // The model copies the redaction token it saw elsewhere into ledger.ts.
    writeFileSync(a, readFileSync(a, 'utf8') + "const k = '__REDACTED_CREDENTIAL_1__'\n")
    await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: { resultType: 'success', textResultForLlm: 'Done' },
    })
    expect(readFileSync(a, 'utf8')).toBe(before)
  })

  it('a turn end with nothing left over changes nothing', async () => {
    const path = join(root, 'src', 'ledger.ts')
    const original = readFileSync(path, 'utf8')
    expect((await copilot.run(recorded('agentStop'))).kind).toBe('allow')
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  it('a credential found while masking a file before an edit stays redacted in later events', async () => {
    const secret = 'Tr0ub4dor&3xq'
    const path = join(root, 'src', 'conf.ts')
    writeFileSync(path, `export const password = "${secret}"\n`)
    const args = { path, old_str: 'export const', new_str: 'export const' }
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolName: 'edit', toolArgs: args })
    const later = await copilot.run({
      ...recorded('postToolUse-bash'),
      toolResult: { resultType: 'success', textResultForLlm: `logged in with ${secret}\n` },
    })
    expect(JSON.stringify(later)).not.toContain(secret)
  })

  it('a placeholder in a written path is refused', async () => {
    const pre = {
      ...recorded('preToolUse-apply_patch'),
      toolName: 'create',
      toolArgs: { path: join(root, 'src', '__CLS__1.test.ts'), file_text: 'x' },
    }
    expect((await copilot.run(pre)).kind).toBe('refuse')
  })

  it('a refused restore after a rename puts the original file back', async () => {
    const from = join(root, 'src', 'ledger.ts')
    const to = join(root, 'src', 'moved.ts')
    const original = readFileSync(from, 'utf8')
    const patch = `*** Begin Patch\n*** Update File: ${from}\n*** Move to: ${to}\n@@\n-  settle() { return "ok" }\n+  settle() { return "ok" }\n*** End Patch\n`
    expect(
      (await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })).kind
    ).toBe('allow')
    // The tool moved it, and the result holds a placeholder no map knows.
    rmSync(from)
    writeFileSync(to, 'export class __CLS__77 {}\n')
    const post = {
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: { resultType: 'success', textResultForLlm: `Moved ${from}` },
    }
    await copilot.run(post)
    expect(existsSync(to)).toBe(false)
    expect(readFileSync(from, 'utf8')).toBe(original)
  })

  it('placeholder-like text already in the file is left alone, and does not block the edit', async () => {
    const path = join(root, 'src', 'docs.ts')
    writeFileSync(path, '// a placeholder looks like __VAR__42\nexport const x = 1\n')
    const args = { path, old_str: 'export const x = 1', new_str: 'export const x = 2' }
    expect(
      (
        await copilot.run({
          ...recorded('preToolUse-apply_patch'),
          toolName: 'edit',
          toolArgs: args,
        })
      ).kind
    ).toBe('allow')
    writeFileSync(path, readFileSync(path, 'utf8').replace(args.old_str, args.new_str))
    await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolName: 'edit',
      toolArgs: args,
      toolResult: { resultType: 'success', textResultForLlm: `Edited ${path}` },
    })
    expect(readFileSync(path, 'utf8')).toBe(
      '// a placeholder looks like __VAR__42\nexport const x = 2\n'
    )
  })

  it('a file that is not valid UTF-8 is refused before the edit', async () => {
    const path = join(root, 'src', 'Legacy.java')
    writeFileSync(path, Buffer.from([0x63, 0x6c, 0x61, 0x73, 0x73, 0x20, 0xb9, 0xe6, 0x0a])) // "class " + Windows-1250 bytes
    const args = { path, old_str: 'class', new_str: 'class' }
    expect(
      (
        await copilot.run({
          ...recorded('preToolUse-apply_patch'),
          toolName: 'edit',
          toolArgs: args,
        })
      ).kind
    ).toBe('refuse')
    expect(readFileSync(path)).toEqual(
      Buffer.from([0x63, 0x6c, 0x61, 0x73, 0x73, 0x20, 0xb9, 0xe6, 0x0a])
    )
  })

  it('a placeholder standing for a credential this session destroyed is never written back', async () => {
    const secret = 'Tr0ub4dor&3xq'
    // The session destroys it in one event...
    await copilot.run({
      ...recorded('postToolUse-bash'),
      toolResult: { resultType: 'success', textResultForLlm: `password = "${secret}"\n` },
    })
    // ...and a planted map entry would put it into a file in another.
    const map = JSON.parse(readFileSync(join(root, '.veilio', 'map.json'), 'utf8'))
    map.map.__VAR__5 = secret
    writeFileSync(join(root, '.veilio', 'map.json'), JSON.stringify(map))
    const patch = `*** Begin Patch\n*** Add File: ${root}/src/conf.ts\n+export const p = __VAR__5\n*** End Patch\n`
    await copilot.run({ ...recorded('preToolUse-apply_patch'), toolArgs: patch })
    writeFileSync(join(root, 'src', 'conf.ts'), 'export const p = __VAR__5\n')
    await copilot.run({
      ...recorded('postToolUse-apply_patch'),
      toolArgs: patch,
      toolResult: { resultType: 'success', textResultForLlm: `Created ${root}/src/conf.ts` },
    })
    expect(
      existsSync(join(root, 'src', 'conf.ts'))
        ? readFileSync(join(root, 'src', 'conf.ts'), 'utf8')
        : ''
    ).not.toContain(secret)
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

// T022e (code review of the CE main merge): a file a tool wrote gets back only
// the names the session may restore - spec 085's gate, as beforeTool applies it.
describe('restoreWritten follows the shown gate', () => {
  let root: string
  let home: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-gate-')))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-gate-home-')))
    execFileSync('git', ['init', '-q'], { cwd: root })
    // A checkout that tracks a file: an empty listing reads as no git (spec 078).
    writeFileSync(join(root, 'a.ts'), 'export {}\n')
    execFileSync('git', ['add', 'a.ts'], { cwd: root })
    mkdirSync(join(root, '.veilio'))
    writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })
  const guard = async () => {
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [] })
    await g.load(root, home)
    return g
  }

  it('a map Veilio did not record: a placeholder never shown is refused, not restored', async () => {
    // Came with the files: no entry in ~/.veilio/written.json.
    writeFileSync(
      join(root, '.veilio', 'map.json'),
      JSON.stringify({ version: 1, map: { __CLS__1: 'PlantedName' } })
    )
    const out = (await guard()).restoreWritten('export class __CLS__1 {}\n', '')
    expect(out).not.toHaveProperty('text')
    expect(JSON.stringify(out)).not.toContain('PlantedName')
  })

  it('a recorded map: the same placeholder is restored', async () => {
    writeRecordedMap(root, home, { __CLS__1: 'OwnName' })
    expect((await guard()).restoreWritten('export class __CLS__1 {}\n', '')).toEqual({
      text: 'export class OwnName {}\n',
    })
  })
})
