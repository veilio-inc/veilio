// `veilio guard install|uninstall --agent <name>` (spec 069 T019).
//
// Copilot: the guard is one hooks file in Copilot's own folder of user hooks,
// `$COPILOT_HOME/hooks/veilio-guard.json` (`~/.copilot` by default). It was a
// plugin installed from a local folder until Copilot 1.0.116 stopped loading
// such a plugin's hooks (T022z5); one left by an earlier install is removed,
// or a Copilot that loads both would run every hook twice. The hooks run the
// guard's hook program with Node directly, no shell. Before anything is written, the agent
// version is checked against the one the adapter was verified on (research
// R7) and the project is indexed, so the hooks start with the whole project
// known (R2).
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, rmdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import {
  VERIFIED,
  buildProjectIndex,
  hookProgram,
  newerThanVerified,
  olderThanVerified,
  parseVersion,
} from '@veilio-inc/guard'
import type { Io } from './commands.js'
import { installCodex, uninstallCodex } from './guard-install-codex.js'
import { writeSecretJson } from './secret-file.js'
import { STORE_DIR, STORE_FILE, loadMap } from './store.js'

export interface GuardDeps {
  /** Runs a command, no shell. Throws when it cannot be started. */
  run: (
    cmd: string,
    args: readonly string[]
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  buildIndex: typeof buildProjectIndex
  hookProgram: () => string
  /** How the hooks start Node: an executable and the arguments before the program. */
  node: { exec: string; args: string[] }
  /** COPILOT_HOME, when the user's environment sets it. */
  copilotHome?: string
  /** CODEX_HOME, likewise. */
  codexHome?: string
  platform?: NodeJS.Platform
}

// Node by name, looked up when each hook runs, not this process's own path: a
// versioned path (Homebrew's Cellar/node/<version>) is deleted by an upgrade,
// and a hook that cannot start lets Copilot pass the raw result (live row 7).
const nodeByName = (): GuardDeps['node'] =>
  process.platform === 'win32'
    ? { exec: process.execPath, args: [] }
    : { exec: '/usr/bin/env', args: ['node'] }

// shortcut: no shell, so on Windows an npm-installed copilot.cmd shim does not
// start (reported as not found); handle it when the guard supports Windows.
export const realDeps: GuardDeps = {
  run: (cmd, args) =>
    new Promise((resolve, reject) =>
      execFile(cmd, [...args], { maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        const code = (err as { code?: unknown } | null)?.code
        if (err && typeof code === 'string') return reject(err) // not started (ENOENT)
        // Killed by a signal: code is null, and that is a failure, not exit 0.
        resolve({ code: typeof code === 'number' ? code : err ? 1 : 0, stdout, stderr })
      })
    ),
  buildIndex: buildProjectIndex,
  hookProgram,
  node: nodeByName(),
  copilotHome: process.env.COPILOT_HOME || undefined,
  codexHome: process.env.CODEX_HOME || undefined,
}

const PLUGIN = 'veilio-guard'
// The Copilot hook events the adapter handles.
const EVENTS = [
  'sessionStart',
  'preToolUse',
  'postToolUse',
  // A tool that failed: the files masked for it are restored at once.
  'postToolUseFailure',
  'userPromptTransformed',
  // A turn's end: files masked for a tool that never ran are restored.
  'agentStop',
  'sessionEnd',
] as const

/** Where an install before T022z5 put the guard, as a plugin. */
const pluginDir = (home: string) => join(home, '.veilio', 'agents', 'copilot', PLUGIN)
/** The hooks file Copilot loads in every repository. */
const hooksFile = (home: string, deps: GuardDeps) =>
  join(deps.copilotHome ?? join(home, '.copilot'), 'hooks', `${PLUGIN}.json`)

/** What the guard holds on Copilot, and what it cannot (live/copilot.md, research R11). */
const COVERAGE = [
  'What the guard does on Copilot:',
  '- results of view, rg, glob, bash and edits are masked before the model sees them; files Veilio keeps from the model are refused or left out;',
  '- the prompt is masked; a credential removed once stays removed for the session;',
  '- edits are written with placeholders and restored on disk after the tool, so the history keeps placeholders.',
  'What it cannot hold:',
  '- a hook Copilot kills, or one that runs past its time limit, fails open: Copilot lets the raw result through;',
  '- while an edit runs, the files it changes hold placeholders on disk (a watcher may see them); if the tool never runs, until the turn ends;',
  '- a tool call that fails: its error text reaches the model unmasked (Copilot does not let a hook replace it);',
  '- a search of file contents for a masked name finds nothing: the files hold the real name;',
  '- a file with a masked name is reached through a link the guard makes beside it (hidden from git, removed when the session ends); a shell command may name it only to read or test it, and a patch may not delete or rename it;',
  '- what Copilot puts in its own prompt (AGENTS.md, .github/copilot-instructions.md) reaches the model unmasked: no hook sees it;',
  '- a tool the guard does not know has its result withheld, never passed on.',
].join('\n')

/** Why COPILOT_HOME cannot be used, or null: it decides where a file that
 *  runs programs is written, so only an absolute path is taken (T022z7). */
const copilotHomeRefusal = (deps: GuardDeps): string | null =>
  deps.copilotHome !== undefined && !isAbsolute(deps.copilotHome)
    ? `veilio guard: COPILOT_HOME must be an absolute path, and it is "${deps.copilotHome}". Nothing was written.\n`
    : null

/** Whether install wrote the hooks file at `file`: each event's one command
 *  ends with `copilot` and that event's name (T022z7). */
function ours(file: string): boolean {
  try {
    const hooks = (JSON.parse(readFileSync(file, 'utf8')) as { hooks?: unknown }).hooks
    const entries = Object.entries(hooks as Record<string, unknown>)
    return (
      entries.length > 0 &&
      entries.every(([event, list]) => {
        const args =
          Array.isArray(list) && list.length === 1 ? (list[0] as { args?: unknown }).args : null
        return Array.isArray(args) && args.at(-2) === 'copilot' && args.at(-1) === event
      })
    )
  } catch {
    return false
  }
}
/** Approved 2026-12-20 (strings.md row 56). */
export const INSTRUCTIONS_NAME_MASKED = (file: string) =>
  `Warning: ${file} names something the map masks; Copilot puts that file into its prompt as written.`
/** The files Copilot puts into its own prompt, unmasked (034 edge case). */
const INSTRUCTIONS = ['AGENTS.md', '.github/copilot-instructions.md']

/** Those of them that name a name the project's map masks, as a whole word.
 *  A missing file, or a map that is missing or cannot be read, names none. */
export function instructionsNamingMasked(root: string, files = INSTRUCTIONS): string[] {
  let names: Set<string>
  try {
    names = new Set(Object.values(loadMap(join(root, STORE_DIR, STORE_FILE))))
  } catch {
    return []
  }
  if (names.size === 0) return []
  return files.filter((file) => {
    let text: string
    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch {
      return false
    }
    // Linear: each word of the file looked up once.
    for (const m of text.matchAll(/[\p{L}\p{N}_$]+/gu)) if (names.has(m[0])) return true
    return false
  })
}
/** The hooks file is there, and install wrote it. */
export const copilotInstalled = (home: string, deps: GuardDeps): boolean =>
  ours(hooksFile(home, deps))

/** Why the hooks cannot run this CLI, or null. A one-off runner (npx, pnpm
 *  dlx, bunx, yarn dlx) runs it from a cache it may clear: the hooks would
 *  point at nothing. */
export const cacheRefusal = (program: string): string | null =>
  /[\\/](?:_npx|dlx)[\\/]|[\\/](?:bunx-|xfs-)[^\\/]*[\\/]/.test(program)
    ? 'this CLI runs from a one-off cache (npx or similar), which may be cleared - the hooks would stop working. ' +
      'Install it first (npm install -g @veilio-inc/cli), then run veilio guard install.'
    : null

/** The hooks start Node by name when they run; it must be one they run on. */
export async function nodeRefusal(deps: GuardDeps): Promise<string | null> {
  const node = await deps
    .run(deps.node.exec, [...deps.node.args, '--version'])
    .catch(() => ({ code: 1, stdout: '', stderr: '' }))
  const major = /^v(\d+)\./.exec(node.stdout.trim())
  return node.code !== 0 || !major || Number(major[1]) < 24
    ? `the hooks run the node on PATH, and that is ${node.stdout.trim() || 'not found'}; ` +
        'the guard needs Node 24 or newer there.'
    : null
}

/** What was indexed, for the end of an install. */
export const indexed = (index: Awaited<ReturnType<typeof buildProjectIndex>>): string =>
  `${index.files} ${index.files === 1 ? 'file' : 'files'} indexed in ${index.root}.` +
  (index.saved
    ? ''
    : '\nThe index could not be saved for the hooks: they will index as they go, which is slower.')

const NOT_OURS = (path: string) => `${path} was not written by veilio guard install; left as it is.`

export async function runGuardInstall(
  opts: { agent: string | null; acceptUnverified: boolean },
  io: Io,
  deps: GuardDeps = realDeps
): Promise<number> {
  if (opts.agent === 'codex') return installCodex(opts, io, deps)
  if (opts.agent !== 'copilot') {
    io.stderr(`veilio guard: --agent must be one of: ${Object.keys(VERIFIED).join(', ')}.\n`)
    return 2
  }
  const badHome = copilotHomeRefusal(deps)
  if (badHome) {
    io.stderr(badHome)
    return 1
  }
  const home = io.home ?? homedir()
  const program = deps.hookProgram()
  const cached = cacheRefusal(program)
  if (cached) {
    io.stderr(`veilio guard: ${cached}\n`)
    return 1
  }

  let version: { code: number; stdout: string; stderr: string }
  try {
    version = await deps.run('copilot', ['--version'])
  } catch {
    io.stderr(
      'veilio guard: could not run copilot (not found on PATH). Install the GitHub Copilot CLI first.\n'
    )
    return 1
  }
  const seen = parseVersion(version.stdout)
  if (version.code !== 0 || !seen) {
    io.stderr(
      `veilio guard: could not read the Copilot version (${version.stderr.trim() || 'no version printed'}).\n`
    )
    return 1
  }
  // An older Copilot may not read the hooks folder: the guard would silently
  // not run, so no flag gets past this.
  if (olderThanVerified(seen, VERIFIED.copilot)) {
    io.stderr(
      `veilio guard: Copilot ${seen.join('.')} is older than ${VERIFIED.copilot}, the oldest version this guard works with. ` +
        'It may not load the hooks file, and then the guard would not run. ' +
        'Update Copilot (copilot update), then run this again. Nothing was written.\n'
    )
    return 1
  }
  const unverified = newerThanVerified(seen, VERIFIED.copilot)
  if (unverified && !opts.acceptUnverified) {
    io.stderr(
      `veilio guard: Copilot ${seen.join('.')} is newer than ${VERIFIED.copilot}, the version this guard was verified on. ` +
        'Its hooks may have changed. Run again with --accept-unverified to install anyway.\n'
    )
    return 1
  }

  const node = await nodeRefusal(deps)
  if (node) {
    io.stderr(`veilio guard: ${node}\n`)
    return 1
  }

  const index = await deps.buildIndex(io.cwd, home)
  if (index.stopped !== null) {
    io.stderr(
      `veilio guard: the guard cannot run in this project: ${index.stopped}. Nothing was installed.\n`
    )
    return 1
  }

  const file = hooksFile(home, deps)
  if (existsSync(file) && !ours(file)) {
    io.stderr(`veilio guard: ${NOT_OURS(file)}\n`)
    return 1
  }
  // Installed before as a plugin: it goes first, so no hook runs twice.
  const removed = (await uninstallPlugin(pluginDir(home), deps)).error
  if (removed !== null) {
    io.stderr(`veilio guard: the earlier install could not be replaced: ${removed}\n`)
    return 1
  }
  const entry = {
    type: 'command',
    exec: deps.node.exec,
    args: [...deps.node.args, program, 'copilot'],
    timeoutSec: 30,
  }
  // The file names the program every hook runs: it is the user's alone,
  // whatever the umask or an earlier install left, and so is a folder made for it.
  try {
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
    writeSecretJson(file, {
      version: 1,
      // Each hook names its event: the guard takes the moment from that, not
      // from the payload's shape (T022z2).
      hooks: Object.fromEntries(EVENTS.map((e) => [e, [{ ...entry, args: [...entry.args, e] }]])),
    })
  } catch (err) {
    io.stderr(
      `veilio guard: could not write ${file}: ${err instanceof Error ? err.message : String(err)}. Nothing was left installed.\n`
    )
    return 1
  }

  io.stdout(
    `Installed the Veilio guard for Copilot ${seen.join('.')} (hooks file ${file}). ` +
      `${indexed(index)}\n` +
      'This command does not check that Copilot loads the hooks file: in a Copilot session, /env lists the hooks loaded.\n' +
      (unverified
        ? `Copilot ${seen.join('.')} is not verified (verified: ${VERIFIED.copilot}): what follows may not hold until it is.\n`
        : '') +
      instructionsNamingMasked(index.root)
        .map((file) => `${INSTRUCTIONS_NAME_MASKED(file)}\n`)
        .join('') +
      `${COVERAGE}\n`
  )
  return 0
}

export async function runGuardUninstall(
  opts: { agent: string | null },
  io: Io,
  deps: GuardDeps = realDeps
): Promise<number> {
  if (opts.agent === 'codex') return uninstallCodex(io, deps)
  if (opts.agent !== 'copilot') {
    io.stderr(`veilio guard: --agent must be one of: ${Object.keys(VERIFIED).join(', ')}.\n`)
    return 2
  }
  const badHome = copilotHomeRefusal(deps)
  if (badHome) {
    io.stderr(badHome)
    return 1
  }
  const home = io.home ?? homedir()
  const file = hooksFile(home, deps)
  const dir = pluginDir(home)
  const had = existsSync(file) || existsSync(join(dir, 'plugin.json'))
  // The hooks file is what runs the guard: it goes first, whatever the plugin
  // step does (T022z7) - but only one this command wrote.
  const failed: string[] = []
  if (existsSync(file)) {
    if (ours(file)) await rm(file, { force: true })
    else failed.push(NOT_OURS(file))
  }
  // What an install before T022z5 left, as a plugin.
  const plugin = await uninstallPlugin(dir, deps)
  if (plugin.error !== null) failed.push(plugin.error)
  // The parents an install made, only when nothing else is in them.
  for (const parent of [
    join(file, '..'),
    join(file, '..', '..'),
    join(dir, '..'),
    join(dir, '..', '..'),
  ])
    await rmdir(parent).catch(() => undefined)
  if (failed.length) {
    for (const why of failed) io.stderr(`veilio guard: ${why}\n`)
    return 1
  }
  if (!had && !plugin.found) {
    io.stdout('The Veilio guard is not installed for Copilot. Nothing to remove.\n')
    return 0
  }
  io.stdout(
    "Removed the Veilio guard from Copilot. The project's map is kept: the CLI and the MCP server use it too.\n"
  )
  return 0
}

/** Removes the plugin an install before T022z5 left. `found`: there was one;
 *  `error`: why it could not be removed, or null. Copilot is asked whether it is registered
 *  (T022z7); when it cannot say, the folder decides. The folder goes only
 *  when its manifest names this plugin. */
async function uninstallPlugin(
  dir: string,
  deps: GuardDeps
): Promise<{ found: boolean; error: string | null }> {
  let name: unknown
  try {
    name = (JSON.parse(await readFile(join(dir, 'plugin.json'), 'utf8')) as { name?: unknown }).name
  } catch {
    name = undefined
  }
  let registered: boolean | null = null
  try {
    const listed = await deps.run('copilot', ['plugin', 'list', '--json'])
    const list: unknown = JSON.parse(listed.stdout)
    if (listed.code === 0 && Array.isArray(list))
      registered = list.some(
        (p) =>
          (p as { name?: unknown })?.name === PLUGIN &&
          (p as { source?: unknown }).source !== 'builtin'
      )
  } catch {
    // a Copilot without `plugin list --json`, or none on PATH
  }
  const found = registered ?? name === PLUGIN
  if (found) {
    let removed: { code: number; stdout: string; stderr: string }
    try {
      removed = await deps.run('copilot', ['plugin', 'uninstall', PLUGIN])
    } catch {
      return { found, error: 'could not run copilot to uninstall the plugin; the plugin was left.' }
    }
    if (removed.code !== 0)
      return {
        found,
        error: `copilot plugin uninstall failed: ${removed.stderr.trim() || `exit ${removed.code}`}.`,
      }
  }
  if (name === PLUGIN) await rm(dir, { recursive: true, force: true })
  return { found: found || name === PLUGIN, error: null }
}
