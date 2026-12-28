import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEADLINE_MS } from '@veilio-inc/guard'
import type { Io } from '../src/commands.js'
import { runGuardInstall, runGuardUninstall, type GuardDeps } from '../src/guard-install.js'
import { runGuardStatus } from '../src/guard-status.js'

// Spec 069 T025, T026: the guard's hooks in Codex's own hooks file, and what
// `veilio guard status` says of a project's sessions. Codex itself is a fake.
let home: string
let cwd: string
let out: string[]
let err: string[]

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-codex-home-')))
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-codex-project-')))
  mkdirSync(join(cwd, '.git'))
  out = []
  err = []
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(cwd, { recursive: true, force: true })
})

const io = (): Io => ({
  cwd,
  home,
  stdin: async () => '',
  stdinBytes: async function* () {},
  stdout: (t) => void out.push(t),
  stderr: (t) => void err.push(t),
})
const all = () => [...out, ...err].join('')
const file = () => join(home, '.codex', 'hooks.json')

function deps(over: Partial<GuardDeps> & { version?: string; onPath?: boolean } = {}): GuardDeps {
  return {
    run: async (cmd) => {
      if (cmd === '/usr/bin/env') return { code: 0, stdout: 'v24.11.0\n', stderr: '' }
      if (over.onPath === false && cmd === 'codex') throw new Error('spawn codex ENOENT')
      return { code: 0, stdout: `codex-cli ${over.version ?? '0.180.0-alpha.5.1'}\n`, stderr: '' }
    },
    buildIndex: async (root) => ({ root, state: 'complete', files: 3, stopped: null, saved: true }),
    hookProgram: () => "/opt/it's veilio/dist/hook/main.js",
    node: { exec: '/usr/bin/env', args: ['node'] },
    platform: 'darwin',
    ...over,
  }
}
const install = (d = deps(), acceptUnverified = false) =>
  runGuardInstall({ agent: 'codex', acceptUnverified }, io(), d)
const uninstall = (d = deps()) => runGuardUninstall({ agent: 'codex' }, io(), d)
type Group = { matcher?: string; hooks: { command: string; timeout?: number }[] }
const hooks = () =>
  (JSON.parse(readFileSync(file(), 'utf8')) as { hooks: Record<string, Group[]> }).hooks
const mine = { matcher: '^Bash$', hooks: [{ type: 'command', command: 'my-hook PreToolUse' }] }

describe('veilio guard install --agent codex', () => {
  it('adds one hook to each event, and says that it must be trusted', async () => {
    expect(await install()).toBe(0)
    expect(Object.keys(hooks())).toEqual([
      'SessionStart',
      'UserPromptSubmit',
      'PreToolUse',
      'PostToolUse',
    ])
    for (const [event, groups] of Object.entries(hooks())) {
      expect(groups).toHaveLength(1)
      expect(groups[0]!.matcher).toBeUndefined()
      expect(groups[0]!.hooks[0]!.command).toContain(`'codex' '${event}'`)
      expect(groups[0]!.hooks[0]!.timeout! * 1000).toBeGreaterThanOrEqual(DEADLINE_MS.codex * 5)
    }
    expect(all()).toMatch(/\/hooks, and trust/)
    expect(all()).toMatch(/names you type in a prompt reach the model/)
    expect(lstatSync(file()).mode & 0o077).toBe(0)
  })

  it('a guard that cannot start stops Codex: exit 2 with a reason, in any shell', async () => {
    // The program's path does not exist, so Node fails to start it.
    await install()
    for (const event of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse'])
      for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh']) {
        if (!existsSync(shell)) continue
        const r = spawnSync(shell, ['-c', hooks()[event]![0]!.hooks[0]!.command], {
          encoding: 'utf8',
          input: '{}',
        })
        expect(r.status, `${shell} ${event}`).toBe(2)
        expect(r.stderr).toContain('The Veilio guard could not run')
      }
  })

  it('keeps the hooks and settings already there, and installing again changes nothing', async () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(
      file(),
      JSON.stringify({ description: 'mine', hooks: { PreToolUse: [mine], Stop: [mine] } })
    )
    await install()
    const first = readFileSync(file(), 'utf8')
    expect(JSON.parse(first)).toMatchObject({ description: 'mine' })
    expect(hooks().PreToolUse).toHaveLength(2)
    expect(hooks().PreToolUse![0]).toEqual(mine)
    expect(hooks().Stop).toEqual([mine])
    // Moved, as after an upgrade of Node: replaced, not added beside.
    await install(deps({ hookProgram: () => '/elsewhere/dist/hook/main.js' }))
    expect(hooks().PreToolUse).toHaveLength(2)
    await install()
    expect(readFileSync(file(), 'utf8')).toBe(first)
  })

  it('writes through a link, which stays one', async () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, 'dotfiles.json'), '{}')
    symlinkSync(join(home, 'dotfiles.json'), file())
    expect(await install()).toBe(0)
    expect(lstatSync(file()).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(home, 'dotfiles.json'), 'utf8')).toContain('PreToolUse')
  })

  it.each(['{ not json', '[]', '{"hooks":[]}', '{"hooks":{"PreToolUse":{}}}'])(
    'a hooks file it cannot read (%s) is left as it is, by uninstall too',
    async (text) => {
      mkdirSync(join(home, '.codex'))
      writeFileSync(file(), text)
      expect(await install()).toBe(1)
      expect(await uninstall()).toBe(1)
      expect(readFileSync(file(), 'utf8')).toBe(text)
    }
  )

  it.each([
    ['an older Codex', deps({ version: '0.179.4' }), /older than/],
    ['a newer Codex', deps({ version: '0.181.0' }), /newer than/],
    ['Windows', deps({ platform: 'win32' }), /Windows/],
    ['a CLI in the npx cache', deps({ hookProgram: () => '/x/_npx/1/hook/main.js' }), /one-off/],
    ['a relative CODEX_HOME', deps({ codexHome: 'codex' }), /absolute/],
    [
      'a project where the guard is stopped',
      deps({
        buildIndex: async (root) => ({
          root,
          state: 'stopped',
          files: 0,
          stopped: 'the map is committed',
          saved: false,
        }),
      }),
      /the map is committed/,
    ],
  ])('%s is refused, and nothing is written', async (_, d, why) => {
    expect(await install(d, true)).toBe(1)
    expect(err.join('')).toMatch(why)
    expect(existsSync(join(home, '.codex'))).toBe(false)
  })

  it('finds the Codex inside the ChatGPT app when none is on PATH', async () => {
    expect(await install(deps({ onPath: false }))).toBe(0)
  })

  it('uses CODEX_HOME', async () => {
    const d = deps({ codexHome: join(home, 'elsewhere') })
    expect(await install(d)).toBe(0)
    expect(existsSync(join(home, 'elsewhere', 'hooks.json'))).toBe(true)
    expect(existsSync(file())).toBe(false)
  })
})

describe('veilio guard uninstall --agent codex', () => {
  it('removes its own hooks only', async () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(file(), JSON.stringify({ hooks: { PreToolUse: [mine] } }))
    await install()
    expect(await uninstall()).toBe(0)
    expect(hooks()).toEqual({ PreToolUse: [mine] })
  })
  it('removes a file only it wrote, and says when there is nothing', async () => {
    await install()
    expect(await uninstall()).toBe(0)
    expect(existsSync(file())).toBe(false)
    expect(await uninstall()).toBe(0)
    expect(all()).toMatch(/not installed for Codex/)
  })
})

describe('veilio guard status', () => {
  const NOW = Date.now()
  const log = (session: string, folder: string, ageHours = 0) => {
    const d = new Date(NOW - ageHours * 3600_000)
    const two = (n: number) => String(n).padStart(2, '0')
    const dir = join(
      home,
      '.codex',
      'sessions',
      `${d.getFullYear()}`,
      two(d.getMonth() + 1),
      two(d.getDate())
    )
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `rollout-${session}.jsonl`)
    const payload = { session_id: session, id: session, cwd: folder, cli_version: '0.180.0' }
    writeFileSync(path, `${JSON.stringify({ type: 'session_meta', payload })}\n`)
    utimesSync(path, d, d)
  }
  const state = (agent: string, session: string, more = {}) => {
    mkdirSync(join(cwd, '.veilio', 'sessions'), { recursive: true, mode: 0o700 })
    writeFileSync(
      join(cwd, '.veilio', 'sessions', `${agent}-${session}.json`),
      JSON.stringify({
        version: 1,
        agent,
        session,
        started: NOW,
        salt: 'ab'.repeat(16),
        destroyed: [],
        minted: [],
        indexed: {},
        ...more,
      }),
      { mode: 0o600 }
    )
  }
  const status = () => {
    out = []
    expect(runGuardStatus(io(), deps(), NOW)).toBe(0)
    return out.join('')
  }

  it('nothing installed, no session', () => {
    expect(status()).toMatch(/Copilot: not installed\nCodex: not installed\nNo Copilot or Codex/)
  })

  it('a Codex session the guard has nothing of is named, with what to do', async () => {
    log('one', cwd)
    expect(status()).toMatch(/NOT guarded[^]*guard install --agent codex/)
    await install()
    expect(status()).toMatch(/Codex: installed[^]*NOT guarded[^]*\/hooks/)
    state('codex', 'one')
    expect(status()).toMatch(/Codex: guarded/)
    expect(status()).not.toMatch(/NOT guarded/)
  })

  it('sessions of another project, or older than a day, are not named', () => {
    log('one', join(home, 'other'))
    log('two', `${cwd}-other`)
    log('three', cwd, 30)
    expect(status()).toMatch(/No Copilot or Codex session/)
  })

  it('why the guard stopped, and what it had to say, with no control characters', () => {
    state('copilot', 'a', { stopped: 'Copilot 9.0.0 is newer\u001b[2J' })
    state('codex', 'b', { notices: ['the map was changed'] })
    const text = status()
    expect(text).toMatch(/Copilot: the guard stopped and refused everything: Copilot 9\.0\.0/)
    expect(text).toMatch(/Codex: guarded; the map was changed/)
    expect(text).not.toContain('\u001b')
  })
})
