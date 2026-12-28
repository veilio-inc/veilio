import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The plugin's own tests import `claude-code/testing`, which only exists inside
// `claude plugin test`. Collected by vitest they fail on that import, so the
// root run must leave plugins/ alone - and still run this directory.
describe('vitest scope for the Claude Code guard', () => {
  const config = readFileSync(join(__dirname, '../../vite.config.ts'), 'utf8')

  it('excludes the plugin directory, whose tests run under claude plugin test', () => {
    expect(config).toMatch(/'plugins\/\*\*'/)
  })

  it('does not exclude tests/guard', () => {
    const excluded = /const EXCLUDE = \[([\s\S]*?)\n\]/.exec(config)![1]
    expect(excluded).not.toMatch(/'tests\/\*\*'|'tests\/guard/)
  })

  it('runs every file it holds back from the main group in the timed one', () => {
    expect(config).toContain('exclude: [...EXCLUDE, ...TIMED]')
    expect(config).toContain('include: TIMED')
    const timed = /const TIMED = \[([\s\S]*?)\n\]/.exec(config)![1].match(/[\w/.-]+\.test\.ts/g)!
    expect(timed.length).toBeGreaterThan(0)
    for (const file of timed) expect(existsSync(join(__dirname, '../..', file)), file).toBe(true)
  })
})
