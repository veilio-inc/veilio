import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

// T022o: the bench reads the hook's time per event from the file
// VEILIO_GUARD_TIMING names, in the lines the Claude Code plugin writes
// (`after\t<ms>`), so one reader serves both agents.
describe('runHook with VEILIO_GUARD_TIMING', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veilio-hook-timing-'))
  const file = join(dir, 'timing')
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(file, { force: true })
  })

  it('writes one line per event: a fixed label and a time, nothing of the payload', async () => {
    vi.stubEnv('VEILIO_GUARD_TIMING', file)
    const marker = 'Payment' + 'Gateway' + 'Marker'
    await hook('ok', { moment: 'before-tool', n: 1, toolArgs: { path: `src/${marker}.ts` } })
    await hook('ok', { moment: 'after-tool', n: 2, result: marker })
    await hook('ok', { moment: 'prompt', n: 3, prompt: marker })
    await hook('throws', { moment: 'after-tool', result: marker })
    const text = readFileSync(file, 'utf8')
    // The whole file is labels and digits: no room for a path, a name or an error.
    expect(text).toMatch(/^((start|before|after|prompt|end)\t\d+\n){4}$/)
    expect(text.split('\n').map((l) => l.split('\t')[0])).toEqual([
      'before',
      'after',
      'prompt',
      'after',
      '',
    ])
    expect(text).not.toContain(marker)
    expect(text).not.toContain('AKIA')
  })

  it('an answer the deadline gave is one line, marked late', async () => {
    vi.stubEnv('VEILIO_GUARD_TIMING', file)
    const r = await hook('spins', { moment: 'after-tool' }, 300)
    expect(JSON.parse(r.stdout).answer.kind).toBe('withhold')
    const text = readFileSync(file, 'utf8')
    expect(text).toMatch(/^after\t\d+\tlate\n$/)
    expect(Number(text.split('\t')[1])).toBeGreaterThanOrEqual(300)
  })

  it('work that waits past the worker’s share of the deadline is marked late too', async () => {
    vi.stubEnv('VEILIO_GUARD_TIMING', file)
    const r = await hook('waits', { moment: 'after-tool' }, 1_500)
    expect(JSON.parse(r.stdout).answer).toEqual({ kind: 'withhold', reason: FAILED })
    expect(readFileSync(file, 'utf8')).toMatch(/^after\t\d+\tlate\n$/)
  })

  it('a failure that is not about time is not marked late', async () => {
    vi.stubEnv('VEILIO_GUARD_TIMING', file)
    await hook('throws', { moment: 'after-tool' })
    expect(readFileSync(file, 'utf8')).toMatch(/^after\t\d+\n$/)
  })

  it('a timing file that cannot be written changes nothing of the answer', async () => {
    vi.stubEnv('VEILIO_GUARD_TIMING', dir) // a directory
    const r = await hook('ok', { moment: 'after-tool', n: 3 })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ answer: { kind: 'replace-result', text: 'masked:3' } })
  })
})
