import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FAILED } from '../src/hook/failclosed.ts'
import { runHook } from '../src/hook/main.ts'

// T013: the `veilio-guard <agent>` hook program. Whatever happens inside, it
// prints one answer in the agent's format and exits 0, within its deadline:
// the guard runs in a worker the main thread can terminate, because masking
// is synchronous and an in-thread timer cannot preempt it.
const adapter = (name: string) =>
  pathToFileURL(resolve(import.meta.dirname, `adapters-for-tests/${name}.ts`)).href
const hook = (name: string, payload: unknown, deadlineMs = 2_000) =>
  runHook({ adapterUrl: adapter(name), stdin: JSON.stringify(payload), deadlineMs })

describe('runHook', () => {
  it('prints the adapter’s answer, in the adapter’s format, and exits 0', async () => {
    const r = await hook('ok', { moment: 'after-tool', n: 3 })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ answer: { kind: 'replace-result', text: 'masked:3' } })
  })

  it.each([
    ['after-tool', 'withhold'],
    ['before-tool', 'refuse'],
    ['prompt', 'block-prompt'],
  ])(
    'synchronous work past the deadline at %s: answers %s in time and stops the worker',
    async (moment, kind) => {
      const started = Date.now()
      const r = await hook('spins', { moment }, 300)
      expect(Date.now() - started).toBeLessThan(2_000)
      expect(r.code).toBe(0)
      expect(JSON.parse(r.stdout).answer).toEqual({ kind, reason: FAILED })
    }
  )

  it('a throw answers safely, without the error’s text', async () => {
    const r = await hook('throws', { moment: 'after-tool' })
    expect(JSON.parse(r.stdout).answer.kind).toBe('withhold')
    expect(r.stdout).not.toContain('AKIA')
  })

  it('a worker that dies answers safely', async () => {
    const r = await hook('crashes', { moment: 'before-tool' })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).answer.kind).toBe('refuse')
  })

  it('an adapter that cannot be loaded answers nothing and exits 2, saying why on stderr', async () => {
    const r = await runHook({ adapterUrl: adapter('missing'), stdin: '{}', deadlineMs: 1_000 })
    expect(r.code).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/adapter/)
  })

  it('input that is not JSON exits 2: no moment is known to answer for', async () => {
    const r = await runHook({ adapterUrl: adapter('ok'), stdin: 'not json', deadlineMs: 1_000 })
    expect(r.code).toBe(2)
    expect(r.stdout).toBe('')
  })
})
