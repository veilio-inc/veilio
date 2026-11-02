import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

// The Claude Code plugin runs plugins/veilio-guard/vendor/guard, a copy of
// this package's core. scripts/sync-guard-core.mjs owns what the copy must be;
// this runs its check with the package's own tests.
it('the vendored guard core matches packages/guard/src', () => {
  const root = resolve(import.meta.dirname, '../../..')
  expect(() =>
    execFileSync('node', ['scripts/sync-guard-core.mjs', '--check'], { cwd: root, stdio: 'pipe' })
  ).not.toThrow()
})
