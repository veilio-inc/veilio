import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = resolve('scripts/sync-guard-core.mjs')
const CORE = [
  'fields',
  'frontmatter',
  'guard',
  'host',
  'index',
  'listings',
  'mapfile',
  'paths',
  'policy',
  'prompt-fields',
  'reading',
  'rules',
  'saved-index',
  'scrub',
  'search',
  'shell',
  'ui',
]
const DEST = 'plugins/veilio-guard/vendor/guard'

let root: string
const run = (...args: string[]) => {
  try {
    execFileSync('node', [SCRIPT, ...args], { cwd: root, stdio: 'pipe' })
    return 0
  } catch (e) {
    return (e as { status: number }).status
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sync-guard-core-'))
  mkdirSync(join(root, 'packages/guard/src'), { recursive: true })
  for (const f of CORE) writeFileSync(join(root, 'packages/guard/src', `${f}.ts`), `// ${f}\n`)
  writeFileSync(
    join(root, 'packages/guard/src/engine.ts'),
    "// shim\nexport * from '@veilio-inc/engine'\n"
  )
  writeFileSync(join(root, 'packages/guard/src/session-state.ts'), '// not core\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('sync-guard-core', () => {
  it('copies the 17 core files byte for byte and points engine.ts at the vendored engine', () => {
    expect(run()).toBe(0)
    for (const f of CORE)
      expect(readFileSync(join(root, DEST, `${f}.ts`), 'utf8')).toBe(`// ${f}\n`)
    expect(readFileSync(join(root, DEST, 'engine.ts'), 'utf8')).toBe(
      "// shim\nexport * from '../engine/index.js'\n"
    )
    expect(() => readFileSync(join(root, DEST, 'session-state.ts'))).toThrow()
    expect(run('--check')).toBe(0)
  })

  it('--check fails on a changed vendored file', () => {
    run()
    writeFileSync(join(root, DEST, 'scrub.ts'), '// edited by hand\n')
    expect(run('--check')).toBe(1)
  })

  it('--check fails on an extra file in the vendored copy', () => {
    run()
    writeFileSync(join(root, DEST, 'stray.ts'), '\n')
    expect(run('--check')).toBe(1)
  })

  it('--check fails on a changed engine.ts', () => {
    run()
    writeFileSync(join(root, DEST, 'engine.ts'), "export * from '@veilio-inc/engine'\n")
    expect(run('--check')).toBe(1)
  })

  it('a missing core source file is a usage error, not a silent skip', () => {
    rmSync(join(root, 'packages/guard/src/policy.ts'))
    expect(run()).toBe(2)
    expect(run('--check')).toBe(2)
  })

  it('--check fails when the source engine.ts changes and the copy does not', () => {
    run()
    writeFileSync(
      join(root, 'packages/guard/src/engine.ts'),
      "export { restore } from '@veilio-inc/engine'\n"
    )
    expect(run('--check')).toBe(1)
  })

  it('refuses an engine.ts that does not import the package exactly once', () => {
    writeFileSync(join(root, 'packages/guard/src/engine.ts'), "export * from './local.ts'\n")
    expect(run()).toBe(2)
  })

  it('refuses a core file importing a sibling the list leaves out', () => {
    writeFileSync(join(root, 'packages/guard/src/scrub.ts'), "import { t } from './tokens.ts'\n")
    writeFileSync(join(root, 'packages/guard/src/tokens.ts'), 'export const t = 1\n')
    expect(run()).toBe(2)
    expect(run('--check')).toBe(2)
  })

  it('ignores dotfiles such as a Finder .DS_Store in the copy', () => {
    run()
    writeFileSync(join(root, DEST, '.DS_Store'), '')
    expect(run('--check')).toBe(0)
  })
})
