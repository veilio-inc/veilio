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
  'rules',
  'scrub',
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
  writeFileSync(join(root, 'packages/guard/src/engine.ts'), "export * from '@veilio-inc/engine'\n")
  writeFileSync(join(root, 'packages/guard/src/session-state.ts'), '// not core\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('sync-guard-core', () => {
  it('copies the 12 core files byte for byte and points engine.ts at the vendored engine', () => {
    expect(run()).toBe(0)
    for (const f of CORE)
      expect(readFileSync(join(root, DEST, `${f}.ts`), 'utf8')).toBe(`// ${f}\n`)
    expect(readFileSync(join(root, DEST, 'engine.ts'), 'utf8')).toContain("'../engine/index.js'")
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
})
