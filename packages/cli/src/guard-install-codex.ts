// `veilio guard install|uninstall --agent codex` (spec 069 T026).
//
// The hooks go into Codex's hooks file for the user, `$CODEX_HOME/hooks.json`
// (`~/.codex` by default), beside whatever else is in it. Not the project's
// `.codex/hooks.json`: Codex skips that one, without a word, in a project the
// user has not trusted, and the hooks name a program on this machine, which a
// commit would hand to everyone.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { VERIFIED, newerThanVerified, olderThanVerified, parseVersion } from '@veilio-inc/guard'
import type { Io } from './commands.js'
import {
  cacheRefusal,
  indexed,
  instructionsNamingMasked,
  nodeRefusal,
  type GuardDeps,
} from './guard-install.js'
import { writeSecretJson } from './secret-file.js'

/** The events the adapter handles, and whether Codex can be stopped at each. */
const EVENTS = {
  SessionStart: false,
  UserPromptSubmit: true,
  PreToolUse: true,
  PostToolUse: true,
} as const
/** Seconds: far above the 25 s the guard answers within, as Codex lets the
 *  tool run when a hook takes longer. */
const TIMEOUT = 125

type Json = Record<string, unknown>
type HooksFile = Json & { hooks?: Record<string, unknown> }

export const codexHooksFile = (home: string, deps: GuardDeps) =>
  join(deps.codexHome ?? join(home, '.codex'), 'hooks.json')

/** A command for any shell, fish too: Codex runs it with the user's. */
const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`
/** Exit 2 with a reason is how a hook stops Codex; any other failure lets the
 *  tool run. So a guard that cannot start (Node gone, the CLI removed) stops. */
const ELSE_STOP = ` || /bin/sh -c 'echo "The Veilio guard could not run, so this was stopped." >&2; exit 2'`

const commandFor = (event: keyof typeof EVENTS, deps: GuardDeps) =>
  [deps.node.exec, ...deps.node.args, deps.hookProgram(), 'codex', event].map(quote).join(' ') +
  (EVENTS[event] ? ELSE_STOP : '')

/** A group install wrote for `event`, at this or an earlier place of the CLI. */
const ours = (group: unknown, event: string): boolean => {
  const handlers = (group as { hooks?: unknown } | null)?.hooks
  const command =
    Array.isArray(handlers) && handlers.length === 1
      ? (handlers[0] as { command?: unknown } | null)?.command
      : undefined
  return (
    typeof command === 'string' &&
    /[\\/]hook[\\/]main\.[jt]s'/.test(command) &&
    command.includes(` 'codex' '${event}'`)
  )
}

/** The hooks file, or why it is left alone. A missing one is empty. */
function read(file: string): { hooks: HooksFile } | { error: string } {
  if (!existsSync(file)) return { hooks: {} }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as HooksFile
    const isObject = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v)
    if (
      isObject(parsed) &&
      (parsed.hooks === undefined ||
        (isObject(parsed.hooks) && Object.values(parsed.hooks).every(Array.isArray)))
    )
      return { hooks: parsed }
  } catch {
    // said below
  }
  return { error: `${file} is not a hooks file this command can read; left as it is.` }
}

/** `file` without the guard's hooks, and whether it had any. */
function without(file: HooksFile): { rest: HooksFile; had: boolean } {
  let had = false
  const hooks: Record<string, unknown[]> = {}
  for (const [event, groups] of Object.entries(file.hooks ?? {}) as [string, unknown[]][]) {
    const kept = groups.filter((g) => !ours(g, event))
    if (kept.length !== groups.length) had = true
    if (kept.length > 0 || groups.length === 0) hooks[event] = kept
  }
  return { rest: { ...file, hooks }, had }
}

export function codexInstalled(home: string, deps: GuardDeps): boolean {
  const found = read(codexHooksFile(home, deps))
  return 'hooks' in found && without(found.hooks).had
}

/** Through a link (a dotfiles repository), not over it. */
const target = (file: string) => (existsSync(file) ? realpathSync(file) : file)

const homeRefusal = (deps: GuardDeps): string | null =>
  deps.codexHome !== undefined && !isAbsolute(deps.codexHome)
    ? `CODEX_HOME must be an absolute path, and it is "${deps.codexHome}". Nothing was written.`
    : null

const TRUST =
  'One step is left, and the guard does not run without it: open Codex, type /hooks, and trust the four Veilio hooks. ' +
  'Codex skips hooks nobody has trusted, without saying so. If a later install changes them, trust them again.\n' +
  'To check, start a Codex session here and run veilio guard status.\n'

const COVERAGE = [
  'What the guard does on Codex:',
  '- the output of shell commands is masked before Codex reads it; files Veilio keeps from the model are refused;',
  '- results of MCP tools are masked; Codex shows such a result as blocked, though the tool ran;',
  '- edits and commands get the real names back as they run, and the history keeps placeholders;',
  '- a prompt that holds a credential is blocked.',
  'What it cannot hold:',
  '- names you type in a prompt reach the model as you wrote them: Codex does not let a hook change a prompt;',
  '- what Codex puts in its own prompt (AGENTS.md) reaches the model unmasked: no hook sees it;',
  '- a hook that Codex kills, or that runs past its time limit, lets the tool run;',
  '- a program that writes to the terminal itself goes round the masking of a command that runs on;',
  '- images, tools the guard does not know, and tools on another machine are refused.',
].join('\n')

/** Where Codex is: on PATH, or inside the ChatGPT app. */
const CODEX = ['codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex']

export async function installCodex(
  opts: { acceptUnverified: boolean },
  io: Io,
  deps: GuardDeps
): Promise<number> {
  const fail = (why: string) => {
    io.stderr(`veilio guard: ${why}\n`)
    return 1
  }
  if ((deps.platform ?? process.platform) === 'win32')
    return fail('the guard for Codex does not run on Windows yet. Nothing was written.')
  const refused = homeRefusal(deps) ?? cacheRefusal(deps.hookProgram())
  if (refused) return fail(refused)

  let version: Awaited<ReturnType<GuardDeps['run']>> | undefined
  for (const cmd of CODEX) {
    version = await deps.run(cmd, ['--version']).catch(() => undefined)
    if (version) break
  }
  if (!version) return fail('could not run codex (not found on PATH). Install Codex first.')
  const seen = parseVersion(version.stdout)
  if (version.code !== 0 || !seen) return fail('could not read the Codex version.')
  if (olderThanVerified(seen, VERIFIED.codex))
    return fail(
      `Codex ${seen.join('.')} is older than ${VERIFIED.codex}, the oldest version this guard works with. ` +
        'Update Codex, then run this again. Nothing was written.'
    )
  // Not even with --accept-unverified: the guard stops itself in every session
  // of a newer Codex (FR-019), so an install would only look like one.
  if (newerThanVerified(seen, VERIFIED.codex))
    return fail(
      `Codex ${seen.join('.')} is newer than ${VERIFIED.codex}, the version this guard was verified on, and the guard would refuse every tool in it. ` +
        `Update Veilio when a release verifies it.${opts.acceptUnverified ? ' --accept-unverified does not change this for Codex.' : ''} Nothing was written.`
    )
  const node = await nodeRefusal(deps)
  if (node) return fail(node)

  const home = io.home ?? homedir()
  const file = codexHooksFile(home, deps)
  const found = read(file)
  if ('error' in found) return fail(found.error)
  const index = await deps.buildIndex(io.cwd, home)
  if (index.stopped !== null)
    return fail(`the guard cannot run in this project: ${index.stopped}. Nothing was installed.`)

  const { rest } = without(found.hooks)
  const hooks: Record<string, unknown> = { ...rest.hooks }
  for (const event of Object.keys(EVENTS) as (keyof typeof EVENTS)[])
    hooks[event] = [
      ...((hooks[event] as unknown[] | undefined) ?? []),
      { hooks: [{ type: 'command', command: commandFor(event, deps), timeout: TIMEOUT }] },
    ]
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeSecretJson(target(file), { ...rest, hooks })
  } catch (err) {
    return fail(`could not write ${file}: ${err instanceof Error ? err.message : String(err)}.`)
  }
  io.stdout(
    `Added the Veilio guard for Codex ${seen.join('.')} to ${file}. ${indexed(index)}\n` +
      TRUST +
      instructionsNamingMasked(index.root, ['AGENTS.md', 'AGENTS.override.md'])
        .map(
          (name) =>
            `Warning: ${name} names something the map masks; Codex puts that file into its prompt as written.\n`
        )
        .join('') +
      `${COVERAGE}\n`
  )
  return 0
}

export async function uninstallCodex(io: Io, deps: GuardDeps): Promise<number> {
  const file = codexHooksFile(io.home ?? homedir(), deps)
  const found = read(file)
  const refused = homeRefusal(deps) ?? ('error' in found ? found.error : null)
  if (refused !== null || 'error' in found) {
    io.stderr(`veilio guard: ${refused}\n`)
    return 1
  }
  const { rest, had } = without(found.hooks)
  if (!had) {
    io.stdout('The Veilio guard is not installed for Codex. Nothing to remove.\n')
    return 0
  }
  // Nothing else in it: install made it.
  if (Object.keys(rest).length === 1 && Object.keys(rest.hooks!).length === 0) rmSync(target(file))
  else writeSecretJson(target(file), rest)
  io.stdout(
    "Removed the Veilio guard from Codex. The project's map is kept: the CLI and the MCP server use it too.\n"
  )
  return 0
}
