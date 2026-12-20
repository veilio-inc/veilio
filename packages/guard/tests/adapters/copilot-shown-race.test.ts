import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Adapter } from '../../src/hook/adapter.ts'
import { writeRecordedMap } from '../fixtures/recorded-map.ts'
import { useHome } from '../fixtures/temp-home.ts'

// Security review of the T022u `shown` fix: two events of one session run in
// parallel. Event B quarantines a name and writes that to the session file
// after event A has loaded it; A, which never saw B's quarantine, then merges
// the name into `shown` and would put it back into the project's file as
// written. The race is made here by letting "B" write right after A loads the
// session's removed values.

const hooks = vi.hoisted(() => ({ afterLoad: null as null | (() => void) }))
vi.mock('../../src/session-state.ts', async (original) => {
  const real = await original<typeof import('../../src/session-state.ts')>()
  return {
    ...real,
    loadRemoved: (...args: Parameters<typeof real.loadRemoved>) => {
      const out = real.loadRemoved(...args)
      const then = hooks.afterLoad
      hooks.afterLoad = null
      then?.()
      return out
    },
  }
})

const CANARY = 'ZorblaxQuintLedger'
const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'copilot', '1.0.105')

let root: string
let home: string
let restoreHome: () => void
let copilot: Adapter

const recorded = (name: string, over: Record<string, unknown> = {}) => ({
  ...(JSON.parse(
    readFileSync(join(FIXTURES, `${name}.json`), 'utf8').replaceAll('<project>', root)
  ) as Record<string, unknown>),
  sessionId: 's1',
  ...over,
})
const file = () => join(root, 'src', 'ledger.ts')

beforeEach(async () => {
  // Not a git checkout, so what is shown is recorded (spec 078 R7).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-shown-race-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-shown-race-home-')))
  restoreHome = useHome(home)
  mkdirSync(join(root, '.veilio'))
  writeFileSync(join(root, '.veilio', '.gitignore'), '*\n')
  writeRecordedMap(root, home, { __CLS__1: CANARY })
  mkdirSync(join(root, 'src'))
  writeFileSync(file(), `export class ${CANARY} {}\n`)
  copilot = (await import('../../src/adapters/copilot.ts')) as Adapter
  await copilot.run(recorded('sessionStart'))
})
afterEach(() => {
  hooks.afterLoad = null
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

it("a name another event quarantined while this one ran is not written to the project's session file", async () => {
  const { removedFileFor } = await import('../../src/adapters/copilot.ts')
  const { updateSession } = await import('../../src/session-state.ts')
  hooks.afterLoad = () => {
    const b = updateSession(
      root,
      'copilot',
      's1',
      (_, __, quarantine) => quarantine(CANARY, '__QUARANTINED__1'),
      Date.now(),
      removedFileFor(root, 's1')
    )
    expect(b.ok).toBe(true)
  }
  const a = await copilot.run(
    recorded('postToolUse-view', {
      toolName: 'view',
      toolArgs: { path: file() },
      toolResult: { resultType: 'success', textResultForLlm: `1. export class ${CANARY} {}` },
    })
  )
  expect(hooks.afterLoad).toBeNull()
  // Event A showed it under its saved placeholder: it did not know.
  expect(JSON.stringify(a)).toContain('__CLS__1')
  const inProject = readFileSync(join(root, '.veilio', 'sessions', 'copilot-s1.json'), 'utf8')
  expect(inProject).not.toContain(CANARY)
})
