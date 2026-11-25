import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// Spec 069 T022y1: the built `veilio-guard` program itself, started as an
// agent starts it, with the payload on a pipe and the answer read from one.
// runHook's own tests (hook-main.test.ts) never reach the lines that read
// stdin, write the answer and exit. Needs `npm run build` in packages/guard.
const PROGRAM = resolve(import.meta.dirname, '..', 'dist', 'hook', 'main.js')
const FIXTURES = join(import.meta.dirname, 'fixtures', 'copilot', '1.0.105')
const CANARY = 'ZorblaxQuintLedger'

let root: string
let home: string

beforeEach(() => {
  expect(existsSync(PROGRAM), 'packages/guard is built').toBe(true)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-program-project-')))
  // Never the real ~/.veilio.
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-program-home-')))
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'ledger.ts'), `export class ${CANARY} {}\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

function recorded(name: string): Record<string, unknown> {
  const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8').replaceAll('<project>', root)
  return { ...(JSON.parse(text) as Record<string, unknown>), sessionId: 's1' }
}

function program(args: string[], stdin: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, fail) => {
    const child = spawn(process.execPath, [PROGRAM, ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: home },
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', fail)
    child.on('close', (code) =>
      done({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    )
    child.stdin.end(stdin)
  })
}

describe('the veilio-guard program', () => {
  it('an answer larger than a pipe holds is written whole before the exit', async () => {
    expect((await program(['copilot'], JSON.stringify(recorded('sessionStart')))).code).toBe(0)
    const payload = recorded('postToolUse-bash')
    const lines = Array.from(
      { length: 10_000 },
      (_, i) => `${i}: const total = ${CANARY}.settle(${i})`
    )
    ;(payload.toolResult as Record<string, unknown>).textResultForLlm = lines.join('\n')

    const r = await program(['copilot'], JSON.stringify(payload))
    expect(r.code).toBe(0)
    // The masked result itself, not a short refusal: over one pipe buffer.
    expect(Buffer.byteLength(r.stdout)).toBeGreaterThan(65_536)
    const text = JSON.parse(r.stdout).modifiedResult.textResultForLlm as string
    expect(text.split('\n')).toHaveLength(10_000)
    expect(text).toContain('settle(9999)')
    expect(r.stdout).not.toContain(CANARY)
  }, 30_000)

  it('input that is not JSON: exit 2 and no answer, said on stderr', async () => {
    const r = await program(['copilot'], 'not json')
    expect(r.code).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('not an event')
  })

  it('an agent it does not know: exit 2, no answer', async () => {
    const r = await program(['nobody'], '{}')
    expect(r.code).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('unknown agent')
  })
})
