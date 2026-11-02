import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The Claude Code plugin runs plugins/veilio-guard/vendor/guard, a copy of
// this package's core (scripts/sync-guard-core.mjs). A plugin running a guard
// nobody tested is the failure this catches.
const ROOT = resolve(import.meta.dirname, '../../..')
const VENDOR = join(ROOT, 'plugins/veilio-guard/vendor/guard')
const SRC = join(ROOT, 'packages/guard/src')

describe('the vendored guard core', () => {
  it('matches packages/guard/src (sync-guard-core --check)', () => {
    expect(() =>
      execFileSync('node', ['scripts/sync-guard-core.mjs', '--check'], { cwd: ROOT, stdio: 'pipe' })
    ).not.toThrow()
  })

  it('differs from its twin only in engine.ts, which points at the vendored engine', () => {
    for (const name of readdirSync(VENDOR)) {
      const copy = readFileSync(join(VENDOR, name), 'utf8')
      if (name === 'engine.ts') {
        expect(copy).toContain("from '../engine/index.js'")
        expect(readFileSync(join(SRC, name), 'utf8')).toContain("from '@veilio-inc/engine'")
      } else expect(copy).toBe(readFileSync(join(SRC, name), 'utf8'))
    }
  })
})
