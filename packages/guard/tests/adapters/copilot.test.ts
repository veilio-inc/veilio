import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Adapter } from '../../src/hook/adapter.ts'
import { FAILED, type Answer } from '../../src/hook/failclosed.ts'
import { runHook } from '../../src/hook/main.ts'
import { removedFileFor } from '../../src/adapters/copilot.ts'
import { Guard, MCP_IGNORED } from '../../src/guard.ts'
import { DEADLINE_MS } from '../../src/hook/failclosed.ts'
import { nodeIO } from '../../src/hook/node-io.ts'
import { STAMP, hash } from '../../src/hook/stamp.ts'
import { loadSession, sessionPath, updateSession } from '../../src/session-state.ts'
import { useHome } from '../fixtures/temp-home.ts'
import { useCopilot } from '../fixtures/fake-copilot.ts'
import { VERIFIED } from '../../src/package.ts'

// Spec 069 T016: the Copilot CLI adapter, from the payloads recorded live
// (T002, Copilot 1.0.105). Each test runs a recorded payload through the
// adapter against a real throwaway project, as one hook event would, and
// checks what Copilot would be told. The canary class and the key must never
// come back; the arguments are never rewritten (R11: Copilot writes them back
// into the history).

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'copilot', '1.0.105')
const CANARY = 'ZorblaxQuintLedger'
const KEY = 'AKIAIOSFODNN7EXAMPLE'

let root: string
let home: string
let restoreHome: () => void
let copilot: Adapter

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-copilot-project-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-copilot-home-')))
  // Never the real ~/.veilio.
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, 'src'))
  writeFileSync(
    join(root, 'src', 'ledger.ts'),
    `export class ${CANARY} {\n  settle() { return "ok" }\n}\n`
  )
  writeFileSync(join(root, '.env'), `AWS_ACCESS_KEY_ID=${KEY}\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
  copilot = (await import('../../src/adapters/copilot.ts')) as Adapter
  await copilot.run(recorded('sessionStart'))
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

/** A recorded payload, with its `<project>` placeholder pointing at this project. */
function recorded(name: string, change: (p: Record<string, unknown>) => void = () => {}) {
  const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8').replaceAll('<project>', root)
  const payload = JSON.parse(text) as Record<string, unknown>
  // One session for the whole test, started as Copilot starts it.
  payload.sessionId = 's1'
  // A note on a rebuilt fixture, not a field Copilot sent.
  delete payload._rebuilt
  change(payload)
  return payload
}

async function answer(payload: unknown): Promise<{ answer: Answer; out: string }> {
  const a = await copilot.run(payload)
  return { answer: a, out: JSON.stringify(copilot.format(a, payload)) }
}

describe('Copilot: the prompt', () => {
  it('userPromptTransformed: the transformed prompt comes back masked', async () => {
    const payload = recorded('userPromptTransformed')
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('prompt')
    expect(out).toContain('modifiedTransformedPrompt')
    expect(out).not.toContain(CANARY)
    // The rest of what Copilot sends is kept.
    expect(out).toContain('current_datetime')
  })
})

describe('Copilot: a source file printed in the shell', () => {
  // Security review of 61faf28d: reading a source file's keys with the code
  // grammar alone let a `KEY=value` line in a comment or a string through.
  // The configuration grammars stay on, so a credential there still goes.
  // Pilot bench, 2026-11-30: they also read `key=lambda c: ...` as a
  // credential and the session gave up; code like it is kept as written.
  const PY = [
    'def plan(calls, slips):',
    '    ordered = sorted(calls, key=lambda c: (-c.priority, c.eta_min))',
    '    for slip in slips:',
    '        key = (slip.length_m, slip.slip_id)',
    '        if best is None or key < best[0]:',
    '            best = (key, slip)',
    '# DB_PASSWORD=hunter2wq9',
    // Security review of 89b42ed6: a value that opens with a symbol, or is
    // a keyword with nothing after it, is still a credential.
    '# SECRET=!bangpass771',
    'TOKEN = "/9j4AbCdEfGh12345"',
    '# PASSWORD=default',
    // Code review of 2d4fb4f6: a password shaped like a call is still one.
    '# DB_PASSWORD=Winter2024(prod)',
    'password = connect(hunter9zz)',
    'DOC = """',
    'API_TOKEN=s3cr3tvalue77',
    '"""',
    `api_key = "${KEY}"`,
    '',
  ].join('\n')
  it.each([
    'cat planner/plan.py',
    'cd planner && cat plan.py',
    'cat planner/plan.py planner/other.py',
  ])('%s: code is kept; a credential in code, a comment or a string goes', async (command) => {
    mkdirSync(join(root, 'planner'))
    writeFileSync(join(root, 'planner', 'plan.py'), PY)
    writeFileSync(join(root, 'planner', 'other.py'), 'x = 1\n')
    const payload = recorded('postToolUse-bash', (p) => {
      ;(p.toolArgs as Record<string, unknown>).command = command
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `${PY}<shellId: 0 completed with exit code 0>`
    })
    const { out } = await answer(payload)
    const text = JSON.parse(out).modifiedResult.textResultForLlm as string
    expect(text).not.toContain(KEY)
    expect(text).not.toContain('hunter2wq9')
    expect(text).not.toContain('s3cr3tvalue77')
    expect(text).not.toContain('bangpass771')
    expect(text).not.toContain('9j4AbCdEfGh12345')
    expect(text).not.toContain('PASSWORD=default')
    expect(text).not.toContain('Winter2024')
    expect(text).not.toContain('hunter9zz')
    expect(text).toContain('key=lambda c: (-c.priority')
    expect(text).toContain('key = (slip.')
    expect(text).toContain('if best is None or key < best[0]:')
    expect(text).toContain('best = (key, slip)')
  })
})

describe('Copilot: after a tool', () => {
  it.each(['postToolUse-view', 'postToolUse-rg', 'postToolUse-bash'])(
    '%s: the result comes back masked as modifiedResult',
    async (name) => {
      const payload = recorded(name, (p) => {
        // The recorded bash result printed git status; make it print the canary.
        if (name === 'postToolUse-bash')
          (p.toolResult as Record<string, unknown>).textResultForLlm =
            `src/ledger.ts: export class ${CANARY}\n<shellId: 0 completed with exit code 0>`
      })
      const { out } = await answer(payload)
      expect(JSON.parse(out).modifiedResult.textResultForLlm).toEqual(expect.any(String))
      expect(out).not.toContain(CANARY)
    }
  )

  it('postToolUse-apply_patch: string arguments are read, and the result is masked', async () => {
    const payload = recorded('postToolUse-apply_patch', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `Modified 1 file(s): ${root}/src/ledger.ts (${CANARY})`
    })
    expect(typeof payload.toolArgs).toBe('string')
    const { out } = await answer(payload)
    expect(JSON.parse(out).modifiedResult.textResultForLlm).toEqual(expect.any(String))
    expect(out).not.toContain(CANARY)
  })

  it('a result the guard cannot check is withheld, never passed through', async () => {
    // A map the guard cannot read stops it: every result after that is withheld.
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(join(root, '.veilio', 'map.json'), '{ not json')
    const { answer: a, out } = await answer(recorded('postToolUse-view'))
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })

  it('a failed tool result is masked too', async () => {
    const payload = recorded('postToolUse-view', (p) => {
      p.toolResult = { resultType: 'failure', textResultForLlm: `cannot open ${CANARY}.ts` }
    })
    const { out } = await answer(payload)
    expect(out).not.toContain(CANARY)
  })
})

describe('Copilot: a tool the adapter does not know', () => {
  it('its result is withheld, never passed on', async () => {
    const payload = recorded('postToolUse-view', (p) => {
      p.toolName = 'mystery_tool'
      p.toolArgs = { anything: 1 }
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })
})

describe('Copilot: before a tool', () => {
  it.each(['preToolUse-view', 'preToolUse-rg', 'preToolUse-bash', 'preToolUse-apply_patch'])(
    '%s never answers modifiedArgs (R11)',
    async (name) => {
      const payload = recorded(name, (p) => {
        // Arguments holding a placeholder the map knows: the one case where a
        // rewrite would restore something - and must not, on Copilot.
        if (name === 'preToolUse-apply_patch')
          p.toolArgs = String(p.toolArgs).replace('close()', '__FN__1()')
      })
      const { answer: a, out } = await answer(payload)
      expect(a.kind).not.toBe('allow-with-args')
      expect(out).not.toContain('modifiedArgs')
    }
  )

  // Security review of df953e2.
  it('rg over several paths checks every one: .env among them is refused', async () => {
    const payload = recorded('preToolUse-rg', (p) => {
      p.toolArgs = { pattern: 'KEY', paths: [join(root, 'src'), join(root, '.env')] }
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  it('rg with a path in a list that starts with - is refused', async () => {
    const payload = recorded('preToolUse-rg', (p) => {
      p.toolArgs = { pattern: 'x', paths: ['src', '--pre=./run'] }
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  it('rg with paths that are not a list of strings is refused', async () => {
    const payload = recorded('preToolUse-rg', (p) => {
      p.toolArgs = { pattern: 'KEY', paths: { a: 1 } }
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  // T021: Copilot sends one path as a string.
  it('rg with paths as one string: that path is checked', async () => {
    const one = (paths: string) =>
      recorded('preToolUse-rg', (p) => {
        p.toolArgs = { pattern: 'close', paths, output_mode: 'content' }
      })
    expect((await answer(one('src/ledger.ts'))).answer.kind).toBe('allow')
    expect((await answer(one(join(root, '.env')))).answer.kind).toBe('refuse')
    // Not plain path characters (how Copilot would split them is not known),
    // or read as an rg flag: refused as arguments it cannot check, whatever
    // the paths name.
    for (const odd of [
      'src/ledger.ts src/other.ts',
      'src/a.ts,src/b.ts',
      'src/*',
      '-uu',
      '--pre=./x',
    ]) {
      const { answer: a } = await answer(one(odd))
      expect(a.kind, odd).toBe('refuse')
      expect((a as { reason: string }).reason, odd).toMatch(/not in a form it can check/)
    }
    // The form recorded live (T021): one string, with a glob beside it.
    expect((await answer(recorded('preToolUse-rg-paths-string'))).answer.kind).toBe('allow')
  })

  it('a tool the adapter does not know is checked before it runs: a raw-only path refuses it', async () => {
    const payload = recorded('preToolUse-view', (p) => {
      p.toolName = 'mystery_reader'
      p.toolArgs = { target: join(root, '.env') }
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  it('an unknown tool cannot rename itself or hide a path under a reserved key', async () => {
    for (const toolArgs of [
      { tool: 'Read', file_path: join(root, '.env') },
      { tool_use_id: join(root, '.env') },
      { consent: join(root, '.env') },
    ]) {
      const payload = recorded('preToolUse-view', (p) => {
        p.toolName = 'mystery_reader'
        p.toolArgs = toolArgs
      })
      expect((await answer(payload)).answer.kind, JSON.stringify(toolArgs)).toBe('refuse')
    }
  })

  it('a patch whose files cannot be named is refused before it runs', async () => {
    const payload = recorded('preToolUse-apply_patch', (p) => {
      p.toolArgs = `*** Begin Patch\n*** update file: ${root}/.env\n+X=1\n*** End Patch\n`
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  it('a patch whose header does not parse is refused, for an ordinary file too', async () => {
    const payload = recorded('preToolUse-apply_patch', (p) => {
      p.toolArgs = `*** Begin Patch\n*** update file: ${root}/src/ledger.ts\n+x\n*** End Patch\n`
    })
    expect((await answer(payload)).answer.kind).toBe('refuse')
  })

  // T022y4 (security audit): a patch with no header this guard reads names no
  // file, so it was checked against none; a later Copilot that accepts another
  // header or a plain diff would write unchecked and unrestored.
  it.each([
    '*** Begin Patch\n--- a/.env\n+++ b/.env\n@@\n-x\n+y\n*** End Patch',
    '*** Begin Patch\n*** Rename File: src/ledger.ts -> src/x.ts\n*** End Patch',
    '',
  ])('a patch that names no file is refused: %j', async (patch) => {
    const payload = recorded('preToolUse-apply_patch', (p) => {
      p.toolArgs = patch
    })
    const { answer: a } = await answer(payload)
    expect(a).toEqual({
      kind: 'refuse',
      reason: 'Veilio refused this patch: it cannot tell which files it writes.',
    })
  })

  it.each(['glob', 'edit', 'create'])('%s: the result comes back masked too', async (tool) => {
    const payload = recorded('postToolUse-rg', (p) => {
      p.toolName = tool
      p.toolArgs = tool === 'glob' ? { pattern: '**/*.ts' } : { path: `${root}/src/new.ts` }
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `src/ledger.ts holds class ${CANARY}`
    })
    if (tool !== 'glob') {
      // An edit's result follows its before-tool event, which keeps the stash.
      const pre = { ...payload, toolResult: undefined }
      delete (pre as Record<string, unknown>).toolResult
      await copilot.run(pre)
    }
    const { answer: a, out } = await answer(payload)
    expect(['replace-result', 'restore-on-disk']).toContain(a.kind)
    expect(JSON.parse(out).modifiedResult.textResultForLlm).toEqual(expect.any(String))
    expect(out).toContain('src/ledger.ts holds class')
    expect(out).not.toContain(CANARY)
  })

  it('a read of .env is refused', async () => {
    const payload = recorded('preToolUse-view', (p) => {
      p.toolArgs = { path: join(root, '.env') }
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('refuse')
    expect(out).not.toContain(KEY)
  })
})

describe('Copilot: the session', () => {
  // T022z5: Copilot 1.0.116 starts the first prompt's hook beside the session
  // start's (live run, 2026-11-25: the prompt's hook finished first, and the
  // session was blocked). The prompt waits a moment for the state file.
  it("a first prompt whose hook runs before the session start's has finished is masked, not blocked", async () => {
    const other = (p: Record<string, unknown>) => (p.sessionId = 's2')
    const prompt = copilot.run(recorded('userPromptTransformed', other))
    await new Promise((done) => setTimeout(done, 300))
    await copilot.run(recorded('sessionStart', other))
    expect((await prompt).kind).toBe('prompt')
  })

  it('an event in a session that never started fails closed', async () => {
    const other = (name: string) => recorded(name, (p) => (p.sessionId = 'never-started'))
    expect((await answer(other('postToolUse-view'))).answer.kind).toBe('withhold')
    expect((await answer(other('preToolUse-view'))).answer.kind).toBe('refuse')
    const prompt = await answer(other('userPromptTransformed'))
    expect(prompt.answer.kind).toBe('block-prompt')
    expect(prompt.out).not.toContain(CANARY)
  })

  it('a credential destroyed in one event stays redacted in the next (each is a new process)', async () => {
    // A value the secret scan finds next to its key, and that would go out as
    // written on its own (probed 2026-11-05), so the second event can redact it
    // only by remembering the first.
    const secret = 'Tr0ub4dor&3xq'
    const first = await answer(
      recorded('postToolUse-bash', (p) => {
        ;(p.toolResult as Record<string, unknown>).textResultForLlm = `password = "${secret}"\n`
      })
    )
    expect(first.out).not.toContain(secret)
    const second = await answer(
      recorded('postToolUse-bash', (p) => {
        ;(p.toolResult as Record<string, unknown>).textResultForLlm =
          `connecting as admin with ${secret}\n`
      })
    )
    expect(second.out).not.toContain(secret)
  })
})

// Audit of 2026-11-25, security finding 3 (T022y7): the next event's process
// learns what the session removed from a file of the values, outside the
// project. The forms it is then recognised in are the core's (parity.test.ts).
describe('Copilot: the credentials a session removed, kept for its next events (T022y7)', () => {
  const secret = 'Tr0ub4dor&3xq'
  const shell = (text: string) =>
    recorded('postToolUse-bash', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = text
    })
  const file = () => removedFileFor(root, 's1')
  const remove = async () =>
    expect((await answer(shell(`password = "${secret}"\n`))).out).not.toContain(secret)

  it('kept under the home folder, private, and not in the project', async () => {
    await remove()
    expect(file().startsWith(join(home, '.veilio'))).toBe(true)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toContain(secret)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    const inProject = readFileSync(join(root, '.veilio', 'sessions', 'copilot-s1.json'), 'utf8')
    expect(inProject).not.toContain(secret)
  })

  it('glued to other text in a later event, it is removed again', async () => {
    await remove()
    // No key beside it: only the memory of the first event can find it.
    const { out } = await answer(shell(`connecting as admin with (${secret}zz) now\n`))
    expect(out).not.toContain(secret)
  })

  it('once that file is gone, nothing more is passed on: the session does not start over', async () => {
    await remove()
    rmSync(file())
    const { answer: a, out } = await answer(shell(`connecting as admin with ${secret}\n`))
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(secret)
    expect(out).toContain('Start a new Copilot session')
    expect((await answer(recorded('preToolUse-view'))).answer.kind).toBe('refuse')
  })

  it('a file that has lost one of the removed values is not trusted either', async () => {
    await remove()
    writeFileSync(file(), '[]')
    const { answer: a, out } = await answer(shell(`connecting as admin with ${secret}\n`))
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(secret)
  })

  it('a value put into that file by someone else is not taken for a removed one', async () => {
    await remove()
    writeFileSync(file(), JSON.stringify([secret, 'settlement-report']))
    const { answer: a, out } = await answer(shell('the settlement-report is ready\n'))
    expect(a.kind).toBe('replace-result')
    expect(out).toContain('settlement-report')
  })

  it('a file readable by others is not trusted', async () => {
    await remove()
    chmodSync(file(), 0o644)
    expect((await answer(shell('ok\n'))).answer.kind).toBe('withhold')
  })

  it("at a session's start, another session's file untouched for a day is removed", async () => {
    await remove()
    const old = removedFileFor(root, 'gone')
    const recent = removedFileFor(root, 'other')
    for (const f of [old, recent]) writeFileSync(f, '["x"]', { mode: 0o600 })
    const twoDaysAgo = new Date(Date.now() - 48 * 3600_000)
    utimesSync(old, twoDaysAgo, twoDaysAgo)
    utimesSync(file(), twoDaysAgo, twoDaysAgo)
    await copilot.run(recorded('sessionStart', (p) => (p.source = 'resume')))
    expect(existsSync(old)).toBe(false)
    expect(existsSync(recent)).toBe(true)
    // The session's own is kept, whatever its age: its hashes still need it.
    expect(existsSync(file())).toBe(true)
  })

  // T022z4: only a regular file is removed, and one entry that cannot be
  // does not stop the sweep.
  it('a folder named like such a file is left, and the sweep goes on past it', async () => {
    await remove()
    const folder = removedFileFor(root, 'folder')
    const old = removedFileFor(root, 'gone')
    mkdirSync(folder)
    writeFileSync(old, '["x"]', { mode: 0o600 })
    const twoDaysAgo = new Date(Date.now() - 48 * 3600_000)
    for (const f of [folder, old]) utimesSync(f, twoDaysAgo, twoDaysAgo)
    expect(await copilot.run(recorded('sessionStart', (p) => (p.source = 'resume')))).toEqual({
      kind: 'allow',
    })
    expect(existsSync(folder)).toBe(true)
    expect(existsSync(old)).toBe(false)
  })
})

// FR-019 (founder decision of 2026-12-07, T022w): Copilot updates itself
// after the install, so each session start reads `copilot --version`. A newer
// minor than the verified one stops the guard for the session, its reason kept
// where a stopped guard's is (T022t); so does a version that cannot be read.
describe('Copilot: the version, checked at session start (FR-019)', () => {
  const [major, minor, patch] = VERIFIED.copilot.split('.').map(Number) as [number, number, number]
  let restore: () => void = () => {}
  afterEach(() => restore())
  const startWith = async (body: string) => {
    restore = useCopilot(body)
    return copilot.run(
      recorded('sessionStart', (p) => (p.sessionId = 's3')),
      'sessionStart'
    )
  }
  const later = () => answer(recorded('postToolUse-view', (p) => (p.sessionId = 's3')))
  const stopped = () => {
    const loaded = loadSession(root, 'copilot', 's3')
    if (!loaded.ok) throw new Error(loaded.reason)
    return loaded.state.stopped
  }

  it('a newer minor stops the guard: the reason is kept, and every later event fails closed', async () => {
    expect(await startWith(`echo "GitHub Copilot CLI ${major}.${minor + 1}.0."`)).toEqual({
      kind: 'allow',
    })
    expect(stopped()).toContain(`${major}.${minor + 1}.0`)
    const { answer: a, out } = await later()
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
    const prompt = await copilot.run(recorded('userPromptTransformed', (p) => (p.sessionId = 's3')))
    expect(prompt.kind).toBe('block-prompt')
  })

  // Code review of 2026-12-20: a stop that cannot be written (a parallel
  // hook holds the session's lock past the wait) must not leave a session
  // that runs on an unverified Copilot.
  it('a newer minor whose stop cannot be recorded still fails every later event closed', async () => {
    const lock = `${sessionPath(root, 'copilot', 's3')}.lock`
    await startWith(`echo held > '${lock}'; echo "GitHub Copilot CLI ${major}.${minor + 1}.0."`)
    expect(loadSession(root, 'copilot', 's3').ok).toBe(false)
    const { answer: a, out } = await later()
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  }, 15_000)

  it.each([
    ['the same version', `${major}.${minor}.${patch}`],
    ['a newer patch', `${major}.${minor}.${patch + 1}`],
    ['an older minor', `${major}.${Math.max(minor - 1, 0)}.9`],
  ])('%s runs', async (_, version) => {
    await startWith(`echo "GitHub Copilot CLI ${version}."`)
    expect(stopped()).toBeUndefined()
    expect((await later()).answer.kind).toBe('replace-result')
  })

  it.each([
    ['exits with an error', 'echo broken >&2; exit 1'],
    ['prints no version', 'echo "GitHub Copilot CLI"'],
    ['is not found', 'exec /nonexistent/copilot'],
  ])('a copilot that %s fails closed, with a reason', async (_, body) => {
    await startWith(body)
    expect(stopped()).toBeTruthy()
    expect((await later()).answer.kind).toBe('withhold')
  })

  // Release bench of 2026-12-20: a cold `copilot --version` took 1.36 s idle and
  // past 1.5 s under load, so a session lost its guard to a slow start.
  it('a copilot that answers after 2 s, as a cold start under load does, runs', async () => {
    await startWith(`sleep 2; echo "GitHub Copilot CLI ${major}.${minor}.${patch}."`)
    expect(stopped()).toBeUndefined()
    expect((await later()).answer.kind).toBe('replace-result')
  }, 15_000)

  it('a copilot that hangs is given up on in bounded time, and fails closed', async () => {
    const began = Date.now()
    await startWith('sleep 30')
    expect(Date.now() - began).toBeLessThan(DEADLINE_MS.copilot)
    expect(stopped()).toBeTruthy()
    expect((await later()).answer.kind).toBe('withhold')
  }, 15_000)
})

// T022u: each event is a new process. A name sharing 12 characters with a
// credential removed in an earlier event is quarantined in a later one (the
// values are learned first, T022y7), and the quarantine itself is kept for
// the session: a name keeps its placeholder, and a new one gets a number of
// its own instead of one already shown for another name.
describe('Copilot: a name holding a removed credential, across events (T022u)', () => {
  const secret = 'Qm7vX2kLp9RtW4zN8sJd'
  const view = (file: string, text: string) => {
    writeFileSync(join(root, 'src', file), text)
    return recorded('postToolUse-view', (p) => {
      ;(p.toolArgs as Record<string, unknown>).path = join(root, 'src', file)
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = text
    })
  }
  const shown = async (payload: Record<string, unknown>) =>
    JSON.parse((await answer(payload)).out).modifiedResult.textResultForLlm as string
  beforeEach(async () => {
    const removed = recorded('postToolUse-bash', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = `password = "${secret}"\n`
    })
    expect((await answer(removed)).out).not.toContain(secret)
  })

  it('a name sharing 12 characters with it is quarantined in a later event, never saved', async () => {
    expect(await shown(view('worker.ts', 'export class Qm7vX2kLp9RtWorker {}\n'))).toBe(
      'export class __QUARANTINED__1 {}\n'
    )
    expect(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')).not.toContain('Qm7vX2kLp9Rt')
  })

  it('each quarantined name keeps its placeholder, and a new one gets the next number', async () => {
    const worker = view('worker.ts', 'export class Qm7vX2kLp9RtWorker {}\n')
    expect(await shown(worker)).toBe('export class __QUARANTINED__1 {}\n')
    expect(await shown(view('panel.ts', 'export class Lp9RtW4zN8sJdView {}\n'))).toBe(
      'export class __QUARANTINED__2 {}\n'
    )
    expect(await shown(worker)).toBe('export class __QUARANTINED__1 {}\n')
  })

  it('two names one number apart from parallel events: the second takes a number of its own', async () => {
    const both = updateSession(
      root,
      'copilot',
      's1',
      (_, __, quarantine) => {
        quarantine('Qm7vX2kLp9RtWorker', '__QUARANTINED__1')
        quarantine('Lp9RtW4zN8sJdView', '__QUARANTINED__1')
      },
      Date.now(),
      removedFileFor(root, 's1')
    )
    expect(both.ok).toBe(true)
    const worker = await shown(view('worker.ts', 'export class Qm7vX2kLp9RtWorker {}\n'))
    const panel = await shown(view('panel.ts', 'export class Lp9RtW4zN8sJdView {}\n'))
    // The first keeps the number already shown for it; the second takes the next.
    expect(worker).toBe('export class __QUARANTINED__1 {}\n')
    expect(panel).toBe('export class __QUARANTINED__2 {}\n')
    // ...and so they stay in the events after.
    expect(await shown(view('worker.ts', 'export class Qm7vX2kLp9RtWorker {}\n'))).toBe(worker)
    expect(await shown(view('panel.ts', 'export class Lp9RtW4zN8sJdView {}\n'))).toBe(panel)
  })

  // A file holding the credential in pieces under 12 characters: its names are
  // quarantined but not held (not swept out of longer words), in every event.
  it('a name from a file holding the credential in pieces keeps its placeholder, not held, across events', async () => {
    await answer(
      view(
        'pieces.ts',
        `export class PlainWorker {}\nconst k = '${secret.slice(0, 9)}' + '${secret.slice(9)}'\n`
      )
    )
    const other = view('other.ts', 'const w = new PlainWorker()\nconst x = xPlainWorkerY\n')
    const second = await shown(other)
    expect(second).toContain('new __QUARANTINED__1()')
    expect(second).not.toContain('x__QUARANTINED__1Y')
    expect(second).not.toContain('PlainWorker')
    expect(await shown(other)).toBe(second)
  })

  it('an earlier quarantine restored out of order, or empty, keeps each number', async () => {
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
    await g.load(root, home)
    g.restoreQuarantine([])
    expect(g.quarantined).toEqual([])
    g.restoreQuarantine([
      ['__QUARANTINED__3', 'BrambleView'],
      ['__QUARANTINED__1', 'ThistleView'],
    ])
    expect(Object.fromEntries(g.quarantined)).toEqual({
      __QUARANTINED__3: 'BrambleView',
      __QUARANTINED__1: 'ThistleView',
    })
    // A third name given a number already taken: the next after the highest.
    g.restoreQuarantine([['__QUARANTINED__1', 'HeatherView']])
    expect(Object.fromEntries(g.quarantined).__QUARANTINED__4).toBe('HeatherView')
  })

  // Code review of T022u: a held name (one that holds the credential) was
  // learned in the next process as a credential, so its windows quarantined
  // a saved name that shares 12 characters with it only from event 2 on.
  // The held name has 12 characters of the credential, not 16: its file does
  // not read as holding the credential reshaped.
  it('a name beside a held one reads the same in every event', async () => {
    const both = view(
      'pool.ts',
      `export class ConnectionPoolManager {}\nexport const ${secret.slice(0, 12)}_ConnectionPoolManager = 1\n`
    )
    const first = await shown(both)
    expect(first).toMatch(/^export class __CLS__\d+ \{\}\nexport const __QUARANTINED__1 = 1\n$/)
    expect(await shown(both)).toBe(first)
    expect(await shown(both)).toBe(first)
  })

  it('a held name stays held in a later event: glued into other text, it is still replaced whole', async () => {
    const held = `${secret.slice(0, 12)}_ConnectionPoolManager`
    await shown(view('pool.ts', `export const ${held} = 1\n`))
    const glued = recorded('postToolUse-bash', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = `built x${held}Factory\n`
    })
    expect(await shown(glued)).not.toContain(secret.slice(0, 12))
    // Held: swept out of the word by its placeholder before the word is masked.
    expect(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')).toContain(
      '"x__QUARANTINED__1Factory"'
    )
  })

  it('the names are kept outside the project; its session file holds none', async () => {
    await shown(view('worker.ts', 'export class Qm7vX2kLp9RtWorker {}\n'))
    const inProject = readFileSync(join(root, '.veilio', 'sessions', 'copilot-s1.json'), 'utf8')
    expect(inProject).not.toContain('Qm7vX2kLp9Rt')
    expect(inProject).toContain('__QUARANTINED__1')
  })
})

// Security review of T022u item 5: a held name that holds a whole credential
// (a saved name, from before the credential was removed) stays held in every
// later event, and its credential stays removed, though the held name itself
// is no longer kept as a removed value.
describe('Copilot: a saved name holding a credential removed later (T022u)', () => {
  const secret = 'Hx4tR8wQz2Lm6Vb9Kp3s'
  const bash = (text: string) =>
    recorded('postToolUse-bash', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = text
    })
  const out = async (text: string) =>
    JSON.parse((await answer(bash(text))).out).modifiedResult.textResultForLlm as string

  it('is masked the same in each event after, and its credential with it', async () => {
    writeFileSync(join(root, 'src', 'pool.ts'), `export class ${secret}Pool {}\n`)
    const viewed = recorded('postToolUse-view', (p) => {
      ;(p.toolArgs as Record<string, unknown>).path = join(root, 'src', 'pool.ts')
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `export class ${secret}Pool {}\n`
    })
    expect((await answer(viewed)).out).not.toContain(secret)
    expect((await answer(bash(`password = "${secret}"\n`))).out).not.toContain(secret)
    const text = `new ${secret}Pool()\nkey ${secret}\n`
    const first = await out(text)
    expect(first).toMatch(/^new __QUARANTINED__1\(\)\nkey __REDACTED_CREDENTIAL_\d+__\n$/)
    expect(await out(text)).toBe(first)
    expect(await out(text)).toBe(first)
    const removed = JSON.parse(readFileSync(removedFileFor(root, 's1'), 'utf8')) as string[]
    expect(removed).toContain(secret)
    expect(removed).toContain(`${secret}Pool`)
  })
})

// T022p: what an event learned is saved however it ends. A result withheld
// after the core learned a credential from it used to leave before the save,
// so the next event's process did not know the value.
describe('Copilot: a credential learned in a withheld result is kept (T022p)', () => {
  const secret = 'Tr0ub4dor&3xq&7mz1kq'
  const shell = (text: string) =>
    recorded('postToolUse-bash', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = text
    })
  const later = async () => {
    const { out } = await answer(shell(`connecting as admin with ${secret}\n`))
    expect(out).not.toContain(secret)
  }

  it('withheld because it also held the value reversed: redacted in the next event', async () => {
    const reversed = [...secret].reverse().join('')
    const first = await answer(shell(`password = "${secret}"\nbackup: ${reversed}\n`))
    expect(first.answer.kind).toBe('withhold')
    expect(first.out).not.toContain(secret)
    await later()
  })

  it('withheld because it held a project name encoded: redacted in the next event', async () => {
    await answer(recorded('postToolUse-view'))
    const encoded = Buffer.from(CANARY).toString('base64')
    const first = await answer(shell(`password = "${secret}"\n${encoded}\n`))
    expect(first.answer.kind).toBe('withhold')
    await later()
  })
})

describe('Copilot: session start and resume (code review of T018)', () => {
  it('an interactive start without an initial prompt is a session start', async () => {
    const payload = recorded('sessionStart', (p) => {
      delete p.initialPrompt
      p.sessionId = 'interactive'
    })
    expect(copilot.moment(payload)).toBe('session-start')
    await copilot.run(payload)
    const after = recorded('postToolUse-view', (p) => (p.sessionId = 'interactive'))
    expect((await answer(after)).answer.kind).toBe('replace-result')
  })

  it('a session that starts at startup is a new one, not a resume', async () => {
    await copilot.run(
      recorded('sessionStart', (p) => {
        p.source = 'startup'
        p.sessionId = 'at-startup'
      })
    )
    const after = recorded('postToolUse-view', (p) => (p.sessionId = 'at-startup'))
    expect((await answer(after)).answer.kind).toBe('replace-result')
  })

  it('a resumed session whose state file is gone fails closed', async () => {
    await copilot.run(
      recorded('sessionStart', (p) => {
        p.source = 'resume'
        p.sessionId = 'gone'
      })
    )
    const after = recorded('postToolUse-view', (p) => (p.sessionId = 'gone'))
    expect((await answer(after)).answer.kind).toBe('withhold')
  })
})

describe('Copilot: search results (code review of T018)', () => {
  it('rg in heading mode: the lines under a raw-only file are dropped too', async () => {
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `${root}/.env\n1:SUPPORT_NOTE=only-in-the-raw-only-file\n2:REGION=quay-district-nine\n\n${root}/src/ledger.ts\n1:export class ${CANARY} {\n`
    })
    const { out } = await answer(payload)
    // Not credentials: only the raw-only rule removes these lines.
    expect(out).not.toContain('only-in-the-raw-only-file')
    expect(out).not.toContain('quay-district-nine')
    expect(out).toContain('ledger.ts')
  })

  it('a line inside a raw-only file that looks like a path does not end it', async () => {
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `${root}/.env\n1:LOG=app.log:3\nLOG=app.log:3\n2:NOTE=still-the-raw-only-file\nnot-a-file.txt\nAFTER=also-raw-only-text\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('still-the-raw-only-file')
    expect(out).not.toContain('also-raw-only-text')
  })

  it('a raw-only heading whose path starts with digits is still a heading', async () => {
    mkdirSync(join(root, '2024-q1'))
    writeFileSync(join(root, '2024-q1', '.env'), 'NOTE=x\n')
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `src/ledger.ts\n1:export class ${CANARY} {\n\n2024-q1/.env\n1:NOTE=digit-named-raw-only-text\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('digit-named-raw-only-text')
    expect(out).toContain('ledger.ts')
  })

  it('inside a raw-only block, a content line naming another existing file does not end the block', async () => {
    mkdirSync(join(root, 'secrets'))
    writeFileSync(join(root, 'secrets', '.env'), 'x\n')
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `secrets/.env\nsrc/ledger.ts\nDB_PASS_HINT=after-a-path-line\nsrc/ledger.ts:1:also-inside\n\nsrc/ledger.ts\n1:export class ${CANARY} {\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('after-a-path-line')
    expect(out).not.toContain('also-inside')
    expect(out).toContain('ledger.ts')
  })

  it('a raw-only heading for a path that is not on disk still starts a dropped block', async () => {
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `elsewhere/config/.env\n1:API_URL=not-on-disk-raw-only-text\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('not-on-disk-raw-only-text')
  })

  it('rg without headings: each line is judged on its own file', async () => {
    mkdirSync(join(root, 'secrets'))
    writeFileSync(join(root, 'secrets', '.env'), 'x\n')
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `secrets/.env:1:DB=flat-raw-only-text\nsrc/ledger.ts:1:export class ${CANARY} {\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('flat-raw-only-text')
    expect(out).toContain('src/ledger.ts:1:')
  })

  it('rg lines from a raw-only file are dropped from the result, and the result says so', async () => {
    const payload = recorded('postToolUse-rg', (p) => {
      ;(p.toolResult as Record<string, unknown>).textResultForLlm =
        `${root}/.env:1:AWS_ACCESS_KEY_ID=${KEY}\n${root}/src/ledger.ts:1:export class ${CANARY} {\n`
    })
    const { out } = await answer(payload)
    expect(out).not.toContain('.env:1')
    expect(out).not.toContain(KEY)
    expect(out).toContain('ledger.ts:1')
    expect(out).toMatch(/kept from the model|removed/i)
  })
})

// Spec 069 T022m: an event the adapter cannot place fails closed. A hook that
// exits 2 lets the raw result through, so a tool result is an after-tool
// moment by its `toolResult` alone, and a field the adapter does not know that
// holds text stops the event (spec 083's rule, with Copilot's own fields).
describe('Copilot: an event the adapter cannot place (T022m)', () => {
  it('a tool result without toolArgs is withheld', async () => {
    const payload = recorded('postToolUse-view', (p) => {
      delete p.toolArgs
    })
    expect(copilot.moment(payload)).toBe('after-tool')
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })

  it('a prompt with a field the adapter does not know that holds text is blocked', async () => {
    const payload = recorded('userPromptTransformed', (p) => {
      p.attachedContext = [{ text: `see ${CANARY}` }]
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('block-prompt')
    expect(out).not.toContain(CANARY)
    expect(out).not.toContain('current_datetime')
  })

  it('a prompt with an unknown field that holds no text is masked as before', async () => {
    const payload = recorded('userPromptTransformed', (p) => {
      p.turn = 3
      p.interactive = true
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('prompt')
    expect(out).toContain('current_datetime')
    expect(out).not.toContain(CANARY)
  })

  it('a tool result with a key the adapter does not know that holds text is withheld', async () => {
    const payload = recorded('postToolUse-view', (p) => {
      ;(p.toolResult as Record<string, unknown>).sessionLog = `opened ${CANARY}`
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })

  it('a tool result with an unknown key that holds no text is masked as before', async () => {
    const payload = recorded('postToolUse-view', (p) => {
      ;(p.toolResult as Record<string, unknown>).durationMs = 12
    })
    const { answer: a, out } = await answer(payload)
    expect(a.kind).toBe('replace-result')
    expect(out).toContain('settle')
    expect(out).not.toContain(CANARY)
  })
})

// Spec 069 T022y2 (audit I1, I4). The hook program is run as it runs for
// Copilot (runHook, the real adapter): a payload whose `cwd` or `sessionId`
// cannot be read still has a moment, so it gets that moment's refusal and
// exit 0, where exit 2 would let the raw result through. And a top-level
// field the recordings do not have that holds text stops a tool event, as it
// stops a prompt.
describe('Copilot: a payload that cannot be read fails closed by its moment (T022y2)', () => {
  const run = (payload: unknown) =>
    runHook({
      adapterUrl: new URL('../../src/adapters/copilot.ts', import.meta.url).href,
      stdin: JSON.stringify(payload),
      deadlineMs: 5_000,
    })
  const unreadable: Array<[string, (p: Record<string, unknown>) => void]> = [
    ['no cwd', (p) => delete p.cwd],
    ['cwd null', (p) => (p.cwd = null)],
    ['sessionId a number', (p) => (p.sessionId = 7)],
  ]

  it.each(unreadable)('a tool result, %s: withheld, exit 0', async (_, change) => {
    const r = await run(recorded('postToolUse-view', change))
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).modifiedResult.textResultForLlm).toBe(FAILED)
  })

  it.each(unreadable)('a tool call, %s: refused, exit 0', async (_, change) => {
    const r = await run(recorded('preToolUse-view', change))
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: FAILED,
    })
  })

  it.each(unreadable)('a prompt, %s: blocked, exit 0', async (_, change) => {
    const r = await run(recorded('userPromptTransformed', change))
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ modifiedTransformedPrompt: FAILED })
  })

  it('an event that is no moment still exits 2', async () => {
    expect((await run(recorded('notification'))).code).toBe(2)
    expect((await run(recorded('permissionRequest-bash', (p) => delete p.cwd))).code).toBe(2)
  })

  it.each(['error', 'response', 'note'])(
    'a tool result beside a top-level %s that holds text is withheld',
    async (field) => {
      const payload = recorded('postToolUse-view', (p) => {
        p[field] = `failed near ${CANARY}`
      })
      const { answer: a, out } = await answer(payload)
      expect(a).toEqual({ kind: 'withhold', reason: FAILED })
      expect(out).not.toContain(CANARY)
    }
  )

  it('a tool call beside a top-level field that holds text is refused', async () => {
    const payload = recorded('preToolUse-view', (p) => {
      p.context = [{ text: 'x' }]
    })
    expect((await answer(payload)).answer).toEqual({ kind: 'refuse', reason: FAILED })
  })

  // T022z2: the moment is the event the installed hook names, never the
  // payload's shape alone. A call that carries an `error` has the shape of a
  // failed tool, whose only answer is allow.
  describe('a tool call that carries an `error`, the shape of a failed tool', () => {
    const call = () => recorded('preToolUse-view', (p) => (p.error = 'x'))

    it('named preToolUse by the hook: refused, exit 0', async () => {
      expect(copilot.moment(call(), 'preToolUse')).toBe('before-tool')
      expect(await copilot.run(call(), 'preToolUse')).toEqual({ kind: 'refuse', reason: FAILED })
      const r = await runHook({
        adapterUrl: new URL('../../src/adapters/copilot.ts', import.meta.url).href,
        stdin: JSON.stringify(call()),
        deadlineMs: 5_000,
        event: 'preToolUse',
      })
      expect(r.code).toBe(0)
      expect(JSON.parse(r.stdout)).toEqual({
        permissionDecision: 'deny',
        permissionDecisionReason: FAILED,
      })
    })

    it('with no event named (a hook installed before the name was passed): refused too', async () => {
      expect(copilot.moment(call())).toBe('before-tool')
      expect(await copilot.run(call())).toEqual({ kind: 'refuse', reason: FAILED })
    })

    it.each([
      ['postToolUse', 'withhold'],
      ['userPromptTransformed', 'block-prompt'],
    ])('named %s, which its shape is not: answered %s', async (event, kind) => {
      expect(await copilot.run(call(), event)).toEqual({ kind, reason: FAILED })
    })

    it('a payload of another event than the one named is refused, with no unknown field in it', async () => {
      expect(await copilot.run(recorded('postToolUse-view'), 'preToolUse')).toEqual({
        kind: 'refuse',
        reason: FAILED,
      })
    })

    // T022z7: a name the adapter does not know (an empty one, a newer
    // Copilot's) is no reason to exit 2, which after a tool passes the raw
    // result on: the payload's shape places it, a tool result first.
    it.each([[''], ['subagentStop'], ['toString']])(
      'named %j, which the adapter does not know: placed by its shape, a result withheld',
      async (event) => {
        expect(copilot.moment(recorded('postToolUse-view'), event)).toBe('after-tool')
        expect(copilot.moment(call(), event)).toBe('before-tool')
        expect(await copilot.run(call(), event)).toEqual({ kind: 'refuse', reason: FAILED })
        const r = await runHook({
          adapterUrl: new URL('../../src/adapters/copilot.ts', import.meta.url).href,
          stdin: JSON.stringify(recorded('postToolUse-view', (p) => delete p.toolArgs)),
          deadlineMs: 5_000,
          event,
        })
        expect(r.code).toBe(0)
        expect(JSON.parse(r.stdout).modifiedResult.textResultForLlm).toBe(FAILED)
      }
    )
  })

  // T022z5: Copilot 1.0.116 adds the call's id to every tool event (recorded
  // live, 2026-11-25: `call_` and 32 hex digits).
  it("a tool event with the call's id, as Copilot 1.0.116 sends it, goes on as before", async () => {
    const id = (p: Record<string, unknown>) => {
      p.toolCallId = 'call_0e44516a235b496d821d680427850f3d'
    }
    expect((await answer(recorded('preToolUse-view', id))).answer.kind).toBe('allow')
    expect((await answer(recorded('postToolUse-view', id))).answer.kind).toBe('replace-result')
  })

  it.each([['words'], [{ text: 'x' }]])(
    'a call id that is not an id (%j) is a field that holds text: refused and withheld',
    async (toolCallId) => {
      const id = (p: Record<string, unknown>) => {
        p.toolCallId = typeof toolCallId === 'string' ? `call_1 ${toolCallId}` : toolCallId
      }
      expect((await answer(recorded('preToolUse-view', id))).answer).toEqual({
        kind: 'refuse',
        reason: FAILED,
      })
      expect((await answer(recorded('postToolUse-view', id))).answer).toEqual({
        kind: 'withhold',
        reason: FAILED,
      })
    }
  )

  it('a tool event with an unknown top-level field that holds no text goes on as before', async () => {
    const extra = (p: Record<string, unknown>) => {
      p.turn = 3
      p.interactive = true
    }
    expect((await answer(recorded('preToolUse-view', extra))).answer.kind).toBe('allow')
    expect((await answer(recorded('postToolUse-view', extra))).answer.kind).toBe('replace-result')
  })
})

// Spec 069 T022j: an rg result in content mode goes through the core's own
// search rules (spec 074 pass 2), as the Grep tool's does on Claude Code
// (tests/guard/search.test.ts, plugins/veilio-guard/tests/search-output.test.ts).
describe('Copilot: rg content read as its files (T022j)', () => {
  const rg = (text: string, args: Record<string, unknown> = {}) =>
    recorded('postToolUse-rg', (p) => {
      Object.assign(p.toolArgs as Record<string, unknown>, args)
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = text
    })

  it('a key on one line and its value on the next: the value is redacted', async () => {
    mkdirSync(join(root, 'deploy'))
    writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
    const { answer: a, out } = await answer(
      rg('deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb', {
        '-A': 1,
      })
    )
    expect(a.kind).toBe('replace-result')
    expect(out).not.toContain('qx7mkplzrvnwtyb')
    expect(out).toContain('deploy/k8s.yaml:2:')
    expect(out).toContain('deploy/k8s.yaml-3-    value: ')
  })

  // Audit of 2026-11-25, I2 (T022y5). Copilot's rg prints line numbers only
  // when the call asks for them (`-n`): a kept session log shows `path: text`
  // for a call without it. No hook payload of such a call is recorded, so
  // this default is taken from that log.
  it.each(['rg', 'grep'])(
    '%s content without -n, a key on one line and its value on the next: the value is redacted',
    async (toolName) => {
      mkdirSync(join(root, 'deploy'))
      writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
      const call = rg(
        'deploy/k8s.yaml:  - name: DB_PASSWORD\ndeploy/k8s.yaml-    value: qx7mkplzrvnwtyb',
        {
          '-A': 1,
        }
      )
      delete (call.toolArgs as Record<string, unknown>)['-n']
      const { answer: a, out } = await answer({ ...call, toolName })
      expect(a.kind).toBe('replace-result')
      expect(out).not.toContain('qx7mkplzrvnwtyb')
      expect(out).toContain('deploy/k8s.yaml-    value: ')
    }
  )

  // The declared limit (COVERAGE.md): should a Copilot version number the
  // lines of a call that did not ask for it, the value under its key is not
  // read as one. Pinned so the declaration changes with the behaviour.
  it('content without -n whose lines are numbered all the same: the value under its key is not removed', async () => {
    mkdirSync(join(root, 'deploy'))
    writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
    const call = rg(
      'deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb',
      {
        '-A': 1,
      }
    )
    delete (call.toolArgs as Record<string, unknown>)['-n']
    expect((await answer(call)).out).toContain('qx7mkplzrvnwtyb')
  })

  it('a secret file named for its key: masked, and remembered for the next event', async () => {
    mkdirSync(join(root, 'secrets'))
    writeFileSync(join(root, 'secrets', 'db_password'), 'xq9mk2plzrvnw7\n')
    const { answer: a, out } = await answer(
      rg(`secrets/db_password:1:xq9mk2plzrvnw7\nsrc/ledger.ts:2:  settle() { return "ok" }`)
    )
    expect(a.kind).toBe('replace-result')
    expect(out).not.toContain('xq9mk2plzrvnw7')
    // The line is still there: the file is not one Veilio keeps from the model.
    expect(out).toMatch(/secrets\/\w+:1?:?__REDACTED_CREDENTIAL_\d+__/)
    expect(out).toContain('src/ledger.ts:2:')
    // A strong value read as a secret is one this session destroyed.
    const next = await answer(
      recorded('postToolUse-bash', (p) => {
        ;(p.toolResult as Record<string, unknown>).textResultForLlm =
          'connecting with xq9mk2plzrvnw7\n<shellId: 0 completed with exit code 0>'
      })
    )
    expect(next.out).not.toContain('xq9mk2plzrvnw7')
  })

  // Not recorded live (T022k): whether Copilot's rg prints the path when one
  // file is searched. If it does, the lines are not read as that file's, and
  // each is masked on its own, as before.
  it('one file searched, its lines printed with the path all the same: masked line by line', async () => {
    const file = join(root, 'src', 'ledger.ts')
    const { answer: a, out } = await answer(
      rg(`${file}:1:export class ${CANARY} {`, { paths: [file] })
    )
    expect(a.kind).toBe('replace-result')
    expect(out).not.toContain(CANARY)
    expect(out).toContain('ledger.ts:1:export class __CLS__')
  })

  it('several paths, the first a file: the lines are still read by the paths they print', async () => {
    mkdirSync(join(root, 'deploy'))
    writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
    const { out } = await answer(
      rg('deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb', {
        '-A': 1,
        paths: [join(root, 'src', 'ledger.ts'), join(root, 'deploy')],
      })
    )
    expect(out).not.toContain('qx7mkplzrvnwtyb')
    expect(out).toContain('deploy/k8s.yaml-3-    value: ')
  })

  it('an rg call that lists files is masked as before: only content mode is read as files', async () => {
    const { answer: a, out } = await answer(
      rg(`src/ledger.ts\nsrc/${CANARY}.ts`, { output_mode: 'files_with_matches' })
    )
    expect(a.kind).toBe('replace-result')
    expect(out).toContain('src/ledger.ts')
    expect(out).not.toContain(CANARY)
  })
})

// Spec 069 T022j, the shell half: the output of one plain `grep` or `rg` is
// read as its files' text too (research R5), while the shell is where the
// session started. On Copilot that is every call: a cd does not outlive its
// own call (live/copilot.md, 2026-11-25), and each event is a new guard.
describe('Copilot: shell search output read as its files (T022j)', () => {
  const DONE = '<shellId: 0 completed with exit code 0>'
  const VALUE = 'qx7mkplzrvnwtyb'
  const bash = (command: string, text: string) =>
    recorded('postToolUse-bash', (p) => {
      p.toolArgs = { command, description: 'x' }
      ;(p.toolResult as Record<string, unknown>).textResultForLlm = `${text}\n${DONE}`
    })
  beforeEach(() => {
    mkdirSync(join(root, 'deploy'))
    writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
  })

  it('grep in the shell, a key on one line and its value on the next: the value is redacted', async () => {
    const { answer: a, out } = await answer(
      bash(
        'grep -rn -A1 DB_PASSWORD deploy',
        `deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: ${VALUE}`
      )
    )
    expect(a.kind).toBe('replace-result')
    expect(out).not.toContain(VALUE)
    expect(out).toContain('deploy/k8s.yaml-3-    value: ')
    // Copilot's own last line is still there.
    expect(out).toContain('completed with exit code 0>')
  })

  it('grep of one file, no path on its lines: read as that file', async () => {
    const { out } = await answer(
      bash(
        'grep -n -A1 DB_PASSWORD deploy/k8s.yaml',
        `2:  - name: DB_PASSWORD\n3-    value: ${VALUE}`
      )
    )
    expect(out).not.toContain(VALUE)
    expect(out).toContain('3-    value: ')
  })

  // The core's rule (guard.ts shellMoved): after a cd the lines name files
  // from another folder, so they are not read as files; each is masked alone.
  it('a cd before the grep in the same call: its lines are not read as files', async () => {
    const { answer: a, out } = await answer(
      bash(
        'cd deploy && grep -n -A1 DB_PASSWORD k8s.yaml',
        `2:  - name: DB_PASSWORD\n3-    value: ${VALUE}`
      )
    )
    expect(a.kind).toBe('replace-result')
    expect(out).toContain(`3-    value: ${VALUE}`)
  })

  it('a cd in one call, the grep in the next: read as files, the shell is back in the project', async () => {
    await answer(recorded('postToolUse-bash-cd'))
    const { out } = await answer(
      bash(
        'grep -n -A1 DB_PASSWORD deploy/k8s.yaml',
        `2:  - name: DB_PASSWORD\n3-    value: ${VALUE}`
      )
    )
    expect(out).not.toContain(VALUE)
  })

  it('a command that is not a search is masked as before', async () => {
    const { answer: a, out } = await answer(bash('cat src/ledger.ts', `export class ${CANARY} {`))
    expect(a.kind).toBe('replace-result')
    expect(out).toContain('export class __CLS__')
    expect(out).not.toContain(CANARY)
  })
})

// Spec 069 T022x: the tools Copilot gives a Claude model (live run of
// 2026-11-25): `grep`, `edit` and `create` in place of `rg` and `apply_patch`.
// None was called in a recorded run, so these payloads are built: a recorded
// event with the tool's name and arguments put in. Known of the arguments:
// for `grep`, `output_mode` (`count`, `content`, `files_with_matches`, the
// default) from Copilot's own prompt, the rest taken to be rg's, the searched
// path under `path` or `paths`.
describe('Copilot: grep, the search tool of Claude models (T022x)', () => {
  const grep = (args: Record<string, unknown>, text?: string) =>
    recorded(text === undefined ? 'preToolUse-rg' : 'postToolUse-rg', (p) => {
      p.toolName = 'grep'
      p.toolArgs = { pattern: 'x', ...args }
      if (text !== undefined) (p.toolResult as Record<string, unknown>).textResultForLlm = text
    })

  it.each([
    ['path', () => ({ path: join(root, '.env') })],
    ['paths', () => ({ paths: [join(root, 'src'), join(root, '.env')] })],
    ['paths as one string', () => ({ paths: '.env' })],
  ])('grep of .env named under %s is refused before it runs', async (_, args) => {
    const { answer: a } = await answer(grep(args()))
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toContain('.env')
  })

  it('grep with both path and paths is refused: one of them would go unchecked', async () => {
    const { answer: a } = await answer(
      grep({ path: join(root, 'src'), paths: [join(root, 'src')] })
    )
    expect(a.kind).toBe('refuse')
  })

  it('grep of the project runs', async () => {
    expect((await answer(grep({}))).answer.kind).toBe('allow')
    expect((await answer(grep({ path: 'src' }))).answer.kind).toBe('allow')
    // rg's recorded arguments, and a pattern that names a raw-only file.
    const usual = { glob: '*.{ts,md}', output_mode: 'content', '-n': true, head_limit: 200 }
    expect((await answer(grep({ ...usual, pattern: '\\.env' }))).answer.kind).toBe('allow')
  })

  // The key grep names its path under is not recorded: a raw-only file under
  // any other key refuses the call, as it does for a tool the adapter does
  // not know. A search of one file prints no path, so nothing later would.
  it.each(['file', 'directory', 'include'])(
    'grep of .env named under a key the adapter does not read (%s) is refused',
    async (key) => {
      const { answer: a } = await answer(grep({ [key]: join(root, '.env') }))
      expect(a.kind).toBe('refuse')
      expect(JSON.stringify(a)).toContain('.env')
    }
  )

  it('grep content, a key on one line and its value on the next: the value is redacted', async () => {
    mkdirSync(join(root, 'deploy'))
    writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
    const { answer: a, out } = await answer(
      grep(
        { output_mode: 'content', '-n': true, '-A': 1 },
        `deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb\nsrc/ledger.ts:1:export class ${CANARY} {`
      )
    )
    expect(a.kind).toBe('replace-result')
    expect(out).not.toContain('qx7mkplzrvnwtyb')
    expect(out).not.toContain(CANARY)
    expect(out).toContain('deploy/k8s.yaml-3-    value: ')
  })

  it('grep of one file under path, no path on its lines: read as that file', async () => {
    mkdirSync(join(root, 'secrets'))
    writeFileSync(join(root, 'secrets', 'db_password'), 'xq9mk2plzrvnw7\n')
    const { out } = await answer(
      grep({ output_mode: 'content', '-n': true, path: 'secrets/db_password' }, '1:xq9mk2plzrvnw7')
    )
    expect(out).not.toContain('xq9mk2plzrvnw7')
    expect(out).toContain('1:__REDACTED_CREDENTIAL_')
  })

  it('grep that lists files (its default): masked, and a raw-only file is dropped with a note', async () => {
    const { answer: a, out } = await answer(grep({}, `src/ledger.ts\nsrc/${CANARY}.ts\n.env`))
    expect(a.kind).toBe('replace-result')
    expect(out).toContain('src/ledger.ts')
    expect(out).not.toContain(CANARY)
    expect(out).not.toMatch(/\.env\b/)
    expect(out).toContain('Veilio removed 1 line(s)')
  })

  it('grep content in heading mode: the lines under a raw-only file are dropped', async () => {
    const { out } = await answer(
      grep(
        { output_mode: 'content' },
        `.env\n1:AWS_ACCESS_KEY_ID=${KEY}\n\nsrc/ledger.ts\n2:  settle()`
      )
    )
    expect(out).not.toContain(KEY)
    expect(out).not.toContain('AWS_ACCESS_KEY_ID')
    expect(out).toContain('settle()')
  })
})

// `edit` (`path`, `old_str`, `new_str`: named in Copilot's own prompt) and
// `create` (`path`, `file_text`: not evidenced, the adapter's reading). Built
// payloads. An edit of an existing file is in restore-on-disk.test.ts.
describe('Copilot: edit and create, the write tools of Claude models (T022x)', () => {
  const call = (toolName: string, toolArgs: unknown, text?: string) =>
    recorded(text === undefined ? 'preToolUse-view' : 'postToolUse-view', (p) => {
      p.toolName = toolName
      p.toolArgs = toolArgs
      if (text !== undefined) (p.toolResult as Record<string, unknown>).textResultForLlm = text
    })

  it('create: the new file is written with the real name, and the result is masked', async () => {
    // The model learns the placeholder from a view, then writes it into a new file.
    const seen = await answer(recorded('postToolUse-view'))
    const name = /__CLS__\d+/.exec(seen.out)?.[0]
    expect(name).toBeDefined()
    const path = join(root, 'src', 'audit.ts')
    const args = { path, file_text: `import { ${name} } from './ledger'\n` }
    expect((await answer(call('create', args))).answer.kind).toBe('allow')
    writeFileSync(path, args.file_text)
    const { answer: a, out } = await answer(
      call('create', args, `Created file ${path} with 40 characters, near class ${CANARY}`)
    )
    expect(a.kind).toBe('restore-on-disk')
    expect(readFileSync(path, 'utf8')).toBe(`import { ${CANARY} } from './ledger'\n`)
    expect(out).not.toContain(CANARY)
  })

  it.each([
    ['edit', () => ({ path: join(root, '.env'), old_str: 'AWS', new_str: 'X' })],
    ['create', () => ({ path: '.env', file_text: 'X=1\n' })],
  ])('%s of .env is refused before it runs', async (tool, args) => {
    const { answer: a } = await answer(call(tool, args()))
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toContain('.env')
  })

  // Nothing recorded says the file is always under `path`: a call that names
  // it another way would run unchecked and its file would not be restored.
  it.each([
    ['edit', () => ({ file_path: join(root, 'src', 'ledger.ts'), old_str: 'a', new_str: 'b' })],
    ['create', () => ({ file_path: join(root, 'src', 'new.ts'), file_text: 'x' })],
    ['edit', () => ({ path: '', old_str: 'a', new_str: 'b' })],
    ['create', () => 'src/new.ts'],
  ])('%s whose file is not under path is refused before it runs', async (tool, args) => {
    const { answer: a } = await answer(call(tool, args()))
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toContain('cannot tell which file')
  })
})

// Audit of 2026-11-25, security finding 1 (T022y6). Copilot loads these files
// into its own prompt and no hook sees that, so a real name the restore put
// into one would reach the model unmasked.
describe('Copilot: a file Copilot loads as instructions gets no real name back (T022y6)', () => {
  const call = (toolName: string, toolArgs: unknown, text?: string) =>
    recorded(text === undefined ? 'preToolUse-view' : 'postToolUse-view', (p) => {
      p.toolName = toolName
      p.toolArgs = toolArgs
      if (text !== undefined) (p.toolResult as Record<string, unknown>).textResultForLlm = text
    })
  /** The placeholder the model learns for the canary class. */
  const placeholder = async () =>
    /__CLS__\d+/.exec((await answer(recorded('postToolUse-view'))).out)![0]
  const REASON = /loads this file as instructions/

  it.each([
    'AGENTS.md',
    'packages/api/AGENTS.md',
    'agents.md',
    '.github/copilot-instructions.md',
    '.github/instructions/api.instructions.md',
    'CLAUDE.md',
    'GEMINI.md',
  ])('create %s with a placeholder is refused before it runs', async (rel) => {
    const name = await placeholder()
    const path = join(root, rel)
    const { answer: a } = await answer(
      call('create', { path, file_text: `The main class is ${name}.\n` })
    )
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toMatch(REASON)
    expect(existsSync(path)).toBe(false)
  })

  it('an edit through a link to AGENTS.md is refused', async () => {
    const name = await placeholder()
    writeFileSync(join(root, 'AGENTS.md'), 'Build with npm.\n')
    mkdirSync(join(root, 'docs'))
    symlinkSync('../AGENTS.md', join(root, 'docs', 'notes.md'))
    const { answer: a } = await answer(
      call('edit', {
        path: join(root, 'docs', 'notes.md'),
        old_str: 'npm',
        new_str: `npm; see ${name}`,
      })
    )
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toMatch(REASON)
  })

  it('a patch that moves a file onto AGENTS.md with a placeholder in it is refused', async () => {
    const name = await placeholder()
    writeFileSync(join(root, 'notes.md'), 'old\n')
    const { answer: a } = await answer(
      call(
        'apply_patch',
        `*** Begin Patch\n*** Update File: ${join(root, 'notes.md')}\n*** Move to: ${join(root, 'AGENTS.md')}\n@@\n-old\n+See ${name}\n*** End Patch\n`
      )
    )
    expect(a.kind).toBe('refuse')
    expect(JSON.stringify(a)).toMatch(REASON)
  })

  // The chokepoint: a placeholder that reaches the file with none in the
  // call's arguments (two harmless edits that join its halves) is not
  // restored either; the file goes back to what it held.
  it('a placeholder joined on disk by an edit that names none is not restored', async () => {
    const name = await placeholder()
    const path = join(root, 'AGENTS.md')
    const split = name.replace('__CLS__', '__CLS_X_')
    writeFileSync(path, `The main class is ${split}.\n`)
    const args = { path, old_str: 'X', new_str: '' }
    expect((await answer(call('edit', args))).answer.kind).toBe('allow')
    writeFileSync(path, readFileSync(path, 'utf8').replace('X', ''))
    const { out } = await answer(call('edit', args, `Edited ${path}`))
    expect(readFileSync(path, 'utf8')).toBe(`The main class is ${split}.\n`)
    // The reason itself is not asserted: the note goes through the masking
    // pass, which here reads it as a value after the temp folder's random name.
    expect(out).toContain('back as it was; it was not written')
    expect(out).not.toContain(CANARY)
  })

  // T022z3 (not covered): the guard has no reader that names the files a
  // shell command writes, so this pins what COVERAGE.md says.
  it('a shell command that copies a source file onto AGENTS.md is not refused', async () => {
    const cp = recorded('preToolUse-bash', (p) => {
      p.toolArgs = { command: 'cp src/ledger.ts AGENTS.md', description: 'copy' }
    })
    expect((await answer(cp)).answer.kind).toBe('allow')
  })

  it('a name the user wrote there stays: an edit beside it is restored as before', async () => {
    const name = await placeholder()
    const path = join(root, 'AGENTS.md')
    writeFileSync(path, `The main class is ${CANARY}.\nBuild with npm.\n`)
    const args = { path, old_str: `is ${name}.`, new_str: `is ${name}, in src/ledger.ts.` }
    expect((await answer(call('edit', args))).answer.kind).toBe('allow')
    const masked = readFileSync(path, 'utf8')
    expect(masked).not.toContain(CANARY)
    writeFileSync(path, masked.replace(args.old_str, args.new_str))
    await answer(call('edit', args, `Edited ${path}`))
    expect(readFileSync(path, 'utf8')).toBe(
      `The main class is ${CANARY}, in src/ledger.ts.\nBuild with npm.\n`
    )
  })

  it('a write with no placeholder in it runs', async () => {
    const path = join(root, '.github', 'copilot-instructions.md')
    mkdirSync(dirname(path))
    const args = { path, file_text: 'Build with npm.\n' }
    expect((await answer(call('create', args))).answer.kind).toBe('allow')
  })
})

// T022v: what spec 034 asks that no test showed on Copilot.
describe('Copilot: a stopped guard at each moment (034 US3-2, T022v)', () => {
  const ledger = () => join(root, 'src', 'ledger.ts')
  const unreadableMap = () => writeFileSync(join(root, '.veilio', 'map.json'), '{ not json')

  it('before a tool: refused, with the reason', async () => {
    await answer(recorded('postToolUse-view'))
    unreadableMap()
    const { answer: a, out } = await answer(recorded('preToolUse-view'))
    expect(a.kind).toBe('refuse')
    expect(out).toContain('Veilio guard stopped: the map at .veilio/map.json could not be read')
  })

  it('after a tool: the result is withheld, the name not in it', async () => {
    await answer(recorded('postToolUse-view'))
    unreadableMap()
    const { answer: a, out } = await answer(recorded('postToolUse-view'))
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })

  it('the prompt: blocked', async () => {
    await answer(recorded('postToolUse-view'))
    unreadableMap()
    expect((await answer(recorded('userPromptTransformed'))).answer.kind).toBe('block-prompt')
  })

  it('a tool that failed: its file goes back as it was, no name restored through the map', async () => {
    const original = readFileSync(ledger(), 'utf8')
    const args = { path: ledger(), old_str: 'return "ok"', new_str: 'return "paid"' }
    const pre = recorded('preToolUse-view', (p) => {
      p.toolName = 'edit'
      p.toolArgs = args
    })
    expect((await answer(pre)).answer.kind).toBe('allow')
    // The tool wrote its change into the masked file, then failed.
    writeFileSync(ledger(), readFileSync(ledger(), 'utf8').replace('return "ok"', 'return "paid"'))
    // A stop that leaves the map readable: only the stop keeps its names out.
    writeFileSync(join(root, '.veilio', 'guard.json'), '{ not json')
    const failed = recorded('postToolUseFailure-view', (p) => {
      p.toolName = 'edit'
      p.toolArgs = args
      p.error = 'Failed after writing'
    })
    expect(await copilot.run(failed, 'postToolUseFailure')).toEqual({ kind: 'allow' })
    expect(readFileSync(ledger(), 'utf8')).toBe(original)
  })
})

describe('Copilot: a changed placeholder is never written (034 SC-003, T022v)', () => {
  const placeholder = async () => {
    const name = /__CLS__\d+/.exec((await answer(recorded('postToolUse-view'))).out)?.[0]
    expect(name).toBeDefined()
    return name!
  }
  const before = (toolName: string, toolArgs: unknown) =>
    recorded('preToolUse-view', (p) => {
      p.toolName = toolName
      p.toolArgs = toolArgs
    })
  const changes = [
    ['a zero put in front of its number', (n: string) => n.replace('__CLS__', '__CLS__0')],
    ['a digit added', (n: string) => `${n}9`],
  ] as const
  const tools = [
    [
      'edit',
      (to: string) => ({
        path: join(root, 'src', 'ledger.ts'),
        old_str: 'settle',
        new_str: `settle(): ${to}`,
      }),
    ],
    [
      'create',
      (to: string) => ({ path: join(root, 'src', 'audit.ts'), file_text: `new ${to}()\n` }),
    ],
    [
      'apply_patch',
      (to: string) =>
        `*** Begin Patch\n*** Update File: ${join(root, 'src', 'ledger.ts')}\n@@\n-  settle() { return "ok" }\n+  settle() { return new ${to}() }\n }\n*** End Patch\n`,
    ],
  ] as const

  for (const [tool, args] of tools)
    for (const [how, change] of changes)
      it(`${tool}, ${how}: refused before it runs, and no file changed`, async () => {
        const to = change(await placeholder())
        const ledgerBefore = readFileSync(join(root, 'src', 'ledger.ts'), 'utf8')
        const { answer: a } = await answer(before(tool, args(to)))
        expect(a.kind).toBe('refuse')
        expect(JSON.stringify(a)).toContain(to)
        expect(readFileSync(join(root, 'src', 'ledger.ts'), 'utf8')).toBe(ledgerBefore)
        expect(existsSync(join(root, 'src', 'audit.ts'))).toBe(false)
      })
})

describe('Copilot: a stop raised during a save is raised again by the next process (T022v)', () => {
  it('.veilio/.gitignore a link that leads nowhere: each event that saves fails closed', async () => {
    rmSync(join(root, '.veilio', '.gitignore'), { force: true })
    symlinkSync(join(root, 'elsewhere'), join(root, '.veilio', '.gitignore'))
    // The session start indexed the project and saved its map (T022t): a
    // name it has not seen makes the event save, and nothing is saved.
    const mapNow = () => readFileSync(join(root, '.veilio', 'map.json'), 'utf8')
    const mapBefore = mapNow()
    const added = 'export class HarborUnsavedTally {}\n'
    writeFileSync(join(root, 'src', 'ledger.ts'), `export class ${CANARY} {}\n${added}`)
    const view = recorded('postToolUse-view', (p) => {
      ;(p.toolResult as { textResultForLlm: string }).textResultForLlm += added
    })
    for (let i = 0; i < 2; i++)
      await expect(copilot.run(view)).rejects.toThrow(
        '.veilio/.gitignore does not keep the map out of git'
      )
    expect(existsSync(join(root, 'elsewhere'))).toBe(false)
    expect(mapNow()).toBe(mapBefore)
  })
})

describe('Copilot: parallel events in one batch', () => {
  it('two results at once are both masked, with one placeholder for the same name', async () => {
    // Copilot runs one turn's tools at once, so their hooks run in parallel.
    const view = recorded('postToolUse-view')
    const rg = recorded('postToolUse-rg')
    const [a, b] = await Promise.all([answer(view), answer(rg)])
    expect(a.out).not.toContain(CANARY)
    expect(b.out).not.toContain(CANARY)
    const placeholderIn = (out: string) => /__[A-Z]+__\d+/.exec(out)?.[0]
    const map = JSON.parse(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')).map as Record<
      string,
      string
    >
    const placeholders = Object.keys(map).filter((p) => map[p] === CANARY)
    expect(placeholders).toHaveLength(1)
    expect(placeholderIn(a.out)).toBeDefined()
    expect([placeholderIn(a.out), placeholderIn(b.out)]).toContain(placeholders[0])
  })
})

describe('candidatesIn: what a destroyed credential is looked for as', () => {
  it('finds a value with any character, bare, quoted, after a key, or in a list', async () => {
    const { candidatesIn } = await import('../../src/adapters/copilot.ts')
    const value = 'Tr0ub4dor&3xq'
    for (const text of [
      `connecting with ${value}`,
      `"${value}"`,
      `PASSWORD=${value};`,
      `secret: ${value},`,
      `(${value})`,
    ])
      expect(candidatesIn([text]), text).toContain(value)
  })
})

// Spec 069 T022k/T022l: the live run of 2026-11-25 (Copilot 1.0.105). Each
// bash call is a shell of its own: a `cd` does not hold for the next call,
// and the payload's `cwd` stays the project.
describe("Copilot: the shell's directory (T022l)", () => {
  const bash = (command: string, name = 'preToolUse-bash') =>
    recorded(name, (p) => {
      p.toolArgs = { command, description: 'x' }
    })
  beforeEach(() => {
    mkdirSync(join(root, 'config', 'prod'), { recursive: true })
    writeFileSync(join(root, 'config', 'prod', 'db.yml'), 'host: db.internal\n')
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(
      join(root, '.veilio', 'guard.json'),
      JSON.stringify({ rawOnly: ['config/prod/*.yml'] })
    )
  })

  it('recorded live: after `cd sub`, `pwd` prints the project and a file of sub is not found', () => {
    expect(recorded('preToolUse-bash-cd').toolArgs).toMatchObject({ command: 'cd sub' })
    const pwd = recorded('postToolUse-bash-pwd')
    const printed = (pwd.toolResult as { textResultForLlm: string }).textResultForLlm
    expect(printed.split('\n')[0]).toBe(pwd.cwd)
    const cat = recorded('postToolUse-bash-cat-after-cd')
    expect((cat.toolResult as { textResultForLlm: string }).textResultForLlm).toContain(
      'only-here.txt: No such file or directory'
    )
  })

  it('a cd in one call does not move the next: each call is judged from the project', async () => {
    // The core refuses a cd towards a raw-only folder, in any call.
    expect((await answer(bash('cd config'))).answer.kind).toBe('refuse')
    expect((await answer(bash('cd src'))).answer.kind).toBe('allow')
    await copilot.run(bash('cd src', 'postToolUse-bash'))
    // The next call starts in the project again (recorded above): a short
    // name is read from there, where it is not the raw-only file.
    expect((await answer(bash('cat prod/db.yml'))).answer.kind).toBe('allow')
    expect((await answer(bash('cat config/prod/db.yml'))).answer.kind).toBe('refuse')
  })

  it('CDPATH set: a bare cd that lands in a raw-only folder through it is refused', async () => {
    const saved = process.env.CDPATH
    process.env.CDPATH = join(root, 'config')
    try {
      expect((await answer(bash('cd prod && cat db.yml'))).answer.kind).toBe('refuse')
    } finally {
      if (saved === undefined) delete process.env.CDPATH
      else process.env.CDPATH = saved
    }
  })
})

// Spec 069 T022n: the tools of the census (live/copilot.md, 2026-11-25).
describe('Copilot: tools from the census (T022n)', () => {
  it('task: a subagent is refused before it starts, with the reason', async () => {
    const { answer: a, out } = await answer(recorded('preToolUse-task'))
    expect(a).toMatchObject({ kind: 'refuse' })
    expect(out).toContain('"permissionDecision":"deny"')
    expect(out).toMatch(/subagent runs outside the guarded session/)
  })

  it('search_code_subagent: refused the same way, a placeholder in its query or not', async () => {
    for (const query of ['Find where the total is computed', 'Find __CLS__1 in tests']) {
      const payload = recorded('preToolUse-task', (p) => {
        p.toolName = 'search_code_subagent'
        p.toolArgs = { query, details: 'Search only.', thoroughness: 'normal' }
      })
      const a = (await answer(payload)).answer
      expect(a.kind).toBe('refuse')
      expect(a.kind === 'refuse' && a.reason).toMatch(/subagent runs outside the guarded session/)
    }
  })

  it('list_bash, a tool with no arguments: runs, and its result is withheld', async () => {
    const before = recorded('preToolUse-list_bash')
    expect(before.toolArgs).toEqual({})
    expect((await answer(before)).answer.kind).toBe('allow')
    const after = { ...before, toolResult: { resultType: 'success', textResultForLlm: CANARY } }
    const { answer: a, out } = await answer(after)
    expect(a.kind).toBe('withhold')
    expect(out).not.toContain(CANARY)
  })
})

// T022t: the session start does what the Claude Code plugin's does. No
// recorded run shows a sessionStart answer reaching the person, so what the
// plugin says on screen is kept in the session's state, for `veilio guard
// status` (T025) to read.
describe('Copilot: the session start does what the plugin does (T022t)', () => {
  const start = (session: string) =>
    copilot.run(
      recorded('sessionStart', (p) => (p.sessionId = session)),
      'sessionStart'
    )
  const state = (session: string) => {
    const loaded = loadSession(root, 'copilot', session)
    if (!loaded.ok) throw new Error(loaded.reason)
    return loaded.state
  }

  it('a file changed since the index was built is indexed at session start, within the budget', async () => {
    // The index as an earlier session left it.
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
    await g.load(root, home)
    await g.indexProject(Date.now() + 60_000)
    expect(existsSync(join(root, '.veilio', 'index.json'))).toBe(true)
    const ledger = join(root, 'src', 'ledger.ts')
    writeFileSync(ledger, `${readFileSync(ledger, 'utf8')}export class FreshKettleRegistry {}\n`)
    const began = Date.now()
    expect(await start('s2')).toEqual({ kind: 'allow' })
    expect(Date.now() - began).toBeLessThan(DEADLINE_MS.copilot)
    expect(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')).toContain('FreshKettleRegistry')
  })

  it('a guard stopped at session start leaves its reason in the session state', async () => {
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(join(root, '.veilio', 'map.json'), '{ not json')
    expect(await start('s2')).toEqual({ kind: 'allow' })
    expect(state('s2').stopped).toContain('the map at .veilio/map.json could not be read')
  })

  it('a running guard leaves no stop reason', async () => {
    await start('s2')
    expect(state('s2').stopped).toBeUndefined()
  })

  it('each notice is kept once a session, however many events load it', async () => {
    mkdirSync(join(root, '.veilio'), { recursive: true })
    writeFileSync(join(root, '.veilio', 'guard.json'), JSON.stringify({ mcpRestore: ['x'] }))
    await start('s2')
    const s2 = (p: Record<string, unknown>) => (p.sessionId = 's2')
    await copilot.run(recorded('userPromptTransformed', s2))
    await copilot.run(recorded('postToolUse-view', s2))
    expect(state('s2').notices).toEqual([MCP_IGNORED])
  })
})
