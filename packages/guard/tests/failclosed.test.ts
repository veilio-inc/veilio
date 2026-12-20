import { describe, expect, it } from 'vitest'
import {
  DEADLINE_MS,
  FAILED,
  failClosed,
  type Answer,
  type Moment,
} from '../src/hook/failclosed.ts'

// Spec 069 R5: Copilot and Codex let a result through when a hook throws or
// runs out of time, so the guard's own wrapper must answer first, and answer
// "no": refuse before a tool, withhold after it, block a prompt. The answer
// never carries the error's text, which can quote the raw input.
const KEY = 'AKIAIOSFODNN7EXAMPLE'
const SAFE: Record<Moment, Answer['kind']> = {
  // Nothing reaches the model at a session start.
  'session-start': 'allow',
  'before-tool': 'refuse',
  'after-tool': 'withhold',
  prompt: 'block-prompt',
  'turn-end': 'allow',
  'tool-failed': 'allow',
}

describe('failClosed', () => {
  it('passes the work’s own answer through when it finishes in time', async () => {
    const a = await failClosed('after-tool', 1000, async () => ({
      kind: 'replace-result',
      text: 'x',
    }))
    expect(a).toEqual({ kind: 'replace-result', text: 'x' })
  })

  it.each(Object.entries(SAFE))('a throw at %s answers %s', async (moment, kind) => {
    const a = await failClosed(moment as Moment, 1000, async () => {
      throw new Error(`could not mask ${KEY}`)
    })
    expect(a.kind).toBe(kind)
    expect(JSON.stringify(a)).not.toContain(KEY)
    // A session start's answer is allow: nothing passes through it to explain.
    if (SAFE[moment as Moment] !== 'allow') expect(JSON.stringify(a)).toContain(FAILED)
  })

  it.each(Object.entries(SAFE))(
    'a deadline passed at %s answers %s, without waiting for the work',
    async (moment, kind) => {
      const started = Date.now()
      const a = await failClosed(moment as Moment, 50, () => new Promise<Answer>(() => {}))
      expect(a.kind).toBe(kind)
      expect(Date.now() - started).toBeLessThan(1000)
    }
  )

  it('a synchronous throw before the first await is caught too', async () => {
    const a = await failClosed('after-tool', 1000, (() => {
      throw new Error(KEY)
    }) as () => Promise<Answer>)
    expect(a.kind).toBe('withhold')
  })

  it('a work that resolves to nothing, or to an unknown kind, is a failure', async () => {
    expect(
      (await failClosed('after-tool', 1000, async () => undefined as unknown as Answer)).kind
    ).toBe('withhold')
    expect(
      (await failClosed('before-tool', 1000, async () => ({ kind: 'maybe' }) as unknown as Answer))
        .kind
    ).toBe('refuse')
  })

  it('an answer that cannot leave the moment it was asked at is a failure', async () => {
    // replace-result before the tool has run, or allow-with-args after it, is a bug in the caller.
    expect(
      (await failClosed('before-tool', 1000, async () => ({ kind: 'replace-result', text: 'x' })))
        .kind
    ).toBe('refuse')
    expect(
      (await failClosed('after-tool', 1000, async () => ({ kind: 'allow-with-args', args: {} })))
        .kind
    ).toBe('withhold')
    expect(
      (await failClosed('prompt', 1000, async () => ({ kind: 'withhold', reason: 'r' }))).kind
    ).toBe('block-prompt')
  })

  it.each([
    ['replace-result without its text', 'after-tool', { kind: 'replace-result' }],
    [
      'replace-result with a non-string text',
      'after-tool',
      { kind: 'replace-result', text: { raw: 1 } },
    ],
    [
      'restore-on-disk with a non-string path',
      'after-tool',
      { kind: 'restore-on-disk', text: 'x', paths: [1] },
    ],
    ['restore-on-disk without paths', 'after-tool', { kind: 'restore-on-disk', text: 'x' }],
    ['allow-with-args without args', 'before-tool', { kind: 'allow-with-args' }],
    ['a refusal with an empty reason', 'before-tool', { kind: 'refuse', reason: '' }],
    ['a prompt that is not text', 'prompt', { kind: 'prompt', text: 42 }],
  ])('%s is a failure', async (_, moment, answer) => {
    const a = await failClosed(moment as Moment, 1000, async () => answer as unknown as Answer)
    expect(a.kind).toBe(SAFE[moment as Moment])
  })

  it('the per-agent deadlines sit inside each agent’s own hook limit', () => {
    expect(DEADLINE_MS).toEqual({ copilot: 5_000, codex: 25_000, antigravity: 20_000 })
  })
})
