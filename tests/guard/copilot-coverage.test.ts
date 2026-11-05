import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Spec 069 FR-015: the Copilot coverage statement has a test behind each claim.
// Every test it names must exist, under the name it gives, so renaming or
// deleting a test that backs a claim fails here.
const ROOT = join(__dirname, '../..')
const coverage = readFileSync(join(ROOT, 'docs/guard/copilot/COVERAGE.md'), 'utf8')

const refs = [...coverage.matchAll(/`([^`]+\.test\.ts)` › ([^;\n]+)/g)].map((m) => ({
  file: m[1]!,
  name: m[2]!.trim(),
}))

describe('docs/guard/copilot/COVERAGE.md', () => {
  it('names tests', () => {
    expect(refs.length).toBeGreaterThan(15)
  })

  it.each(refs.map((r) => [`${r.file} › ${r.name}`, r] as const))('%s exists', (_, ref) => {
    const path = join(ROOT, ref.file)
    expect(existsSync(path)).toBe(true)
    const source = readFileSync(path, 'utf8')
    expect(
      [`'${ref.name}'`, `"${ref.name}"`, `\`${ref.name}\``].some((q) => source.includes(q))
    ).toBe(true)
  })

  it('has one section per row of the 2026-11-01 table', () => {
    const rows = [
      'Refuse a tool call',
      "Change a tool's arguments",
      'Replace what the model reads',
      'Mask the typed prompt',
      'A hook that crashes',
      'A hook that times out',
      'Admin-enforced hooks',
      'Tools that skip hooks',
    ]
    expect([...coverage.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(rows)
  })

  it('states what the guard does not cover', () => {
    expect(coverage).toMatch(/lets the raw result through/)
    expect(coverage).toMatch(/hold placeholders on disk/)
    expect(coverage).toMatch(/postToolUseFailure/)
  })
})
