import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Spec 069 FR-015, T027: as copilot-coverage.test.ts, for Codex.
const ROOT = join(__dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const coverage = read('docs/guard/codex/COVERAGE.md')
const headings = (text: string) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1])

const refs = [...coverage.matchAll(/`([^`]+\.test\.ts)` › ([^;\n]+)/g)].map((m) => ({
  file: m[1]!,
  name: m[2]!.trim(),
}))

describe('docs/guard/codex/COVERAGE.md', () => {
  it('names tests', () => {
    expect(refs.length).toBeGreaterThan(15)
  })

  it.each(refs.map((r) => [`${r.file} › ${r.name}`, r] as const))('%s exists', (_, ref) => {
    expect(existsSync(join(ROOT, ref.file))).toBe(true)
    const source = read(ref.file)
    expect(
      [`'${ref.name}'`, `"${ref.name}"`, `\`${ref.name}\``].some((q) => source.includes(q))
    ).toBe(true)
  })

  it('has the sections the Copilot statement has', () => {
    expect(headings(coverage)).toEqual(headings(read('docs/guard/copilot/COVERAGE.md')))
  })

  it('every claim cites a test or a live run, or says it is a gap', () => {
    const bullets = coverage.split('\n').filter((l) => l.startsWith('- '))
    expect(bullets.length).toBeGreaterThan(20)
    for (const b of bullets)
      expect(
        b.includes(' › ') ||
          b.includes('live run of ') ||
          /^- \*\*(Not covered|Not offered|Out of scope):\*\*/.test(b),
        b
      ).toBe(true)
  })
})
