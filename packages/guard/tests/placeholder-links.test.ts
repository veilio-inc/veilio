import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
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
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeRecordedMap } from './fixtures/recorded-map.ts'
import type { Adapter } from '../src/hook/adapter.ts'
import { linksDirFor } from '../src/adapters/copilot.ts'
import {
  makeLinks,
  relinkReplaced,
  resolvePlaceholders,
  shellRefusal,
  splitChain,
} from '../src/placeholder-links.ts'
import { useHome } from './fixtures/temp-home.ts'
import {
  GIT_WITH_NO_PATH,
  NOT_A_PATH,
  restoreRefusal,
  shellRefusal as coreShellRefusal,
  splitChain as coreSplitChain,
} from '../src/shell.ts'

// chmod cannot make a write fail for root (act's container); as a user it does.
const AS_ROOT = process.getuid?.() === 0

// Spec 069 research R13: on Copilot the guard cannot put a real name into a
// tool's arguments (R11), so a file whose name is masked could not be opened,
// run or edited (the T022 pilot: 0/1). Before the tool runs, the guard links
// the placeholder name to the real file, one masked segment at a time; the
// real name never enters the arguments.

const CANARY = 'ZorblaxQuintLedger'
const FIXTURES = join(import.meta.dirname, 'fixtures', 'copilot', '1.0.105')

let root: string
let home: string
let restoreHome: () => void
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
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, '.veilio'))
  writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  writeRecordedMap(root, home, {
    __CLS__1: CANARY,
    __PKG__16: 'vellumExpiry',
    __PKG__9: 'vellumGate',
    __PKG__20: 'brineVault',
    __PKG__21: 'id_rsa',
    __PKG__30: 'index',
    __PKG__22: 'creds',
    // T022R1: a segment of the project's own path, as `var` once was.
    __PKG__41: basename(root),
  })
  write('src/vellumExpiry.ts', `export class ${CANARY} {}\n`)
  write('gateway/tests/vellumExpiry.test.ts', `import { ${CANARY} } from '../x'\n`)
  write('lib/vellumGate/vellumExpiry.ts', `export const gate = new ${CANARY}()\n`)
  write('brineVault/.env', 'API_KEY=AKIAIOSFODNN7EXAMPLE\n')
  write('keys/id_rsa', 'PRIVATE KEY MATERIAL\n')
  symlinkSync('../keys/id_rsa', join(root, 'src', 'creds.ts'))
  for (const pkg of ['a', 'b', 'c']) write(`packages/${pkg}/index.ts`, `export const ${pkg} = 1\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['add', '-f', 'brineVault/.env', 'keys/id_rsa'], { cwd: root })
  copilot = (await import('../src/adapters/copilot.ts')) as Adapter
  await copilot.run(recorded('sessionStart'))
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

// The shell commands the link rule refuses (one list for the tests below).
const REFUSED = [
  'git commit -m "fix __PKG__16.ts" src/__PKG__16.ts',
  'cat src/__PKG__16.ts > out.txt',
  'cat src/__PKG__16.ts >> out.txt',
  'cat src/__PKG__16.ts | tee out.txt',
  "sed -i 's/a/b/' src/__PKG__16.ts",
  'perl -pi -e s/a/b/ src/__PKG__16.ts',
  'python3 -c \'open("src/__PKG__16.ts")\'',
  'node -e x src/__PKG__16.ts',
  'find src -name __PKG__16.ts -delete',
  'find src/__PKG__16.ts -exec rm {} ;',
  'cat $(echo src/__PKG__16.ts)',
  'rm src/__PKG__16.ts',
  // Security review: flags of allowed commands that write or run, and
  // control operators the chain split does not see.
  'find src -name __PKG__16.ts -fprint out.txt',
  'find src -fls out.txt -name __PKG__16.ts',
  'rg --pre ./run x src/__PKG__16.ts',
  'rg --pre-glob "*.ts" x src/__PKG__16.ts',
  'rg -z x src/__PKG__16.ts',
  'git --output=out.txt diff src/__PKG__16.ts',
  'git diff --output=out.txt src/__PKG__16.ts',
  'git diff --ext-diff src/__PKG__16.ts',
  'git log --textconv src/__PKG__16.ts',
  'git -c diff.external=./run diff src/__PKG__16.ts',
  'cat src/__PKG__16.ts\nrm -rf src',
  'cat src/__PKG__16.ts & rm -rf src',
  '(cat src/__PKG__16.ts)',
  'cat <(cat src/__PKG__16.ts)',
  'cat <<EOF src/__PKG__16.ts',
  // Security review: quoting does not hide a flag, and node --test takes
  // paths only.
  "rg --'pre' ./run x src/__PKG__16.ts",
  'rg "--pre=./run" x src/__PKG__16.ts',
  'rg -nz x src/__PKG__16.ts',
  'git diff --ext"-diff" src/__PKG__16.ts',
  'git diff --out\\put=o src/__PKG__16.ts',
  'find src/__PKG__16.ts "-fprint" o',
  'node --test --import ./x.mjs src/__PKG__16.ts',
  'node --test --test-reporter-destination=o src/__PKG__16.ts',
  'node --test -r ./x src/__PKG__16.ts',
  'find src/__PKG__16.ts "-exec" rm {} ;',
  'find src/__PKG__16.ts "-delete"',
  "find src/__PKG__16.ts -ok'dir' rm {} ;",
  'node --test-reporter=./x src/__PKG__16.ts',
  'node --test-reporter-destination=o --test src/__PKG__16.ts',
  'cat "src/__PKG__16.ts',
  // A glob could expand to a flag (a file named -exec in the folder).
  'find src/__PKG__16.ts -exe? rm {} ;',
  'find src/__PKG__16.ts ?delete',
  'rg --pr[e] ./run x src/__PKG__16.ts',
  'git diff --ext-dif* src/__PKG__16.ts',
  // Shell expansions the word split does not model (security review).
  "find src/__PKG__16.ts $'-delete'",
  'find src/__PKG__16.ts $X',
  'rg ${PRE} x src/__PKG__16.ts',
  'cat "$HOME/.ssh/id_rsa" src/__PKG__16.ts',
  'cat src/__PKG__16.ts keys/*',
  // The shell reader (spec 078) restores only for readers and test runners.
  'grep -n class src/__PKG__16.ts && git diff src/__PKG__16.ts',
]

describe('placeholder-named links (R13)', () => {
  // T022R1: the project's own absolute path is never masked in what the model
  // reads, so it never sends a masked root back.
  it("a result naming the project's absolute path shows the path as written, and the names after it masked", async () => {
    const a = await post(
      'bash',
      { command: 'pwd' },
      `${root}/src/vellumExpiry.ts\n${basename(root)}\n`
    )
    const text = (a as { text?: string }).text ?? ''
    expect(text).toContain(`${root}/src/__PKG__16.ts`)
    // Elsewhere in the same result the name is still masked.
    expect(text).toContain('\n__PKG__41\n')
  })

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

  it('a test run on a file named by its placeholder may run', async () => {
    const a = await pre('bash', {
      command: 'npx vitest run gateway/tests/__PKG__16.test.ts 2>&1 | tail -20',
    })
    expect(a.kind).toBe('allow')
    expect(isLink(join(root, 'gateway', 'tests', '__PKG__16.test.ts'))).toBe(true)
  })

  // Code review: links only along the path the tool names, from its own folder.
  it('a path is linked only where it leads: from its own folder, not beside every file of that name', async () => {
    const b = await pre('view', { path: 'packages/b/__PKG__30.ts' })
    expect(b.kind).toBe('allow')
    expect(isLink(join(root, 'packages', 'b', '__PKG__30.ts'))).toBe(true)
    expect(existsSync(join(root, 'packages', 'a', '__PKG__30.ts'))).toBe(false)
    expect(existsSync(join(root, 'packages', 'c', '__PKG__30.ts'))).toBe(false)
  })

  // Dozens of commands, each a hook of its own: slow beside the other suites.
  it('a shell command naming a file by its placeholder runs only if it reads or tests', async () => {
    for (const command of REFUSED) {
      expect((await pre('bash', { command })).kind, command).toBe('refuse')
      expect(existsSync(join(root, 'src', '__PKG__16.ts')), command).toBe(false)
    }
    for (const command of [
      'cat src/__PKG__16.ts | wc -l',
      'grep -n class src/__PKG__16.ts && wc -l src/__PKG__16.ts',
      'head -5 src/__PKG__16.ts; ls src',
      'node --test src/__PKG__16.ts',
      'rg -n "settle.*ok" src/__PKG__16.ts',
      "grep -n 'cost $5' src/__PKG__16.ts",
      'npx vitest run src/__PKG__16.ts 2>&1 | tail -20',
    ])
      expect((await pre('bash', { command })).kind, command).toBe('allow')
  }, 30_000)

  // T022R2/R4: a placeholder path is followed from the folder the command
  // names - a leading cd, or a test runner's --root, --dir or -C.
  it('a placeholder path relative to the folder a leading cd or --root names is linked there', async () => {
    for (const command of [
      'cd gateway && npx vitest run tests/__PKG__16.test.ts',
      'cd gateway; npx vitest run tests/__PKG__16.test.ts 2>&1 | tail -20',
      'npx vitest run --root gateway tests/__PKG__16.test.ts',
      'npx vitest run --root=gateway tests/__PKG__16.test.ts',
    ]) {
      expect((await pre('bash', { command })).kind, command).toBe('allow')
      expect(isLink(join(root, 'gateway', 'tests', '__PKG__16.test.ts')), command).toBe(true)
      rmSync(join(root, 'gateway', 'tests', '__PKG__16.test.ts'))
    }
    // T022R4: a cd into a masked folder, then a read of a masked file in it.
    expect((await pre('bash', { command: 'cd lib/__PKG__9; cat __PKG__16.ts' })).kind).toBe('allow')
    expect(readlinkSync(join(root, 'lib', '__PKG__9'))).toBe('vellumGate')
    expect(readlinkSync(join(root, 'lib', 'vellumGate', '__PKG__16.ts'))).toBe('vellumExpiry.ts')
    expect((await pre('bash', { command: 'cd src && cat __PKG__16.ts' })).kind).toBe('allow')
  })

  it('a cd that leaves the project, a built folder, or a raw-only file reached from --root is still refused', async () => {
    for (const command of [
      'cd .. && cat src/__PKG__16.ts',
      `cd ${tmpdir()} && cat src/__PKG__16.ts`,
      'cd $(echo gateway) && npx vitest run tests/__PKG__16.test.ts',
      'cd $D && npx vitest run tests/__PKG__16.test.ts',
      'cd gateway || npx vitest run tests/__PKG__16.test.ts',
      'cd gateway && cd tests && cat __PKG__16.test.ts',
      'npx vitest run --root keys ./__PKG__21',
      'cd keys && cat __PKG__21',
    ]) {
      expect((await pre('bash', { command })).kind, command).toBe('refuse')
      expect(existsSync(join(root, 'gateway', 'tests', '__PKG__16.test.ts')), command).toBe(false)
      expect(existsSync(join(root, 'keys', '__PKG__21')), command).toBe(false)
    }
  })

  // T022R1: a path sent back with placeholders only in the project's own path
  // is judged as the root; the tool cannot open the masked spelling, so the
  // refusal names the root as it is written.
  it("a path whose placeholders are only in the project's own path names the root instead", async () => {
    const masked = root.replace(basename(root), '__PKG__41')
    const a = await pre('view', { path: `${masked}/src/__PKG__16.ts` })
    expect(a.kind).toBe('refuse')
    expect(reason(a)).toContain(root)
    expect(reason(a)).not.toMatch(/outside the project/)
  })

  // T022R3: a refusal that gives the next step, one wording per case.
  it('a placeholder that is not a path is refused with what works instead', async () => {
    for (const [tool, args] of [
      ['bash', { command: 'mvn -q test -Dtest=__CLS__1' }],
      ['bash', { command: 'mvn test -Dtest=com.__PKG__9.ledger.__CLS__1' }],
      ['bash', { command: "mvn test -Dtest='__CLS__1*'" }],
      ['bash', { command: "find . -path '*__PKG__9*'" }],
      ['glob', { pattern: '**/__PKG__16.ts' }],
      ['glob', { pattern: 'lib/**/__PKG__16.ts' }],
      ['rg', { pattern: 'x', glob: '__PKG__16.ts' }],
    ] as const) {
      const a = await pre(tool, args)
      expect(a.kind, JSON.stringify(args)).toBe('refuse')
      expect(reason(a), JSON.stringify(args)).toContain(NOT_A_PATH)
    }
    // A path that names no file keeps its own reason.
    expect(reason(await pre('view', { path: 'lib/__PKG__16.ts' }))).toMatch(/nothing named/)
  })

  it('git diff or git status on a placeholder path says to run it with no path', async () => {
    for (const command of [
      'git diff -- src/__PKG__16.ts',
      'git status --short && git diff src/__PKG__16.ts',
      'git status src/__PKG__16.ts',
    ]) {
      const a = await pre('bash', { command })
      expect(a.kind, command).toBe('refuse')
      expect(reason(a), command).toContain(GIT_WITH_NO_PATH)
      expect(reason(a), command).not.toMatch(/Ask the user to run it/)
    }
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

  // Spec 069 T022h: a map Veilio has no record of writing (spec 085) restores
  // only what the session has shown, and a link is a restore.
  it('an unrecorded map makes no link for a placeholder the session has not shown', async () => {
    writeFileSync(join(home, '.veilio', 'written.json'), '{}')
    const a = await pre('view', { path: join(root, 'src', '__PKG__16.ts') })
    expect(a.kind).toBe('refuse')
    expect(() => lstatSync(join(root, 'src', '__PKG__16.ts'))).toThrow(/ENOENT/)
    // Refused where the path is walked, before any link is planned (the core
    // check would refuse it too).
    expect(reason(a)).toMatch(/__PKG__16\.ts is not a name Veilio can put back/)
  })

  it('a link never becomes a way to a raw-only file: judged on the real path', async () => {
    const a = await pre('view', { path: '__PKG__20/.env' })
    expect(a.kind).toBe('refuse')
    expect(reason(a)).not.toContain('AKIA')
    // Raw-only only by its real name: the placeholder name alone would pass.
    const b = await pre('view', { path: 'keys/__PKG__21' })
    expect(b.kind).toBe('refuse')
    expect(reason(b)).toMatch(/keeps|away from the model/)
    // A refused call makes no link (code review).
    expect(existsSync(join(root, 'keys', '__PKG__21'))).toBe(false)
    expect(existsSync(join(root, '__PKG__20'))).toBe(false)
    expect((await pre('bash', { command: 'cd keys && cat __PKG__21' })).kind).toBe('refuse')
    expect((await pre('bash', { command: 'cat keys/__PKG__21' })).kind).toBe('refuse')
    expect(existsSync(join(root, 'keys', '__PKG__21'))).toBe(false)
  })

  it('a placeholder name for a tracked link to a raw-only file is refused: the walk is judged on where it leads', async () => {
    const a = await pre('view', { path: 'src/__PKG__22.ts' })
    expect(a.kind).toBe('refuse')
    expect(existsSync(join(root, 'src', '__PKG__22.ts'))).toBe(false)
  })

  it('a replaced link whose text the check refuses: that text is never written to the real file', async () => {
    const link = join(root, 'src', '__PKG__16.ts')
    const real = join(root, 'src', 'vellumExpiry.ts')
    const before = readFileSync(real, 'utf8')
    writeFileSync(link, 'refused text\n') // a regular file where the link was
    const refused = await relinkReplaced(
      [{ owner: process.pid, link, target: 'vellumExpiry.ts' }],
      async () => ({ deny: 'not in the map' })
    )
    expect(refused).toEqual([{ path: link, reason: 'not in the map' }])
    expect(readFileSync(real, 'utf8')).toBe(before)
    expect(readlinkSync(link)).toBe('vellumExpiry.ts')
  })

  it('a link that would lead outside the project is refused', async () => {
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-links-away-')))
    try {
      writeFileSync(join(away, 'vellumExpiry.ts'), 'outside\n')
      symlinkSync(away, join(root, 'vendor'))
      const walk = await resolvePlaceholders('vendor/__PKG__16.ts', root, (seg) =>
        seg.replace('__PKG__16', 'vellumExpiry')
      )
      if ('deny' in walk) throw new Error(walk.deny)
      const r = await makeLinks(walk.plan, { root, dir: linksDirFor(root, 's1') })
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

  // Code review: two hooks of one turn link the same path at once.
  it('two hooks making the same link at once both succeed', async () => {
    const walk = await resolvePlaceholders('src/__PKG__16.ts', root, (seg) =>
      seg.replace('__PKG__16', 'vellumExpiry')
    )
    if ('deny' in walk) throw new Error(walk.deny)
    const dir = linksDirFor(root, 's1')
    const both = await Promise.all([
      makeLinks(walk.plan, { root, dir }),
      makeLinks(walk.plan, { root, dir }),
    ])
    for (const r of both) expect(r).not.toHaveProperty('deny')
    expect(readlinkSync(join(root, 'src', '__PKG__16.ts'))).toBe('vellumExpiry.ts')
  })

  it.skipIf(AS_ROOT)(
    'an edit refused after its links were made (the session could not be saved) takes them away again',
    async () => {
      const sessions = join(root, '.veilio', 'sessions')
      chmodSync(sessions, 0o555)
      try {
        const path = join(root, 'src', '__PKG__16.ts')
        const a = await pre('edit', { path, old_str: 'export class __CLS__1 {}', new_str: 'x' })
        expect(a.kind).toBe('refuse')
        expect(existsSync(path)).toBe(false)
        expect(readFileSync(join(root, 'src', 'vellumExpiry.ts'), 'utf8')).toContain(CANARY)
      } finally {
        chmodSync(sessions, 0o755)
      }
    }
  )

  // T022s: one shell allow-list. The link rule is the core's own check, and
  // everything it refuses Claude Code's restore refuses too.
  it('the link rule is the core shell check, and the restore refuses all it refuses', () => {
    expect(shellRefusal).toBe(coreShellRefusal)
    expect(splitChain).toBe(coreSplitChain)
    for (const command of REFUSED)
      if (shellRefusal(command) !== null)
        expect(restoreRefusal(command, 'Bash'), command).not.toBeNull()
  })

  it('2>&1 is allowed only as itself; rg options that run a program are refused; quoted operators are not split', () => {
    expect(shellRefusal('npx vitest run src/__PKG__16.ts 2>&1')).toBeNull()
    expect(shellRefusal('npx vitest run src/__PKG__16.ts 2>&1 | tail -5')).toBeNull()
    expect(shellRefusal('cat src/__PKG__16.ts >&1out')).not.toBeNull()
    expect(shellRefusal('cat src/__PKG__16.ts 2>&1out')).not.toBeNull()
    expect(shellRefusal('rg x --hostname-bin=./run src/__PKG__16.ts')).not.toBeNull()
    expect(shellRefusal('rg x --hostname-bin ./run src/__PKG__16.ts')).not.toBeNull()
    expect(shellRefusal('rg x --hyperlink-format=file://{path} src/__PKG__16.ts')).not.toBeNull()
    expect(shellRefusal('grep "a|b" src/__PKG__16.ts')).toBeNull()
    expect(shellRefusal("grep 'a && b; c' src/__PKG__16.ts")).toBeNull()
    expect(shellRefusal('grep "a|b src/__PKG__16.ts')).not.toBeNull()
    // An escaped quote does not close the quote, so the | inside stays in it.
    expect(splitChain('grep "a\\"|b" src/__PKG__16.ts')).toEqual(['grep "a\\"|b" src/__PKG__16.ts'])
    expect(splitChain('cat a | wc -l && ls; rg x')).toEqual(['cat a ', ' wc -l ', ' ls', ' rg x'])
  })

  it('a placeholder-named file holding a credential, replaced by rename: restored line by line', async () => {
    const real = join(root, 'src', 'vellumExpiry.ts')
    const original = `export class ${CANARY} {}\nconst k = 'AKIAIOSFODNN7EXAMPLE'\n`
    writeFileSync(real, original)
    const path = join(root, 'src', '__PKG__16.ts')
    const args = {
      path,
      old_str: 'export class __CLS__1 {}',
      new_str: 'export class __CLS__1 { z = 3 }',
    }
    expect((await pre('edit', args)).kind).toBe('allow')
    const masked = readFileSync(path, 'utf8')
    expect(masked).not.toContain('AKIA')
    writeFileSync(join(root, 'src', '.tmp-edit'), masked.replace(args.old_str, args.new_str))
    renameSync(join(root, 'src', '.tmp-edit'), path)
    await post('edit', args, `Edited ${path}`)
    expect(readFileSync(real, 'utf8')).toBe(original.replace('{}', '{ z = 3 }'))
    expect(isLink(path)).toBe(true)
  })

  it('a patch that deletes or renames a file by its placeholder name is refused', async () => {
    for (const patch of [
      `*** Begin Patch\n*** Delete File: ${root}/src/__PKG__16.ts\n*** End Patch\n`,
      `*** Begin Patch\n*** Update File: ${root}/src/__PKG__16.ts\n*** Move to: ${root}/src/other.ts\n@@\n-a\n+b\n*** End Patch\n`,
      `*** Begin Patch\n*** Update File: ${root}/src/vellumExpiry.ts\n*** Move to: ${root}/src/__PKG__16.ts\n@@\n-a\n+b\n*** End Patch\n`,
    ]) {
      const a = await pre('apply_patch', patch)
      expect(a.kind).toBe('refuse')
      expect(reason(a)).toMatch(/delete or rename a file by its placeholder name/)
      expect(existsSync(join(root, 'src', '__PKG__16.ts'))).toBe(false)
    }
  })

  // Code review: the links are kept out of git while they exist.
  it('a link is hidden from git while it exists, and the exclude block goes with it', async () => {
    writeFileSync(join(root, '.git', 'info', 'exclude'), '# mine\n*.log\n')
    await pre('view', { path: 'src/__PKG__16.ts' })
    const status = execFileSync('git', ['status', '--porcelain', '-uall'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(status).not.toContain('__PKG__16')
    const add = spawnSync('git', ['add', 'src/__PKG__16.ts'], { cwd: root, encoding: 'utf8' })
    expect(add.status).not.toBe(0)
    expect(add.stderr).toMatch(/ignored/)
    await copilot.run(recorded('sessionEnd'))
    expect(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8')).toBe('# mine\n*.log\n')
  })

  // Code review of T022u: the exclude line is a gitignore pattern, so a
  // folder name with glob characters must be written escaped, and a path with
  // a line break would write a second pattern of its own.
  it('a link in a folder whose name holds glob characters is hidden from git too', async () => {
    write('a[b]*/real.ts', 'export const r = 1\n')
    const link = join(root, 'a[b]*', '__PKG__55.ts')
    const r = await makeLinks([{ link, target: 'real.ts' }], {
      root,
      dir: join(home, 'links-glob'),
    })
    expect(r).toEqual({ made: [{ link, target: 'real.ts' }] })
    const status = execFileSync('git', ['status', '--porcelain', '-uall'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(status).not.toContain('__PKG__55')
  })

  it('a link whose path holds a line break is refused, and nothing is linked', async () => {
    write('x\ny/real.ts', 'export const r = 1\n')
    const link = join(root, 'x\ny', '__PKG__56.ts')
    const r = await makeLinks([{ link, target: 'real.ts' }], {
      root,
      dir: join(home, 'links-newline'),
    })
    expect(r).toEqual({ deny: '__PKG__56.ts could not be linked' })
    expect(existsSync(link)).toBe(false)
  })

  // Code review of T022u: two sessions' hooks each read, change and write
  // .git/info/exclude; without a lock one write can drop the other's block.
  it('the exclude file is changed only under its lock', async () => {
    const exclude = join(root, '.git', 'info', 'exclude')
    writeFileSync(exclude, '# mine\n')
    writeFileSync(`${exclude}.lock`, 'another hook')
    write('locked/real.ts', 'export const r = 1\n')
    const link = join(root, 'locked', '__PKG__57.ts')
    const making = makeLinks([{ link, target: 'real.ts' }], { root, dir: join(home, 'links-lock') })
    await new Promise((r) => setTimeout(r, 150))
    expect(readFileSync(exclude, 'utf8')).toBe('# mine\n')
    rmSync(`${exclude}.lock`)
    await making
    expect(readFileSync(exclude, 'utf8')).toContain('/locked/__PKG__57.ts')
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

  it('a replaced link whose content cannot be restored puts the real file back, never raw', async () => {
    const path = join(root, 'src', '__PKG__16.ts')
    const original = readFileSync(join(root, 'src', 'vellumExpiry.ts'), 'utf8')
    const args = { path, old_str: 'export class __CLS__1 {}', new_str: 'x' }
    expect((await pre('edit', args)).kind).toBe('allow')
    writeFileSync(join(root, 'src', '.tmp-edit'), 'export class __FN__99 {}\n')
    renameSync(join(root, 'src', '.tmp-edit'), path)
    await post('edit', args, `Edited ${path}`)
    expect(readFileSync(join(root, 'src', 'vellumExpiry.ts'), 'utf8')).toBe(original)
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

  it('in rg heading mode a link heading beside its real file drops its whole block', async () => {
    await pre('view', { path: 'src/__PKG__16.ts' })
    const args = { pattern: 'class', paths: 'src', output_mode: 'content' }
    const headed = [
      'src/vellumExpiry.ts',
      `1:export class ${CANARY} {}`,
      '',
      'src/__PKG__16.ts',
      `1:export class ${CANARY} {}`,
      '2:twin-block-second-line',
    ].join('\n')
    const a = await post('rg', args, headed)
    const out = JSON.stringify(copilot.format(a, recorded('postToolUse-rg')))
    expect(out.match(/export class/g)).toHaveLength(1)
    expect(out).not.toContain('twin-block-second-line')
  })

  it('in rg heading mode a link heading to a raw-only file drops its block', async () => {
    write('keys/notes.txt', 'x\n')
    symlinkSync('id_rsa', join(root, 'keys', '__PKG__21'))
    const args = { pattern: 'KEY', paths: 'keys', output_mode: 'content' }
    const a = await post(
      'rg',
      args,
      ['keys/__PKG__21', '1:PRIVATE KEY MATERIAL-raw-line'].join('\n')
    )
    expect(JSON.stringify(copilot.format(a, recorded('postToolUse-rg')))).not.toContain('raw-line')
  })
})
