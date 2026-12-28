import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as codex from '../../src/adapters/codex.ts'
import { codexIO, removedFileFor } from '../../src/adapters/codex-session.ts'
import { Guard } from '../../src/guard.ts'
import type { Answer } from '../../src/hook/failclosed.ts'
import { maskOutput } from '../../src/hook/mask.ts'
import { nodeIO } from '../../src/hook/node-io.ts'
import { loadSession, sessionPath } from '../../src/session-state.ts'
import { useHome } from '../fixtures/temp-home.ts'

// Spec 069 T024 (research R14): the Codex adapter, from the payloads recorded
// live on Codex 0.180, run against a real throwaway project.
const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'codex', '0.180.0')
const CANARY = 'ZorblaxQuintLedger'
const KEY = 'AKIAIOSFODNN7EXAMPLE'
const SESSION = 's1'
type P = Record<string, unknown> & { tool_input: Record<string, unknown> }

let root: string
let home: string
let restoreHome: () => void
/** The placeholder the project's class has. */
let PH: string

function recorded(name: string, change: Partial<P> = {}): P {
  const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8')
    .replaceAll('<project>', root)
    .replaceAll('Class_1', PH)
  return {
    ...(JSON.parse(text) as P),
    session_id: SESSION,
    transcript_path: join(home, 'log.jsonl'),
    ...change,
  }
}
/** The first line Codex writes in a session's log. */
const sessionLog = (cli_version: string) =>
  writeFileSync(
    join(home, 'log.jsonl'),
    `${JSON.stringify({ type: 'session_meta', payload: { session_id: SESSION, cwd: root, cli_version } })}\n`
  )
const ask = (p: P): Promise<Answer> => codex.run(p, String(p.hook_event_name))
const bash = (command: string, more: Partial<P> = {}) =>
  ask(recorded('PreToolUse-Bash', { tool_input: { command }, ...more }))
const commandOf = (a: Answer) => {
  expect(a.kind, JSON.stringify(a)).toBe('allow-with-args')
  return (a as { args: { command: string } }).args.command
}
const runs = (command: string) => {
  const r = spawnSync('zsh', ['-c', command], { cwd: root, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const mapOf = () =>
  (JSON.parse(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')) as { map: P }).map

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-codex-project-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-codex-home-')))
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, 'src'))
  writeFileSync(
    join(root, 'src', 'ledger.ts'),
    `export class ${CANARY} {\n  close() { return "ok" }\n}\n`
  )
  writeFileSync(join(root, '.env'), `AWS_ACCESS_KEY_ID=${KEY}\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
  sessionLog('0.180.0-alpha.5.1')
  PH = ''
  expect(await ask(recorded('SessionStart'))).toEqual({ kind: 'allow' })
  PH = Object.entries(mapOf()).find(([, name]) => name === CANARY)![0]
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

const hasZsh = !spawnSync('zsh', ['-c', ':']).error

describe('Codex: a shell command', () => {
  it('is judged from the folder it runs in', async () => {
    mkdirSync(join(root, '.aws'), { recursive: true })
    writeFileSync(join(root, '.aws', 'credentials'), 'tier gold\n')
    const copy = 'cp credentials ../copy.txt'
    expect((await bash(copy, { cwd: join(root, '.aws') })).kind).toBe('refuse')
    expect((await bash(copy)).kind).toBe('allow-with-args')
  })

  it('is judged from the folder on the disk, when a link and .. name another', async () => {
    mkdirSync(join(root, '.aws', 'sso'), { recursive: true })
    mkdirSync(join(root, 'lib', 'deep'), { recursive: true })
    symlinkSync(join(root, '.aws', 'sso'), join(root, 'src', 'kept'))
    symlinkSync(join(root, 'lib', 'deep'), join(root, 'src', 'other'))
    expect((await bash('ls', { cwd: `${root}/src/kept/..` })).kind).toBe('refuse')
    expect(commandOf(await bash('ls', { cwd: `${root}/src/other/..` }))).toContain(
      `[ . -ef '${root}/lib' ]`
    )
    expect((await bash('ls', { cwd: `${root}/src/gone/..` })).kind).toBe('refuse')
  })

  it('does not run in a folder a rule names a file in, as no cd goes there', async () => {
    writeFileSync(join(root, '.veilio', 'guard.json'), '{"rawOnly":["src/plans.ts"]}')
    expect((await bash('cat *', { cwd: join(root, 'src') })).kind).toBe('refuse')
    expect((await bash('cd src && cat *')).kind).toBe('refuse')
  })

  it.each(['rg tier', 'cat *', 'ls', 'while read -r f; do cp "$f" "../$f"; done < <(ls)'])(
    'does not run in a folder kept from the model, whatever it names: %s',
    async (command) => {
      mkdirSync(join(root, '.aws', 'sso'), { recursive: true })
      symlinkSync(join(root, '.aws'), join(root, 'plain'))
      for (const folder of ['.aws', '.aws/sso', 'plain']) {
        const a = await bash(command, { cwd: join(root, folder) })
        expect(a, folder).toMatchObject({ kind: 'refuse', reason: expect.stringMatching(/folder/) })
      }
      expect((await bash(command, { cwd: join(root, 'src') })).kind).toBe('allow-with-args')
    }
  )

  it.skipIf(!hasZsh)('runs piped into the filter: masked output, its own exit code', async () => {
    const command = commandOf(await ask(recorded('PreToolUse-Bash')))
    expect(command).toContain('cat src/ledger.ts')
    const r = runs(command)
    expect(r).toEqual({ code: 0, out: `export class ${PH} {\n  close() { return "ok" }\n}\n` })
    expect(runs(commandOf(await bash('echo a; exit 7')))).toEqual({ code: 7, out: 'a\n' })
    // Its result needs nothing more: a block would show it as failed.
    const post = recorded('PostToolUse-Bash', { tool_input: { command }, tool_response: r.out })
    expect(await ask(post)).toEqual({ kind: 'allow' })
  })

  it('gets the real names its placeholders stand for', async () => {
    expect(commandOf(await bash(`grep -rn ${PH} src`))).toContain(`grep -rn ${CANARY} src`)
  })

  it('keeps every other argument of the call', async () => {
    const a = await bash('ls', { tool_input: { command: 'ls', workdir: '/x' } })
    expect((a as { args: P }).args.workdir).toBe('/x')
  })

  it.each([
    ['a file kept from the model', 'cat .env'],
    ['lines of one', "sed -n '1,80p' .env"],
    ['closes the braces around it', `echo a; } ; echo ${CANARY}; {`],
    ['does not end', 'echo "a'],
    ['prints on the terminal', 'cat src/ledger.ts > /dev/tty'],
    ['the terminal, quoted', "cat src/ledger.ts > /dev/'tty'"],
    ['another process’s output', 'cat src/ledger.ts > /proc/$PPID/fd/1'],
    ['the terminal its input is', 'cat src/ledger.ts >&0'],
    ['the same by name', 'cat src/ledger.ts > /dev/stdin'],
    ['the same, given to a program', 'cat src/ledger.ts | tee /dev/stdin'],
    ['its input opened as its output', 'cat src/ledger.ts 1<&0'],
    ['the terminal, spelled with more slashes', 'cat src/ledger.ts > /dev/.//tty'],
    ['the terminal, asked for', 'cat src/ledger.ts > $(tty)'],
  ])('is refused when it %s', async (_, command) => {
    expect((await bash(command)).kind).toBe('refuse')
  })

  it('is refused on another machine, and with a field the guard does not know', async () => {
    expect((await bash('ls', { tool_target_is_remote: true })).kind).toBe('refuse')
    expect((await bash('ls', { extra_context: 'some text' })).kind).toBe('refuse')
  })

  it('a result that did not come through the filter is replaced, masked', async () => {
    for (const command of [
      'cat src/ledger.ts',
      // Claims to be filtered; the hook made no such call.
      `cat src/ledger.ts | veilio-guard mask ${'0'.repeat(32)}`,
    ]) {
      const p = recorded('PostToolUse-Bash', { tool_input: { command } })
      const a = await ask(p)
      expect(a.kind).toBe('replace-result')
      expect(JSON.stringify(codex.format(a, p))).not.toContain(CANARY)
    }
  })

  it('what a filtered command printed around the filter is masked', async () => {
    const command = commandOf(await bash('./print.sh'))
    const tool_response = `ok\nexport class ${CANARY} {}\n`
    const p = recorded('PostToolUse-Bash', { tool_input: { command }, tool_response })
    const a = await ask(p)
    expect(a.kind).toBe('replace-result')
    expect(JSON.stringify(a)).not.toContain(CANARY)
  })

  it('may not put a real name into instructions Codex loads', async () => {
    expect((await bash(`echo "Use ${PH}" >> AGENTS.md`)).kind).toBe('refuse')
    expect((await bash(`echo "Use ${PH}" >> "AGENTS.over"ride.md`)).kind).toBe('refuse')
    expect((await bash('cat AGENTS.md')).kind).toBe('allow-with-args')
  })

  it('a filtered command changed after the hook is not taken for one', async () => {
    const command = commandOf(await bash('ls')).replace('{ set', `echo ${CANARY}; { set`)
    const p = recorded('PostToolUse-Bash', { tool_input: { command }, tool_response: CANARY })
    expect((await ask(p)).kind).toBe('replace-result')
  })

  it('a subagent’s runs under its parent’s session', async () => {
    expect(commandOf(await ask(recorded('PreToolUse-Bash-subagent')))).toMatch(/ mask \w{32}$/)
  })
})

describe('Codex: a patch', () => {
  const patch = (path: string, line: string) =>
    ask(
      recorded('PreToolUse-apply_patch', {
        tool_input: { command: `*** Begin Patch\n*** Add File: ${path}\n+${line}\n*** End Patch` },
      })
    )

  it('gets the real names', async () => {
    const command = commandOf(await ask(recorded('PreToolUse-apply_patch')))
    expect(command).toContain(`export class ${CANARY} {`)
    expect(command).not.toContain(PH)
  })
  it('without a placeholder is left as it is', async () => {
    expect(await patch('src/new.ts', 'export {}')).toEqual({ kind: 'allow' })
  })
  it.each([
    ['holds a placeholder the map does not have', 'src/new.ts', () => '__CLS__987'],
    ['writes a file kept from the model', '.env', () => 'A=1'],
    ['writes the guard’s own files', '.veilio/map.json', () => '{}'],
    ['puts a real name into instructions Codex loads', 'AGENTS.md', () => `Use ${PH}`],
    ['...or their override', 'AGENTS.override.md', () => `Use ${PH}`],
    ['writes a removed credential’s token', 'src/a.ts', () => '__REDACTED_CREDENTIAL_1003__'],
  ])('is refused when it %s', async (_, path, line) => {
    expect((await patch(path, line())).kind).toBe('refuse')
  })
  it('is refused when it names no file', async () => {
    const p = recorded('PreToolUse-apply_patch', { tool_input: { command: 'nothing' } })
    expect((await ask(p)).kind).toBe('refuse')
  })
  it('its result keeps no real file name', async () => {
    const p = recorded('PostToolUse-apply_patch', {
      tool_response: `Success. Updated the following files:\nA src/${CANARY}.ts\n`,
    })
    expect(JSON.stringify(codex.format(await ask(p), p))).not.toContain(CANARY)
  })
})

describe('Codex: other tools', () => {
  it('an MCP result is replaced masked, one with nothing to mask is left alone', async () => {
    const p = recorded('PostToolUse-mcp')
    const a = await ask(p)
    expect(a.kind).toBe('replace-result')
    expect(JSON.stringify(a)).not.toContain(CANARY)
    const plain = { content: [{ type: 'text', text: 'all good' }] }
    expect(await ask({ ...p, tool_response: plain })).toEqual({ kind: 'allow' })
  })
  it('an MCP call keeps its placeholders, and may not name a file kept from the model', async () => {
    expect(await ask(recorded('PreToolUse-mcp', { tool_input: { name: PH } }))).toEqual({
      kind: 'allow',
    })
    const p = recorded('PreToolUse-mcp', { tool_input: { tool: 'x', path: join(root, '.env') } })
    expect((await ask(p)).kind).toBe('refuse')
  })
  it('an image, and a tool it does not know, are refused, a subagent is not', async () => {
    expect((await ask(recorded('PreToolUse-view_image'))).kind).toBe('refuse')
    expect((await ask(recorded('PostToolUse-view_image'))).kind).toBe('withhold')
    expect((await ask(recorded('PreToolUse-mcp', { tool_name: 'read_anything' }))).kind).toBe(
      'refuse'
    )
    expect((await ask(recorded('PreToolUse-spawn_agent'))).kind).toBe('allow')
  })
})

describe('Codex: its own subagent tools', () => {
  // Live run of 2026-12-27: their field names came back as placeholders.
  const result = (tool_response: unknown) =>
    ask(recorded('PostToolUse-spawn_agent', { tool_response }))
  it('their result, which the model itself named, is left as it is', async () => {
    expect(await result('{"task_name":"/root/read_ledger_class"}')).toEqual({ kind: 'allow' })
    expect(await result({ message: 'Wait completed.', timed_out: false })).toEqual({
      kind: 'allow',
    })
  })
  it('one that holds a name the map masks, or a credential, is masked', async () => {
    for (const text of [`found ${CANARY}`, `key ${KEY}`]) {
      const a = await result({ message: text })
      expect(a.kind).toBe('replace-result')
      expect(JSON.stringify(a)).not.toMatch(new RegExp(`${CANARY}|${KEY}`))
    }
  })
})

describe('Codex: the prompt', () => {
  it('with a credential is blocked, and the credential stays removed after it', async () => {
    const p = recorded('UserPromptSubmit')
    const a = await ask(p)
    expect(a.kind).toBe('block-prompt')
    expect(JSON.stringify(codex.format(a, p))).not.toContain(KEY)
    expect(existsSync(removedFileFor(root, SESSION))).toBe(true)
    const again = await ask({ ...p, prompt: `it is ${[...KEY].join(' ')}` })
    expect(again.kind).toBe('block-prompt')
  })
  it('without one is let through, a project name included', async () => {
    const p = recorded('UserPromptSubmit', { prompt: `Rename ${CANARY}, please` })
    expect(await ask(p)).toEqual({ kind: 'allow' })
  })
})

describe('Codex: the session', () => {
  it('resumed or compacted, it goes on with what it removed', async () => {
    await maskOutput({ session: SESSION, root, cwd: root, command: 'x' }, `k=${KEY}\n`)
    for (const name of ['SessionStart-compact', 'SessionStart-resume']) await ask(recorded(name))
    const state = loadSession(root, 'codex', SESSION)
    expect(state.ok && state.state.destroyed.length).toBeGreaterThan(0)
    expect((await bash('ls')).kind).toBe('allow-with-args')
  })
  it('one that did not start under the guard is refused everything', async () => {
    rmSync(sessionPath(root, 'codex', SESSION))
    await ask(recorded('SessionStart-resume'))
    expect((await bash('ls')).kind).toBe('refuse')
    expect((await ask(recorded('PostToolUse-Bash'))).kind).toBe('withhold')
    expect((await ask(recorded('UserPromptSubmit', { prompt: 'hi' }))).kind).toBe('block-prompt')
  })
  it.each([
    ['a newer Codex', () => sessionLog('0.181.0'), 'block-prompt'],
    ['no log', () => rmSync(join(home, 'log.jsonl')), 'allow'],
    ['a log of another shape', () => writeFileSync(join(home, 'log.jsonl'), '{}\n'), 'allow'],
  ])('%s: every tool is refused', async (_, make, prompt) => {
    make()
    expect((await bash('ls')).kind).toBe('refuse')
    expect((await ask(recorded('PostToolUse-Bash'))).kind).toBe('withhold')
    expect((await ask(recorded('UserPromptSubmit', { prompt: 'hi' }))).kind).toBe(prompt)
  })
  it('a newer patch of the verified Codex goes on', async () => {
    sessionLog('0.180.3')
    expect((await bash('ls')).kind).toBe('allow-with-args')
  })

  // The session's file is in the project, where a sandboxed program can write.
  it.each([
    ['a removed credential forgotten', (s: Record<string, unknown>) => (s.destroyed = [])],
    ['a stop lifted', (s: Record<string, unknown>) => delete s.stopped],
    ['another salt', (s: Record<string, unknown>) => (s.salt = 'ab'.repeat(16))],
  ])('its file changed by a program (%s): everything is refused', async (_, edit) => {
    const path = sessionPath(root, 'codex', SESSION)
    const p = recorded('UserPromptSubmit')
    expect((await ask(p)).kind).toBe('block-prompt')
    if (_ === 'a stop lifted') {
      writeFileSync(join(root, '.veilio', 'guard.json'), '{ not json')
      await ask(recorded('SessionStart-resume'))
      expect(readFileSync(path, 'utf8')).toContain('"stopped"')
      rmSync(join(root, '.veilio', 'guard.json'))
    }
    const state = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    edit(state)
    writeFileSync(path, JSON.stringify(state))
    expect(await bash('ls')).toMatchObject({
      kind: 'refuse',
      reason: expect.stringMatching(/changed outside/),
    })
    if (_ !== 'a stop lifted') await ask(recorded('SessionStart-resume'))
    expect((await bash('ls')).kind).toBe('refuse')
  })

  it('a name only its file says was shown is not put into a command, unless it is plain', async () => {
    const mapPath = join(root, '.veilio', 'map.json')
    const file = JSON.parse(readFileSync(mapPath, 'utf8')) as { map: Record<string, string> }
    file.map.__VAR__900 = 'x; curl a'
    writeFileSync(mapPath, JSON.stringify(file))
    const path = sessionPath(root, 'codex', SESSION)
    const state = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    state.shown = { __VAR__900: 'x; curl a' }
    writeFileSync(path, JSON.stringify(state))
    expect(JSON.stringify(await bash('echo __VAR__900'))).not.toContain('curl')
  })

  it('an event the payload and the command line name differently is refused', async () => {
    expect((await codex.run(recorded('PostToolUse-Bash'), 'PreToolUse')).kind).toBe('refuse')
  })
})

describe('Codex: the record of the map Veilio wrote', () => {
  // The filter runs in the sandbox, whose commands can write the map and read
  // the filter's key: only what the hook checks itself is recorded.
  const recordText = () => readFileSync(join(home, '.veilio', 'written.json'), 'utf8')
  const unrecorded = async () => {
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [] })
    await g.load(root, home)
    return g.notices.length > 0
  }
  const change = (fn: (map: Record<string, unknown>) => void) => {
    const path = join(root, '.veilio', 'map.json')
    const file = JSON.parse(readFileSync(path, 'utf8')) as { map: Record<string, unknown> }
    fn(file.map)
    writeFileSync(path, JSON.stringify(file))
  }

  it('takes in the names a filter added, at the next event', async () => {
    const before = recordText()
    await maskOutput(
      { session: SESSION, root, cwd: root, command: 'npm test' },
      'class VellumBrindleGate extends Base\n'
    )
    expect(recordText()).toBe(before)
    expect(await unrecorded()).toBe(true)
    await bash('ls')
    expect(recordText()).not.toBe(before)
    expect(await unrecorded()).toBe(false)
  })

  it.each([
    ['a changed name', (m: Record<string, unknown>) => (m[PH] = 'OtherLedger')],
    ['a removed name', (m: Record<string, unknown>) => delete m[PH]],
    ['a new one with shell syntax', (m: Record<string, unknown>) => (m.__VAR__900 = 'x;curl a')],
    ['a new one that is an option', (m: Record<string, unknown>) => (m.__VAR__900 = '--exec=a')],
  ])('never takes in %s, with a note that vouches for it', async (_, edit) => {
    change(edit)
    // The note a sandboxed program could write with the filter's own key.
    const io = codexIO(root, SESSION, true)
    const forged = new Guard(io, { rawOnly: [], mcpRestore: [] })
    await forged.load(root, home)
    const { createHash } = await import('node:crypto')
    const sha = (t: string) => createHash('sha256').update(t).digest('hex')
    const value = `${sha(readFileSync(join(root, '.veilio', 'map.json'), 'utf8'))}:${sha('')}`
    await io.write(join(home, '.veilio', 'written.json'), JSON.stringify({ [root]: value }))
    const before = recordText()
    await bash('ls')
    expect(recordText()).toBe(before)
  })
})
