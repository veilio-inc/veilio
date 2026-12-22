import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { READERS } from '../../packages/guard/src/shell.ts'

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

  it('every claim cites a test, or says it is a gap or still to be checked live', () => {
    const bullets = coverage.split('\n').filter((l) => l.startsWith('- '))
    expect(bullets.length).toBeGreaterThan(15)
    for (const b of bullets)
      expect(
        b.includes(' › ') ||
          /^- \*\*(Not covered( yet)?|Not used|Not offered|Out of scope|Live check pending):\*\*/.test(
            b
          ),
        b
      ).toBe(true)
  })

  it('states what the guard does not cover', () => {
    expect(coverage).toMatch(/lets the raw result through/)
    expect(coverage).toMatch(/hold placeholders on disk/)
    expect(coverage).toMatch(/postToolUseFailure/)
    expect(coverage).toMatch(/until the turn ends/)
    expect(coverage).toMatch(/a payload of another shape is refused or withheld/)
    expect(coverage).not.toMatch(/an event the guard cannot read/)
    expect(coverage).not.toMatch(/Live check pending\*\* with Copilot's own tools/)
  })
  it('the shell line names exactly the readers the code lets a placeholder through (T022r)', () => {
    const line = coverage
      .split('\n')
      .find((l) =>
        l.startsWith('- A shell command may name a file by its placeholder only to read or test it')
      )
    expect(line).toBeDefined()
    const listed = line!.slice(0, line!.indexOf(' at the start'))
    const named = [...listed.matchAll(/`([a-z]+)`/g)].map((m) => m[1]!)
    expect(new Set(named)).toEqual(new Set(READERS))
    expect(listed).not.toMatch(/git/)
  })

  it('states that a quarantined name keeps its number and stays out of the project (T022u)', () => {
    const line = coverage
      .split('\n')
      .find((l) => l.startsWith('- A name that shares 12 characters with a removed credential'))
    expect(line).toBeDefined()
    expect(line).toMatch(/keeps that number in every later event of the session/)
    expect(line).toMatch(/the project's file holds a salted hash of it/)
    expect(coverage).toMatch(
      /the names quarantined for holding one, are kept in a file under `~\/\.veilio\/stash`/
    )
  })

  it("a cd or a runner's --root into the project is not claimed to be refused (T022R2)", () => {
    expect(coverage).not.toMatch(
      /a command that moves its own working folder \(`cd`, a test runner's `--root`\) is refused/
    )
  })
})
