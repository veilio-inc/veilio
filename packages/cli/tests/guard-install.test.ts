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
import {
  INSTRUCTIONS_NAME_MASKED,
  runGuardInstall,
  runGuardUninstall,
  type GuardDeps,
} from '../src/guard-install.js'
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
    /** What `copilot plugin list --json` says of the earlier plugin; null: it cannot say. */
    registered: boolean | null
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
        return { code: 0, stdout: `GitHub Copilot CLI ${over.version ?? '1.0.116'}.\n`, stderr: '' }
      if (args[0] === 'plugin' && args[1] === 'list')
        return over.registered === null
          ? { code: 1, stdout: '', stderr: 'unknown option --json' }
          : {
              code: 0,
              stdout: JSON.stringify([
                { name: 'computer-use', enabled: false, source: 'builtin' },
                ...(over.registered
                  ? [{ name: 'veilio-guard', enabled: true, source: 'installed' }]
                  : []),
              ]),
              stderr: '',
            }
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

// Where an install before T022z5 put the guard, as a plugin.
const pluginDir = () => join(home, '.veilio', 'agents', 'copilot', 'veilio-guard')
// Where it goes now: Copilot's own folder of user hooks (T022z5).
const hooksFile = () => join(home, '.copilot', 'hooks', 'veilio-guard.json')
const earlierPlugin = () => {
  mkdirSync(pluginDir(), { recursive: true })
  writeFileSync(join(pluginDir(), 'plugin.json'), '{"name":"veilio-guard","hooks":"hooks.json"}')
  writeFileSync(join(pluginDir(), 'hooks.json'), '{}')
}
const all = () => [...out, ...err].join('')

describe('veilio guard install --agent copilot', () => {
  it('builds the index, writes the hooks file where Copilot loads it, and says what it covers', async () => {
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      0
    )
    expect(built).toEqual([cwd])
    // No plugin: Copilot 1.0.116 does not load a local plugin's hooks.
    expect(existsSync(pluginDir())).toBe(false)
    const hooks = JSON.parse(readFileSync(hooksFile(), 'utf8'))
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
      // Whether an earlier install left a plugin registered (T022z7).
      ['copilot', 'plugin', 'list', '--json'],
    ])
    // T022z7: Copilot offers no way to ask, outside a session, which hooks it loaded.
    expect(out.join('')).toMatch(/does not check that Copilot loads/)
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
    expect(existsSync(hooksFile())).toBe(false)
    expect(calls).toEqual([['copilot', '--version']])
  })

  // An older Copilot may not read the hooks folder at all: the guard would
  // silently not run, so install fails closed (T022z5 floor).
  for (const [version, acceptUnverified] of [
    ['1.0.115', false],
    ['1.0.105', false],
    ['1.0.115', true],
  ] as const)
    it(`an older Copilot (${version}${acceptUnverified ? ', --accept-unverified' : ''}) is refused with the fix, and nothing is written`, async () => {
      mkdirSync(join(hooksFile(), '..'), { recursive: true })
      writeFileSync(hooksFile(), '{"version":1,"hooks":{}}')
      expect(
        await runGuardInstall({ agent: 'copilot', acceptUnverified }, io(), deps({ version }))
      ).not.toBe(0)
      expect(err.join('')).toContain(`Copilot ${version} is older than 1.0.116`)
      expect(err.join('')).toContain('copilot update')
      expect(out.join('')).toBe('')
      // An existing hooks file is left as it was.
      expect(readFileSync(hooksFile(), 'utf8')).toBe('{"version":1,"hooks":{}}')
      expect(calls).toEqual([['copilot', '--version']])
      expect(built).toEqual([])
    })

  it('the verified Copilot installs with no warning', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ version: '1.0.116' })
      )
    ).toBe(0)
    expect(existsSync(hooksFile())).toBe(true)
    expect(all()).not.toMatch(/not verified|older than/)
  })

  // R7: only a newer major or minor is unverified; a newer patch installs as the verified one.
  it('a newer patch (1.0.117) installs, with no warning', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ version: '1.0.117' })
      )
    ).toBe(0)
    expect(existsSync(hooksFile())).toBe(true)
    expect(all()).not.toMatch(/not verified|older than/)
  })

  it('--accept-unverified installs anyway, and says what may not hold', async () => {
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: true },
        io(),
        deps({ version: '1.1.0' })
      )
    ).toBe(0)
    expect(existsSync(hooksFile())).toBe(true)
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
    expect(existsSync(hooksFile())).toBe(false)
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
    expect(existsSync(hooksFile())).toBe(false)
    expect(calls.some((c) => c[1] === 'plugin')).toBe(false)
  })

  it('the hooks file cannot be written: it says so and fails, and nothing is left', async () => {
    // A file where Copilot's hooks folder would be.
    mkdirSync(join(home, '.copilot'))
    writeFileSync(join(home, '.copilot', 'hooks'), '')
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      1
    )
    expect(err.join('')).toContain(hooksFile())
    expect(err.join('')).toMatch(/Nothing was left installed/)
    expect(out.join('')).not.toMatch(/Installed/)
  })

  it('COPILOT_HOME set: the hooks file goes there, and uninstall finds it there', async () => {
    const copilotHome = join(home, 'elsewhere')
    const file = join(copilotHome, 'hooks', 'veilio-guard.json')
    const withHome = { ...deps(), copilotHome }
    expect(
      await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), withHome)
    ).toBe(0)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(hooksFile())).toBe(false)
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), withHome)).toBe(0)
    expect(existsSync(file)).toBe(false)
  })

  it('a CLI run from the npx cache is refused: the cache may be cleared under the hooks', async () => {
    const program = '/Users/x/.npm/_npx/1a2b/node_modules/@veilio-inc/guard/dist/hook/main.js'
    expect(
      await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps({ program }))
    ).toBe(1)
    expect(all()).toMatch(/npx/)
    expect(existsSync(hooksFile())).toBe(false)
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
    expect(existsSync(hooksFile())).toBe(false)
  })

  it('installing again writes the hooks file again, and nothing else', async () => {
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    calls = []
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      0
    )
    expect(calls.some((c) => c[1] === 'plugin' && c[2] !== 'list')).toBe(false)
    expect(readdirSync(join(home, '.copilot', 'hooks'))).toEqual(['veilio-guard.json'])
  })

  // An install from before T022z5 left a plugin: on a Copilot that loads its
  // hooks, every event would run the guard twice.
  // T022z7: Copilot is asked whether the plugin is registered; the folder
  // under ~/.veilio is not the record of that.
  it.each([
    ['registered, its folder there', true, true],
    ['registered, its folder gone', true, false],
  ])('an earlier install as a plugin, %s, is uninstalled first', async (_, registered, folder) => {
    if (folder) earlierPlugin()
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ registered })
      )
    ).toBe(0)
    expect(calls.filter((c) => c[1] === 'plugin')).toEqual([
      ['copilot', 'plugin', 'list', '--json'],
      ['copilot', 'plugin', 'uninstall', 'veilio-guard'],
    ])
    expect(existsSync(pluginDir())).toBe(false)
    expect(existsSync(hooksFile())).toBe(true)
  })

  it('its folder left behind, Copilot not knowing the plugin: the folder goes, and nothing is uninstalled', async () => {
    earlierPlugin()
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      0
    )
    expect(calls.filter((c) => c[1] === 'plugin')).toEqual([
      ['copilot', 'plugin', 'list', '--json'],
    ])
    expect(existsSync(pluginDir())).toBe(false)
  })

  it('a Copilot that cannot list its plugins: the folder decides, as before', async () => {
    earlierPlugin()
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ registered: null })
      )
    ).toBe(0)
    expect(calls.filter((c) => c[1] === 'plugin').at(-1)).toEqual([
      'copilot',
      'plugin',
      'uninstall',
      'veilio-guard',
    ])
    expect(existsSync(pluginDir())).toBe(false)
  })

  it('an earlier plugin that cannot be removed: nothing is installed beside it', async () => {
    earlierPlugin()
    expect(
      await runGuardInstall(
        { agent: 'copilot', acceptUnverified: false },
        io(),
        deps({ registered: true, uninstall: 1 })
      )
    ).toBe(1)
    expect(existsSync(hooksFile())).toBe(false)
  })

  // T022z7: COPILOT_HOME decides where a file that runs programs is written.
  it.each([['relative/home'], ['.'], ['']])(
    'COPILOT_HOME that is not an absolute path (%j) is refused, and nothing is written or run',
    async (copilotHome) => {
      for (const run of [
        () =>
          runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), {
            ...deps(),
            copilotHome,
          }),
        () => runGuardUninstall({ agent: 'copilot' }, io(), { ...deps(), copilotHome }),
      ]) {
        err = []
        expect(await run()).toBe(1)
        expect(err.join('')).toMatch(/COPILOT_HOME must be an absolute path/)
      }
      expect(calls).toEqual([])
      expect(built).toEqual([])
      expect(existsSync(join(home, '.copilot'))).toBe(false)
    }
  )

  // T022z7: only a hooks file this command wrote is replaced or removed.
  it('a veilio-guard.json there that install did not write is left, by install and by uninstall', async () => {
    mkdirSync(join(home, '.copilot', 'hooks'), { recursive: true })
    const theirs = '{"version":1,"hooks":{"preToolUse":[{"type":"command","bash":"./mine.sh"}]}}'
    writeFileSync(hooksFile(), theirs)
    expect(await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())).toBe(
      1
    )
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(1)
    expect(err.join('')).toContain(`${hooksFile()} was not written by veilio guard install`)
    expect(readFileSync(hooksFile(), 'utf8')).toBe(theirs)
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

  // T022y4 (security audit): the hooks file names the program every hook
  // runs, so only the user may write it, whatever the umask and whatever was there.
  it.skipIf(process.platform === 'win32')(
    'the hooks file is owner-only, and so is the folder made for it, on a first install and over a looser file left behind',
    async () => {
      const mode = (f: string) => (statSync(f).mode & 0o777).toString(8)
      const umask = process.umask(0o002)
      try {
        await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
        expect([mode(join(hooksFile(), '..')), mode(hooksFile())]).toEqual(['700', '600'])
        chmodSync(hooksFile(), 0o664)
        await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
        expect(mode(hooksFile())).toBe('600')
      } finally {
        process.umask(umask)
      }
    }
  )

  // 034 edge case (founder decision of 2026-12-07, T022w): Copilot puts
  // AGENTS.md and .github/copilot-instructions.md into its own prompt, which
  // no hook sees, so install warns when one names something the map masks.
  describe('an instructions file that names a masked name', () => {
    const map = () => {
      mkdirSync(join(cwd, '.veilio'), { recursive: true })
      writeFileSync(
        join(cwd, '.veilio', 'map.json'),
        JSON.stringify({ version: 1, map: { __CLS__1: 'ZorblaxQuintLedger' } })
      )
    }
    const install = () =>
      runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())

    it.each(['AGENTS.md', '.github/copilot-instructions.md'])(
      '%s naming one: a warning',
      async (file) => {
        map()
        mkdirSync(join(cwd, '.github'), { recursive: true })
        writeFileSync(join(cwd, file), 'Start with ZorblaxQuintLedger.settle().\n')
        expect(await install()).toBe(0)
        expect(all()).toContain(INSTRUCTIONS_NAME_MASKED(file))
      }
    )

    it('a file naming none of them, a name only inside a longer word: no warning', async () => {
      map()
      writeFileSync(
        join(cwd, 'AGENTS.md'),
        'Run the tests. ZorblaxQuintLedgerFactory is generated.\n'
      )
      expect(await install()).toBe(0)
      expect(all()).not.toContain(INSTRUCTIONS_NAME_MASKED('AGENTS.md'))
    })

    it('no such file, or no map: no warning, and installed', async () => {
      map()
      expect(await install()).toBe(0)
      rmSync(join(cwd, '.veilio'), { recursive: true })
      writeFileSync(join(cwd, 'AGENTS.md'), 'Start with ZorblaxQuintLedger.\n')
      expect(await install()).toBe(0)
      expect(all()).not.toContain(INSTRUCTIONS_NAME_MASKED('AGENTS.md'))
    })
  })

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
    const hooks = JSON.parse(readFileSync(hooksFile(), 'utf8'))
    for (const entries of Object.values(hooks.hooks) as { timeoutSec: number }[][])
      expect(entries[0]!.timeoutSec * 1000).toBeGreaterThanOrEqual(DEADLINE_MS.copilot * 5)
  })
})

describe('veilio guard uninstall --agent copilot', () => {
  it('removes exactly what install wrote, and leaves the rest of ~/.copilot, ~/.veilio and the project alone', async () => {
    mkdirSync(join(home, '.veilio'), { recursive: true })
    writeFileSync(join(home, '.veilio', 'credential.json'), '{}')
    mkdirSync(join(home, '.copilot', 'hooks'), { recursive: true })
    writeFileSync(join(home, '.copilot', 'hooks', 'mine.json'), '{}')
    mkdirSync(join(cwd, '.veilio'))
    writeFileSync(join(cwd, '.veilio', 'map.json'), '{"version":1,"map":{}}')
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    calls = []
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(calls).toEqual([['copilot', 'plugin', 'list', '--json']])
    expect(readdirSync(join(home, '.copilot', 'hooks'))).toEqual(['mine.json'])
    expect(readdirSync(join(home, '.veilio')).sort()).toEqual(['credential.json'])
    expect(existsSync(join(cwd, '.veilio', 'map.json'))).toBe(true)
  })

  it('the folders install made go with the file, when nothing else is in them', async () => {
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(existsSync(join(home, '.copilot'))).toBe(false)
  })

  it('an earlier install as a plugin is removed too', async () => {
    earlierPlugin()
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps({ registered: true }))).toBe(0)
    expect(calls).toEqual([
      ['copilot', 'plugin', 'list', '--json'],
      ['copilot', 'plugin', 'uninstall', 'veilio-guard'],
    ])
    expect(existsSync(pluginDir())).toBe(false)
    expect(all()).toMatch(/Removed/)
  })

  it('a plugin registered with no folder and no hooks file is still uninstalled', async () => {
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps({ registered: true }))).toBe(0)
    expect(calls.at(-1)).toEqual(['copilot', 'plugin', 'uninstall', 'veilio-guard'])
    expect(all()).toMatch(/Removed/)
  })

  // T022z7: the hooks file is what runs the guard now; it goes whatever the
  // plugin step does, and the failure is reported after.
  it('the plugin cannot be uninstalled: the hooks file is removed all the same, and the failure reported', async () => {
    await runGuardInstall({ agent: 'copilot', acceptUnverified: false }, io(), deps())
    earlierPlugin()
    expect(
      await runGuardUninstall({ agent: 'copilot' }, io(), deps({ registered: true, uninstall: 1 }))
    ).toBe(1)
    expect(existsSync(hooksFile())).toBe(false)
    expect(err.join('')).toMatch(/copilot plugin uninstall failed/)
  })

  it('a folder there whose plugin.json is not this plugin is left alone', async () => {
    mkdirSync(pluginDir(), { recursive: true })
    writeFileSync(join(pluginDir(), 'plugin.json'), '{ not json')
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(calls.some((c) => c[2] === 'uninstall')).toBe(false)
    expect(existsSync(join(pluginDir(), 'plugin.json'))).toBe(true)
  })

  it('nothing installed: says so, and uninstalls nothing', async () => {
    expect(await runGuardUninstall({ agent: 'copilot' }, io(), deps())).toBe(0)
    expect(all()).toMatch(/not installed/i)
    expect(calls).toEqual([['copilot', 'plugin', 'list', '--json']])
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
