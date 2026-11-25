import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEADLINE_MS } from '@veilio-inc/guard'
import { parseArgs } from '../src/args.js'
import { runGuardInstall, runGuardUninstall, type GuardDeps } from '../src/guard-install.js'
import type { Io } from '../src/commands.js'

// Spec 069 T019: `veilio guard install|uninstall --agent copilot`. Copilot
// installs a plugin from a local folder (`copilot plugin install <folder>`,
// the founder's choice, 2026-11-05); the hooks run the guard's hook program
// directly, with no shell. Every run of `copilot` here is a fake: the real
// Copilot set-up is never touched.

let home: string
let cwd: string
let out: string[]
let err: string[]
let calls: string[][]
let built: string[]

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-guard-home-')))
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-guard-project-')))
  out = []
  err = []
  calls = []
  built = []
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

function deps(
  over: Partial<{
    version: string
    install: number
    uninstall: number
    missing: boolean
    stopped: string
    program: string
    node: string
    killed: boolean
    saved: boolean
  }> = {}
): GuardDeps {
  return {
    run: async (cmd, args) => {
      calls.push([cmd, ...args])
      if (over.missing) throw Object.assign(new Error('spawn copilot ENOENT'), { code: 'ENOENT' })
      if (cmd === '/usr/bin/env')
        return { code: 0, stdout: `${over.node ?? 'v24.11.0'}\n`, stderr: '' }
      if (over.killed && args[0] === 'plugin')
        return { code: 1, stdout: '', stderr: 'killed by SIGTERM' }
      if (args[0] === '--version')
        return { code: 0, stdout: `GitHub Copilot CLI ${over.version ?? '1.0.105'}.\n`, stderr: '' }
      if (args[0] === 'plugin' && args[1] === 'install')
        return { code: over.install ?? 0, stdout: '', stderr: over.install ? 'install failed' : '' }
      if (args[0] === 'plugin' && args[1] === 'uninstall')
        return { code: over.uninstall ?? 0, stdout: '', stderr: '' }
      return { code: 1, stdout: '', stderr: 'unexpected' }
    },
    buildIndex: async (dir) => {
      built.push(dir)
      return over.stopped
        ? { root: dir, state: 'stopped', files: 0, stopped: over.stopped, saved: false }
        : { root: dir, state: 'complete', files: 12, stopped: null, saved: over.saved ?? true }
    },
    hookProgram: () => '/opt/veilio/guard/dist/hook/main.js',
    node: { exec: '/usr/bin/env', args: ['node'] },
    ...(over.program ? { hookProgram: () => over.program! } : {}),
  }
}

const pluginDir = () => join(home, '.veilio', 'agents', 'copilot', 'veilio-guard')
const all = () => [...out, ...err].join('')

describe('veilio guard install --agent copilot', () => {
  it('builds the index, writes the plugin, installs it with copilot, and says what it covers', async () => {
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      0
    )
    expect(built).toEqual([cwd])
    const plugin = JSON.parse(readFileSync(join(pluginDir(), 'plugin.json'), 'utf8'))
    expect(plugin).toMatchObject({ name: 'veilio-guard', hooks: 'hooks.json' })
    const hooks = JSON.parse(readFileSync(join(pluginDir(), 'hooks.json'), 'utf8'))
    expect(hooks.version).toBe(1)
    expect(Object.keys(hooks.hooks).sort()).toEqual([
      'agentStop',
      'postToolUse',
      'postToolUseFailure',
      'preToolUse',
      'sessionEnd',
      'sessionStart',
      'userPromptTransformed',
    ])
    for (const [event, entries] of Object.entries(hooks.hooks) as [string, unknown[]][])
      expect(entries, event).toEqual([
        {
          type: 'command',
          exec: '/usr/bin/env',
          // Each hook names its own event: the guard takes the moment from
          // it, not from the payload's shape (T022z2).
          args: ['node', '/opt/veilio/guard/dist/hook/main.js', 'copilot', event],
          timeoutSec: 30,
        },
      ])
    expect(calls).toEqual([
      ['copilot', '--version'],
      ['/usr/bin/env', 'node', '--version'],
      ['copilot', 'plugin', 'install', pluginDir()],
    ])
    // The coverage statement: what holds, and what does not.
    expect(all()).toMatch(/12 files indexed/)
    expect(all()).toMatch(/fails open|let the raw result through/i)
    expect(all()).toMatch(/placeholders on disk/i)
    expect(all()).toMatch(/fails: its error text reaches the model unmasked/)
  })

  it('a newer Copilot than the verified one is refused, and nothing is written', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ version: '1.1.0' })
      )
    ).toBe(1)
    expect(all()).toMatch(/1\.1\.0.*1\.0\.105|--accept-unverified/)
    expect(existsSync(pluginDir())).toBe(false)
    expect(calls).toEqual([['copilot', '--version']])
  })

  it('--accept-unverified installs anyway, and says what may not hold', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: true },
        io(),
        deps({ version: '1.1.0' })
      )
    ).toBe(0)
    expect(existsSync(join(pluginDir(), 'hooks.json'))).toBe(true)
    expect(all()).toMatch(/not verified|may not hold/i)
  })

  it('Copilot not found: nothing is written', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ missing: true })
      )
    ).toBe(1)
    expect(all()).toMatch(/copilot.*not found|could not run copilot/i)
    expect(existsSync(pluginDir())).toBe(false)
  })

  it('a project where the guard is stopped (a committed map): refused before anything is installed', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ stopped: '.veilio/map.json is tracked by git' })
      )
    ).toBe(1)
    expect(all()).toMatch(/tracked by git/)
    expect(existsSync(pluginDir())).toBe(false)
    expect(calls.some((c) => c[1] === 'plugin')).toBe(false)
  })

  it('copilot plugin install fails: the folder it was given is removed again', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ install: 1 })
      )
    ).toBe(1)
    expect(all()).toMatch(/install failed/)
    expect(existsSync(pluginDir())).toBe(false)
  })

  it('a CLI run from the npx cache is refused: the cache may be cleared under the hooks', async () => {
    const program = '/Users/x/.npm/_npx/1a2b/node_modules/@veilio-inc/guard/dist/hook/main.js'
    expect(
      await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps({ program }))
    ).toBe(1)
    expect(all()).toMatch(/npx/)
    expect(existsSync(pluginDir())).toBe(false)
    expect(calls.some((c) => c[1] === 'plugin')).toBe(false)
  })

  it('the Node the hooks will start is older than 24: refused, nothing written', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ node: 'v20.19.0' })
      )
    ).toBe(1)
    expect(all()).toMatch(/v20\.19\.0.*24|24.*v20\.19\.0/)
    expect(existsSync(pluginDir())).toBe(false)
  })

  it('installing again replaces the earlier install: uninstall first, then install', async () => {
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    calls = []
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      0
    )
    expect(calls.filter((c) => c[1] === 'plugin')).toEqual([
      ['copilot', 'plugin', 'uninstall', 'veilio-guard'],
      ['copilot', 'plugin', 'install', pluginDir()],
    ])
  })

  it('an index that was not saved: installed, and the reader is told the hooks will be slower', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ saved: false })
      )
    ).toBe(0)
    expect(all()).toMatch(/not saved|slower/i)
  })

  // T022y4 (security audit): hooks.json names the program every hook runs, so
  // only the user may write it, whatever the umask and whatever was there.
  it.skipIf(process.platform === 'win32')(
    'the plugin folder and its two files are owner-only, on a first install and over a looser folder left behind',
    async () => {
      const modes = () =>
        [pluginDir(), join(pluginDir(), 'plugin.json'), join(pluginDir(), 'hooks.json')].map((f) =>
          (statSync(f).mode & 0o777).toString(8)
        )
      const umask = process.umask(0o002)
      try {
        await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
        expect(modes()).toEqual(['700', '600', '600'])
        // A looser folder left behind (no plugin.json, so nothing is uninstalled first).
        chmodSync(pluginDir(), 0o775)
        rmSync(join(pluginDir(), 'plugin.json'))
        chmodSync(join(pluginDir(), 'hooks.json'), 0o664)
        await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
        expect(modes()).toEqual(['700', '600', '600'])
      } finally {
        process.umask(umask)
      }
    }
  )

  it('an agent the guard has no adapter for is refused', async () => {
    expect(await runGuardInstall({ agent: 'notepad', acceptUnverified: false }, io(), deps())).toBe(
      2
    )
    expect(all()).toMatch(/copilot/)
    expect(calls).toEqual([])
  })
})

describe('the time limit the install gives each hook', () => {
  it('is well above the deadline the guard answers within, so only a hung hook reaches it', async () => {
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    const hooks = JSON.parse(readFileSync(join(pluginDir(), 'hooks.json'), 'utf8'))
    for (const entries of Object.values(hooks.hooks) as { timeoutSec: number }[][])
      expect(entries[0]!.timeoutSec * 1000).toBeGreaterThanOrEqual(DEADLINE_MS.copilot * 5)
  })
})

describe('veilio guard uninstall --agent copilot', () => {
  it('removes exactly what install wrote, and leaves the rest of ~/.veilio and the project alone', async () => {
    mkdirSync(join(home, '.veilio'), { recursive: true })
    writeFileSync(join(home, '.veilio', 'credential.json'), '{}')
    mkdirSync(join(cwd, '.veilio'))
    writeFileSync(join(cwd, '.veilio', 'map.json'), '{"version":1,"map":{}}')
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    calls = []
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(calls).toEqual([['copilot', 'plugin', 'uninstall', 'veilio-guard']])
    expect(existsSync(pluginDir())).toBe(false)
    expect(readdirSync(join(home, '.veilio')).sort()).toEqual(['credential.json'])
    expect(existsSync(join(cwd, '.veilio', 'map.json'))).toBe(true)
  })

  it('a plugin.json that is not JSON is left alone, and nothing is run', async () => {
    mkdirSync(pluginDir(), { recursive: true })
    writeFileSync(join(pluginDir(), 'plugin.json'), '{ not json')
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(1)
    expect(calls).toEqual([])
    expect(existsSync(join(pluginDir(), 'plugin.json'))).toBe(true)
  })

  it('nothing installed: says so, and runs nothing', async () => {
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(all()).toMatch(/not installed/i)
    expect(calls).toEqual([])
  })
})

describe('parsing', () => {
  it('guard install --agent copilot [--accept-unverified]; guard uninstall --agent copilot', () => {
    expect(parseArgs(['guard', 'install', '--agent', 'copilot'])).toMatchObject({
      command: 'guard',
      guardAction: 'install',
      agent: 'copilot',
      acceptUnverified: false,
    })
    expect(
      parseArgs(['guard', 'install', '--agent', 'copilot', '--accept-unverified'])
    ).toMatchObject({
      acceptUnverified: true,
    })
    expect(parseArgs(['guard', 'uninstall', '--agent', 'copilot'])).toMatchObject({
      guardAction: 'uninstall',
    })
    expect(() =>
      parseArgs(['guard', 'uninstall', '--agent', 'copilot', '--accept-unverified'])
    ).toThrow()
  })
})
