import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { Guard } from '../src/guard.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { writeRecordedMap } from './fixtures/recorded-map.ts'

// T022 bench (bench/results/t022-refusals.md): Claude Code's shell refused a
// cd before reads or tests that name files by placeholder. A leading cd into
// the project, then only reads or tests, gets its placeholders back; a cd that
// leaves the project, a built target, or any other cd is still refused.

let root: string
let home: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-cd-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-cd-home-')))
  execFileSync('git', ['init', '-q'], { cwd: root })
  writeRecordedMap(root, home, {
    __PKG__1: 'vellumExpiry',
    __STR__2: 'quayward_courier',
    __STR__3: 'tarn_phrasebook',
    // A segment of the project's own path (the bench's masked `var`).
    __PKG__4: basename(root),
    __PKG__5: basename(dirname(root)),
  })
  for (const [rel, text] of [
    ['gateway/tests/vellumExpiry.test.ts', 'test\n'],
    ['courier/lib/quayward_courier/tarn_phrasebook.rb', 'x = 1\n'],
  ] as const) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  // A checkout that tracks a file: an empty listing reads as no git (spec 078).
  writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  execFileSync('git', ['add', 'gateway'], { cwd: root })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

async function run(command: string) {
  const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [] })
  await g.load(root, home)
  return g.beforeTool({ tool: 'Bash', command })
}
const commandOf = (r: Awaited<ReturnType<typeof run>>) =>
  'args' in r ? String(r.args.command) : `refused: ${r.deny}`

describe('a leading cd before reads or tests (069 T022R1, R2, R4)', () => {
  it("T022R1: a cd to the project's root sent back masked is restored to the root", async () => {
    const masked = root.replace(basename(root), '__PKG__4')
    const r = await run(`cd ${masked} && cat gateway/tests/__PKG__1.test.ts`)
    expect(commandOf(r)).toBe(`cd ${root} && cat gateway/tests/vellumExpiry.test.ts`)
  })

  it('T022R2: a placeholder path relative to the folder a leading cd names', async () => {
    for (const join of [' && ', '; ']) {
      const r = await run(`cd gateway${join}npx vitest run tests/__PKG__1.test.ts`)
      expect(commandOf(r)).toBe(`cd gateway${join}npx vitest run tests/vellumExpiry.test.ts`)
    }
  })

  it('T022R4: a cd into a masked folder, then a read', async () => {
    const r = await run('cd courier/lib/__STR__2; cat __STR__3.rb')
    expect(commandOf(r)).toBe('cd courier/lib/quayward_courier; cat tarn_phrasebook.rb')
  })

  it('still refuses a cd that leaves the project, a built target, a second cd, or a write after it', async () => {
    const outside = dirname(root).replace(basename(dirname(root)), '__PKG__5')
    for (const command of [
      `cd ${outside} && cat x/__PKG__1.test.ts`,
      'cd .. && cat gateway/tests/__PKG__1.test.ts',
      'cd $(echo gateway) && cat tests/__PKG__1.test.ts',
      'cd $D && cat tests/__PKG__1.test.ts',
      'cd gateway || cat tests/__PKG__1.test.ts',
      'cd gateway | cat tests/__PKG__1.test.ts',
      'cd gateway && cd tests && cat __PKG__1.test.ts',
      'ls && cd gateway && cat tests/__PKG__1.test.ts',
      'pushd gateway && cat tests/__PKG__1.test.ts',
      "cd courier/lib/__STR__2; sed -i 's/1/2/' __STR__3.rb",
      'cd gateway && cat tests/__PKG__1.test.ts > o',
    ]) {
      const r = await run(command)
      expect('deny' in r, command).toBe(true)
    }
  })
})
