import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Adapter } from '../../src/hook/adapter.ts'
import { writeRecordedMap } from '../fixtures/recorded-map.ts'
import { useHome } from '../fixtures/temp-home.ts'

// Spec 069 T022d (code review of the CE main merge): outside git, spec 085
// restores only placeholders the session has shown. Copilot runs each hook
// event in a process of its own, so what one event showed must reach the next
// through the session's state - with the name it stood for, so a placeholder
// whose name changed in between is not trusted.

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
const view = () =>
  copilot.run(
    recorded('postToolUse-view', {
      toolName: 'view',
      toolArgs: { path: file() },
      toolResult: { resultType: 'success', textResultForLlm: `1. export class ${CANARY} {}` },
    })
  )
const edit = () =>
  copilot.run(
    recorded('preToolUse-apply_patch', {
      toolName: 'edit',
      toolArgs: {
        path: file(),
        old_str: 'class __CLS__1 {',
        new_str: 'class __CLS__1 extends B {',
      },
    })
  )

beforeEach(async () => {
  // Not a git checkout: nobody can tell who wrote the map (spec 078 R7).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-shown-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-shown-home-')))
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
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe('Copilot: what the session showed outlives the event that showed it', () => {
  it('never shown: an edit naming the placeholder is refused', async () => {
    expect((await edit()).kind).toBe('refuse')
  })

  it('shown by one event: the next event, a process of its own, restores it', async () => {
    expect(JSON.stringify(await view())).toContain('__CLS__1')
    expect((await edit()).kind).toBe('allow')
  })

  // T022z1: a failed tool's file is restored as after a tool, here too.
  it('shown, then a tool that changed its file before failing: the real name comes back with the change', async () => {
    await view()
    const args = {
      path: file(),
      old_str: 'class __CLS__1 {',
      new_str: 'class __CLS__1 extends B {',
    }
    expect((await edit()).kind).toBe('allow')
    writeFileSync(file(), readFileSync(file(), 'utf8').replace(args.old_str, args.new_str))
    await copilot.run(
      recorded('postToolUseFailure-view', { toolName: 'edit', toolArgs: args, error: 'Failed' }),
      'postToolUseFailure'
    )
    expect(readFileSync(file(), 'utf8')).toBe(`export class ${CANARY} extends B {}\n`)
  })

  it('shown under another name: not trusted after the map changed', async () => {
    await view()
    writeRecordedMap(root, home, { __CLS__1: 'PlantedName' })
    expect((await edit()).kind).toBe('refuse')
  })

  // Code review of T022u: the session file merged what each event showed and
  // never let go of it, so a name shown in one event and quarantined in the
  // next stayed in the project's file as written.
  it("shown, then quarantined by a later event: the project's session file no longer holds it", async () => {
    const session = () => readFileSync(join(root, '.veilio', 'sessions', 'copilot-s1.json'), 'utf8')
    await view()
    expect(session()).toContain(CANARY)
    await copilot.run(
      recorded('postToolUse-bash', {
        toolResult: {
          resultType: 'success',
          textResultForLlm: 'password = "ZorblaxQuintQ7vX2kLp9"\n',
        },
      })
    )
    expect(session()).not.toContain(CANARY)
  })
})
