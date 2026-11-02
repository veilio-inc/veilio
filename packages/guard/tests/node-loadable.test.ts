import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

// The hook program for the other agents runs the guard under plain Node, whose
// type stripping refuses TypeScript that emits code (parameter properties,
// enums, namespaces). Claude Code's runtime accepts them, so only this catches
// one (found measuring T014: guard.ts and index.ts would not load).
const SRC = resolve(import.meta.dirname, '../src')
const files = [
  ...readdirSync(SRC).filter((f) => f.endsWith('.ts')),
  ...readdirSync(join(SRC, 'hook'))
    .filter((f) => f.endsWith('.ts') && f !== 'worker.ts')
    .map((f) => `hook/${f}`),
]

it.each(files)('%s loads under plain Node', (file) => {
  const url = pathToFileURL(join(SRC, file)).href
  expect(() =>
    execFileSync('node', ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`], {
      stdio: 'pipe',
    })
  ).not.toThrow()
})
