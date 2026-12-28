import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Adapter } from '../../src/hook/adapter.ts'
import { ALLOWED, safe, type Answer, type Moment } from '../../src/hook/failclosed.ts'

// Spec 069 T015 (contracts/adapters.md, data-model.md): every normalised
// answer goes through every adapter. An answer an agent cannot express is a
// design error, so it must make the adapter throw - never be written as
// something else - and the guard must never produce it there. Every moment an
// adapter handles must express that moment's fail-closed answer, or a failure
// there could only leak. Each output matches its row in the contract.

// The adapters still to be written, each by its own task (T018 Copilot, T024
// Codex, T032 Antigravity). An adapter task starts by taking its agent off this
// list, which turns the contract below red for it until it is implemented.
const NOT_YET = ['antigravity']

const SRC = join(import.meta.dirname, '..', '..', 'src', 'adapters')
const AGENTS = ['copilot', 'codex', 'antigravity']
const ADAPTERS: Record<string, Adapter> = {}
for (const agent of AGENTS.filter((a) => !NOT_YET.includes(a)))
  ADAPTERS[agent] = (await import(join(SRC, `${agent}.ts`))) as Adapter

it('every agent in the contract has its adapter, except the ones not written yet', () => {
  for (const agent of AGENTS)
    expect(existsSync(join(SRC, `${agent}.ts`)), agent).toBe(!NOT_YET.includes(agent))
})

// One answer of each kind, with values no payload contains.
const SAMPLE: Record<Answer['kind'], Answer> = {
  allow: { kind: 'allow' },
  'allow-with-args': { kind: 'allow-with-args', args: { path: 'src/restored.ts' } },
  refuse: { kind: 'refuse', reason: 'REFUSE-REASON' },
  'replace-result': { kind: 'replace-result', text: 'MASKED-TEXT' },
  'restore-on-disk': { kind: 'restore-on-disk', paths: ['src/a.ts'], text: 'MASKED-TEXT' },
  withhold: { kind: 'withhold', reason: 'WITHHOLD-REASON' },
  prompt: { kind: 'prompt', text: 'MASKED-PROMPT' },
  'block-prompt': { kind: 'block-prompt', reason: 'BLOCK-REASON' },
}

type Row = Partial<Record<Answer['kind'], unknown | 'cannot'>>
type Check = (out: unknown) => void

// The contract's table, per agent and moment. A function checks an output
// whose exact text is the adapter's own (Codex's masked-result notice).
const CONTRACT: Record<string, Partial<Record<Moment, Row>>> = {
  copilot: {
    'session-start': { allow: {} },
    'turn-end': { allow: {} },
    // A failed tool's error cannot be replaced (live/copilot.md row 8): the
    // answer is empty, and the event is there to put the call's files back.
    'tool-failed': { allow: {} },
    'before-tool': {
      allow: {},
      // modifiedArgs is written back into the history (live/copilot.md row 6, R11).
      'allow-with-args': 'cannot',
      refuse: { permissionDecision: 'deny', permissionDecisionReason: 'REFUSE-REASON' },
    },
    'after-tool': {
      allow: {},
      // An object, as the live test printed it (2026-11-02, live row 5); a
      // bare string is ignored and the raw result goes on (T021, 2026-11-05).
      'replace-result': {
        modifiedResult: { resultType: 'success', textResultForLlm: 'MASKED-TEXT' },
      },
      // The guard writes the files itself, then replaces the result (R11).
      'restore-on-disk': {
        modifiedResult: { resultType: 'success', textResultForLlm: 'MASKED-TEXT' },
      },
      withhold: {
        modifiedResult: { resultType: 'success', textResultForLlm: 'WITHHOLD-REASON' },
      },
    },
    prompt: {
      allow: {},
      prompt: { modifiedTransformedPrompt: 'MASKED-PROMPT' },
      // No block field was confirmed live; the prompt is replaced by the
      // reason, so the raw prompt never reaches the model.
      'block-prompt': { modifiedTransformedPrompt: 'BLOCK-REASON' },
    },
  },
  codex: {
    'session-start': { allow: {} },
    'before-tool': {
      allow: {},
      // updatedInput stays out of the history (live/codex.md row 3).
      // The shapes the live tests printed (rows 12-20).
      'allow-with-args': {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { path: 'src/restored.ts' },
        },
      },
      refuse: {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'REFUSE-REASON',
        },
      },
    },
    'after-tool': {
      allow: {},
      // The model sees it as "Script failed", so the reason opens with a line
      // saying the output is masked, not failed (live/codex.md row 4).
      'replace-result': ((out: unknown) => {
        const o = out as { decision: string; reason: string }
        expect(o.decision).toBe('block')
        expect(o.reason.split('\n')[0]).toMatch(/masked/i)
        expect(o.reason.endsWith('MASKED-TEXT')).toBe(true)
      }) satisfies Check,
      'restore-on-disk': 'cannot',
      withhold: { decision: 'block', reason: 'WITHHOLD-REASON' },
    },
    prompt: {
      allow: {},
      prompt: 'cannot',
      'block-prompt': { decision: 'block', reason: 'BLOCK-REASON' },
    },
  },
  antigravity: {
    // After a tool, Antigravity shows the hook no output and takes no change
    // (live/antigravity.md row 2): it is guarded before the tool only - reads
    // refused and routed, arguments restored with `overwrite`.
    'before-tool': {
      allow: {},
      'allow-with-args': { overwrite: { path: 'src/restored.ts' } },
      refuse: { decision: 'deny', reason: 'REFUSE-REASON' },
    },
  },
}

// The recorded payloads (T002), and the moment each one is.
const FIXTURES = join(import.meta.dirname, '..', 'fixtures')
/** Codex 0.164's payloads are kept as the record of the first live test. */
const CHOSEN: Record<string, string> = { codex: '0.180.0' }
const MOMENTS: Record<string, Array<[RegExp, Moment | 'none']>> = {
  copilot: [
    [/^sessionStart/, 'session-start'],
    [/^preToolUse-/, 'before-tool'],
    [/^postToolUse-/, 'after-tool'],
    [/^userPromptTransformed/, 'prompt'],
    [/^(agentStop|sessionEnd)/, 'turn-end'],
    [/^postToolUseFailure-/, 'tool-failed'],
  ],
  codex: [
    [/^SessionStart/, 'session-start'],
    [/^PreToolUse-/, 'before-tool'],
    [/^PostToolUse-/, 'after-tool'],
    [/^UserPromptSubmit/, 'prompt'],
  ],
  antigravity: [
    [/^PreToolUse-/, 'before-tool'],
    [/^PostToolUse/, 'none'],
  ],
}
function fixtures(
  agent: string
): Array<{ name: string; payload: unknown; moment: Moment | 'none' }> {
  // One recorded version per agent: a second one must be chosen on purpose.
  const versions = readdirSync(join(FIXTURES, agent)).filter((v) => v === (CHOSEN[agent] ?? v))
  expect(versions, `${agent}: one fixture version`).toHaveLength(1)
  const dir = join(FIXTURES, agent, versions[0]!)
  // An event no rule names (session start, a permission request, the
  // untransformed prompt) is one the adapter must refuse, not one to skip.
  return readdirSync(dir).map((file) => ({
    name: file,
    payload: JSON.parse(readFileSync(join(dir, file), 'utf8')),
    moment: MOMENTS[agent]!.find(([re]) => re.test(file))?.[1] ?? 'none',
  }))
}
/** The event a fixture records, as the installed hook names it (T022z2). */
const eventOf = (file: string) => file.split(/[-.]/)[0]!
const payloadsFor = (agent: string, moment: Moment) =>
  fixtures(agent).filter((f) => f.moment === moment)

describe.each(AGENTS.filter((a) => !NOT_YET.includes(a)))('the %s adapter', (agent) => {
  const adapter = ADAPTERS[agent]!

  it('declares only answers its moments allow, and always the fail-closed one', () => {
    for (const [moment, kinds] of Object.entries(adapter.expresses) as [
      Moment,
      Answer['kind'][],
    ][]) {
      for (const kind of kinds) expect(ALLOWED[moment].has(kind), `${moment}: ${kind}`).toBe(true)
      expect(kinds, `${moment} must express its fail-closed answer`).toContain(safe(moment).kind)
    }
    expect(Object.keys(adapter.expresses).sort()).toEqual(Object.keys(CONTRACT[agent]!).sort())
  })

  it('reads the moment of every recorded payload, and refuses one it does not handle', () => {
    const recorded = fixtures(agent)
    expect(recorded.length).toBeGreaterThan(0)
    for (const { name, payload, moment } of recorded) {
      if (moment === 'none') {
        expect(() => adapter.moment(payload), name).toThrow()
        expect(() => adapter.moment(payload, eventOf(name)), name).toThrow()
      } else expect(adapter.moment(payload, eventOf(name)), name).toBe(moment)
    }
  })

  for (const [moment, row] of Object.entries(CONTRACT[agent]!) as [Moment, Row][]) {
    describe(`${moment}`, () => {
      it('runs every answer the moment allows: written as its contract row, or refused', () => {
        const { name, payload } = payloadsFor(agent, moment)[0]!
        const event = eventOf(name)
        for (const kind of ALLOWED[moment]) {
          const expected = row[kind]
          expect(expected, `the contract has no ${kind} row for ${moment}`).not.toBeUndefined()
          const answer = SAMPLE[kind]
          if (expected === 'cannot') {
            expect(adapter.expresses[moment], kind).not.toContain(kind)
            expect(() => adapter.format(answer, payload, event), kind).toThrow()
            continue
          }
          expect(adapter.expresses[moment], kind).toContain(kind)
          const out = adapter.format(answer, payload, event)
          if (typeof expected === 'function') (expected as Check)(out)
          else expect(out, kind).toEqual(expected)
        }
      })

      it('never repeats anything of any recorded payload', () => {
        const recorded = payloadsFor(agent, moment)
        // At least one of them carries the canary, or this proves nothing -
        // unless the moment only allows, whose answer carries nothing at all.
        const onlyAllow = (adapter.expresses[moment] ?? []).every((k) => k === 'allow')
        // Codex's calls were recorded with the names already masked: the model
        // writes placeholders, so none of them can carry the canary.
        const placeholders = agent === 'codex' && moment === 'before-tool'
        if (!onlyAllow && !placeholders)
          expect(
            recorded.some(({ payload }) =>
              /Zorblax|AKIAIOSFODNN7EXAMPLE/.test(JSON.stringify(payload))
            )
          ).toBe(true)
        for (const { name, payload } of recorded)
          for (const kind of adapter.expresses[moment] ?? []) {
            const out = JSON.stringify(adapter.format(SAMPLE[kind], payload, eventOf(name)))
            expect(out, `${name}: ${kind}`).not.toContain('Zorblax')
            expect(out, `${name}: ${kind}`).not.toContain('AKIAIOSFODNN7EXAMPLE')
          }
      })
    })
  }
})

// Spec 069 T022m: a payload whose moment cannot be read ends the hook program
// with exit 2 and no answer, and Copilot then passes the raw result on. So a
// payload that carries a tool's result is an after-tool moment whatever else
// it lacks: the adapter withholds it, where an exit could only leak.
describe('the copilot adapter: a tool result is always placed', () => {
  it.each(payloadsFor('copilot', 'after-tool').map((f) => [f.name, f.payload] as const))(
    '%s without toolArgs is still an after-tool moment',
    (_, payload) => {
      const rest = { ...(payload as Record<string, unknown>) }
      delete rest.toolArgs
      expect(ADAPTERS.copilot!.moment(rest)).toBe('after-tool')
    }
  )

  it('a result in a payload that also carries a field of an event not handled', () => {
    const { payload } = payloadsFor('copilot', 'after-tool')[0]!
    for (const field of ['hookName', 'toolInput'])
      expect(
        ADAPTERS.copilot!.moment({ ...(payload as Record<string, unknown>), [field]: 'x' }),
        field
      ).toBe('after-tool')
  })
})
