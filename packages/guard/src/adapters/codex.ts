// The Codex adapter (spec 069 US2, research R14; live/codex.md, recorded on
// Codex 0.180): the CLI, its IDE extension and the ChatGPT app's threads.
//
// - A shell command is piped into the masking filter (hook/mask.ts) before it
//   runs: replacing its result afterwards leaks what a long-running one prints.
// - Real names go into the arguments (`updatedInput`), which Codex keeps out of
//   the history.
// - Any other result is replaced by blocking it, with the masked text as the
//   reason. Codex shows the model such a result as failed.
// - A prompt cannot be rewritten: one with a credential is blocked.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VERIFIED, codexSession, newerThanVerified } from '../agent-version.ts'
import { Guard, type ToolEvent } from '../guard.ts'
import { FAILED, type Answer, type Moment } from '../hook/failclosed.ts'
import { nodeIO } from '../hook/node-io.ts'
import { STAMP, hash } from '../hook/stamp.ts'
import { unknownTextField } from '../prompt-fields.ts'
import { writtenPaths } from '../restore-on-disk.ts'
import { startSession, updateSession } from '../session-state.ts'
import { isIndexing, startIndexing } from './codex-index.ts'
import {
  createKey,
  isComplete,
  loadCall,
  openSession,
  pipedInto,
  quote,
  pruneCalls,
  rememberSession,
  saveCall,
  settleRecord,
} from './codex-session.ts'
import { instructionFile } from './copilot.ts'

export const expresses: Partial<Record<Moment, readonly Answer['kind'][]>> = {
  'session-start': ['allow'],
  'before-tool': ['allow', 'allow-with-args', 'refuse'],
  'after-tool': ['allow', 'replace-result', 'withhold'],
  prompt: ['allow', 'block-prompt'],
}

type Payload = Record<string, unknown>

const EVENTS: Record<string, Moment> = {
  SessionStart: 'session-start',
  PreToolUse: 'before-tool',
  PostToolUse: 'after-tool',
  UserPromptSubmit: 'prompt',
}

// The fields of the recorded payloads. Another one that holds text is one the
// guard cannot check, so the event is not passed on (as copilot.ts).
const COMMON = [
  'session_id',
  'turn_id',
  'transcript_path',
  'cwd',
  'hook_event_name',
  'model',
  'permission_mode',
  'agent_id',
  'agent_type',
]
const PROMPT_FIELDS = new Set([...COMMON, 'prompt'])
const TOOL_FIELDS = new Set([
  ...COMMON,
  'tool_name',
  'tool_input',
  'tool_response',
  'tool_use_id',
  'tool_target_is_remote',
])

/** Codex names the event in the payload; the hook's command line names it too,
 *  and an event the two disagree on is refused by `run`. */
export function moment(payload: unknown, event?: string): Moment {
  const named = event ?? (payload as Payload | null)?.hook_event_name
  if (typeof named !== 'string' || !Object.hasOwn(EVENTS, named))
    throw new Error('a Codex event this adapter does not handle')
  return EVENTS[named]!
}

const MASKED = 'Masked by Veilio; the tool itself did not fail. Its result:'

export function format(answer: Answer, payload: unknown, event?: string): unknown {
  const at = moment(payload, event)
  if (!(expresses[at] ?? []).includes(answer.kind))
    throw new Error(`Codex cannot be given ${answer.kind} at ${at}`)
  const pre = (output: object) => ({
    hookSpecificOutput: { hookEventName: 'PreToolUse', ...output },
  })
  switch (answer.kind) {
    case 'allow':
      return {}
    case 'allow-with-args':
      return pre({ permissionDecision: 'allow', updatedInput: answer.args })
    case 'refuse':
      return pre({ permissionDecision: 'deny', permissionDecisionReason: answer.reason })
    case 'replace-result':
      return { decision: 'block', reason: `${MASKED}\n${answer.text}` }
    case 'withhold':
    case 'block-prompt':
      return { decision: 'block', reason: answer.reason }
    default:
      throw new Error(`Codex cannot be given ${answer.kind}`)
  }
}

const NO = new Set<Answer['kind']>(['refuse', 'withhold', 'block-prompt'])
function no(at: Moment, reason: string): Answer {
  if (at === 'before-tool') return { kind: 'refuse', reason }
  if (at === 'after-tool') return { kind: 'withhold', reason }
  if (at === 'prompt') return { kind: 'block-prompt', reason }
  return { kind: 'allow' }
}

// User-facing texts: strings.md, pending approval.
const SAVE_FAILED = 'Veilio could not save what this session must keep redacted.'
const VERSION_UNREAD =
  "Veilio guard stopped: it could not read the Codex version from the session's log. Start a new session that Codex keeps a log of (without --ephemeral)."
const versionNewer = (seen: string) =>
  `Veilio guard stopped: Codex ${seen} is newer than ${VERIFIED.codex}, the version this guard was verified on. Update Veilio when a release verifies it, or go back to Codex ${VERIFIED.codex}.`
const NO_IMAGES =
  'Veilio refused this: it cannot mask an image. Ask the user to describe what you need from it.'
const REMOTE = 'Veilio refused this: it runs on another machine, where Veilio cannot mask it.'
const NOT_COMPLETE =
  'Veilio refused this command: the shell does not read it as complete on its own, so its output could not be masked. Check its quotes and brackets.'
const TERMINAL =
  'Veilio refused this command: it names the terminal (/dev/tty), where its output cannot be masked.'
const PROMPT_CREDENTIAL =
  'Veilio blocked this prompt: it holds a credential, and Codex gives Veilio no way to remove it. Take it out and send the prompt again.'
const NO_NAME_IN_INSTRUCTIONS =
  'Veilio refused this edit: Codex loads this file as instructions without masking, so a placeholder in it is not turned into a real name. Leave the placeholder out or ask the user to write it.'

/** The terminal by name, or through the command's input, which can be it. A
 *  name put together as the command runs is not seen (COVERAGE.md). */
const TERMINAL_NAMED =
  /\/dev\/(?:tty|pts|console|stdin\b|fd\/0\b)|\/proc\/\S*\/fd|[<>]&\s*0\b|(?:\$\(|`)\s*tty\b/
const INSTRUCTIONS_NAMED = /\bagents(?:\.override)?\.md\b/i

/** Tools that read nothing: the plan, and Codex's own subagents, whose shell
 *  calls run these hooks themselves (row 15). */
const HARMLESS = /^(?:update_plan|collaboration\w+)$/

/** Call `id`'s command as it runs: checked and masked by this program. */
const PROGRAM = fileURLToPath(
  new URL(`../hook/main${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url)
)
const piped = (id: string, call: { command: string; cwd: string }) => {
  const program = `${quote(process.execPath)} ${quote(PROGRAM)}`
  return pipedInto(call.command, `${program} mask ${id}`, call.cwd, `${program} check ${id}`)
}

/** The command this session's hook piped into the filter as `command`. */
function filtered(command: unknown, session: string): string | undefined {
  const id = typeof command === 'string' && / mask ([0-9a-f]{32})$/.exec(command)?.[1]
  if (!id) return undefined
  try {
    const call = loadCall(id)
    return call.session === session && piped(id, call) === command ? call.command : undefined
  } catch {
    return undefined
  }
}

/** The project `cwd` is in, as Guard.load finds it (openSession checks that
 *  the two agree). */
async function rootOf(cwd: string): Promise<string> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if ((await nodeIO.exists(join(dir, '.veilio'))) || (await nodeIO.exists(join(dir, '.git'))))
      return dir
    if (dirname(dir) === dir) return cwd
  }
}

export async function run(payload: unknown, event?: string): Promise<Answer> {
  const at = moment(payload, event)
  const p = payload as Payload
  if (
    p.hook_event_name !== (event ?? p.hook_event_name) ||
    typeof p.session_id !== 'string' ||
    typeof p.cwd !== 'string'
  )
    return no(at, FAILED)
  // After a link, `..` leads elsewhere than its text says: such a folder is
  // taken as the disk has it, once for every check (security review, 2026-12-28).
  const real = /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p.cwd) ? await nodeIO.realPath(p.cwd) : p.cwd
  if (real === undefined) return no(at, FAILED)
  const cwd: string = real
  // A subagent's events carry its parent's session (row 15).
  const session = p.session_id
  const root = await rootOf(cwd)

  if (at === 'session-start') {
    // `resume` and `compact` go on with a session: without its file, what it
    // removed is not known, and every later event fails closed.
    const resumed = p.source === 'resume' || p.source === 'compact'
    if (!startSession(root, 'codex', session, Date.now(), { resumed }).ok) return { kind: 'allow' }
    createKey(root, session)
    pruneCalls()
    await settleRecord(root)
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
    await g.load(cwd, homedir())
    const started = updateSession(
      root,
      'codex',
      session,
      (state) => {
        if (g.state === 'stopped') state.stopped = g.stoppedReason
        else delete state.stopped
        state.notices = [...new Set([...(state.notices ?? []), ...g.notices.splice(0)])]
      },
      Date.now()
    )
    if (started.ok) rememberSession(root, started.state, resumed)
    // At a compaction it may still be at work from the session's start.
    if (g.state === 'on' && !isIndexing(root))
      await g.indexProject(Date.now() + 15_000).catch(() => undefined)
    await settleRecord(root)
    if (g.state === 'on' && g.index?.state === 'indexing')
      startIndexing(PROGRAM, root, cwd, session)
    return { kind: 'allow' }
  }

  const tool = typeof p.tool_name === 'string' ? p.tool_name : ''
  const input = (p.tool_input ?? {}) as Payload

  // No payload carries the version (FR-019). The first prompt may come before
  // the log is written; a tool's never does.
  const seen =
    typeof p.transcript_path === 'string' ? codexSession(p.transcript_path)?.version : undefined
  if (seen ? newerThanVerified(seen, VERIFIED.codex) : at !== 'prompt')
    return no(at, seen ? versionNewer(seen.join('.')) : VERSION_UNREAD)

  await settleRecord(root)
  const opened = await openSession(root, cwd, session, false)
  if ('stopped' in opened) return no(at, opened.stopped)
  const { g, keep } = opened
  const budget = g.invocation()
  const deadline = Date.now() + 18_000

  // What the event learned is kept however it ends; a refusal stands.
  let kept: boolean
  let answer: Answer
  try {
    answer = await judge()
  } finally {
    kept = keep()
    // What this event saved itself is what the next one compares with.
    await settleRecord(root)
  }
  return kept || NO.has(answer.kind) ? answer : no(at, SAVE_FAILED)

  async function judge(): Promise<Answer> {
    if (at === 'prompt') {
      if (unknownTextField(p, PROMPT_FIELDS) !== undefined || typeof p.prompt !== 'string')
        return no(at, FAILED)
      return holdsCredential(p.prompt) ? no(at, PROMPT_CREDENTIAL) : { kind: 'allow' }
    }
    if (unknownTextField(p, TOOL_FIELDS) !== undefined || tool === '') return no(at, FAILED)
    return at === 'before-tool' ? before() : after()
  }

  function holdsCredential(text: string): boolean {
    g.learnTogether([text])
    return g.destroyed.values.some((v) => text.includes(v)) || g.destroyed.reshaped(text)
  }

  async function before(): Promise<Answer> {
    if (p.tool_target_is_remote === true) return no(at, REMOTE)
    const check = (e: ToolEvent) => g.beforeTool(e, budget)
    if (tool === 'Bash') {
      if (typeof input.command !== 'string') return no(at, FAILED)
      const kept = await g.keptFolder(cwd)
      if (kept !== undefined) return no(at, kept)
      const checked = await check({ tool: 'Bash', command: input.command })
      if ('deny' in checked) return no(at, checked.deny)
      const command = String(checked.args.command)
      const bare = command.replace(/['"\\]/g, '')
      if (TERMINAL_NAMED.test(bare.replace(/\/(?:\.?\/)+/g, '/'))) return no(at, TERMINAL)
      // shortcut: any command that names such a file, a read of it too; tell
      // reads apart if that gets in the way.
      if (command !== input.command && INSTRUCTIONS_NAMED.test(bare))
        return no(at, NO_NAME_IN_INSTRUCTIONS)
      if (!(await isComplete(command))) return no(at, NOT_COMPLETE)
      const id = saveCall({ session, root, cwd, command })
      return {
        kind: 'allow-with-args',
        args: { ...input, command: piped(id, { command, cwd }) },
      }
    }
    if (tool === 'apply_patch') {
      const patch = input.command
      const named = writtenPaths(tool, patch, cwd)
      if (typeof patch !== 'string' || !named?.length)
        return no(at, 'Veilio refused this patch: it cannot tell which files it writes.')
      const first = await check({ tool: 'Write', file_path: named[0], content: patch })
      if ('deny' in first) return no(at, first.deny)
      const restored = String(first.args.content)
      // Every file the patch writes, under its real name.
      const paths = writtenPaths(tool, restored, cwd)
      if (!paths?.length)
        return no(at, 'Veilio refused this patch: it cannot tell which files it writes.')
      for (const path of paths) {
        const checked = await check({ tool: 'Write', file_path: path, content: patch })
        if ('deny' in checked) return no(at, checked.deny)
        if (restored !== patch && (await instructionFile(path))) {
          const held = await readFile(path, 'utf8').catch(() => '')
          const names = [...patch.matchAll(/__[A-Z0-9_]+__\d+/g)].map(([ph]) => {
            const r = g.restoreWritten(ph, '')
            return 'deny' in r ? ph : r.text
          })
          if (names.some((name) => !held.includes(name))) return no(at, NO_NAME_IN_INSTRUCTIONS)
        }
      }
      return restored === patch
        ? { kind: 'allow' }
        : { kind: 'allow-with-args', args: { ...input, command: restored } }
    }
    if (tool === 'view_image') return no(at, NO_IMAGES)
    if (!tool.startsWith('mcp__') && !HARMLESS.test(tool))
      return no(at, `Veilio refused ${tool}: a tool it does not know.`)
    // Placeholders stay in an MCP tool's arguments, as on Claude Code by
    // default; one that names a file kept from the model is refused.
    const checked = await check({ tool, input: p.tool_input })
    return 'deny' in checked ? no(at, checked.deny) : { kind: 'allow' }
  }

  async function after(): Promise<Answer> {
    const result = p.tool_response
    if (tool === 'view_image') return no(at, NO_IMAGES)
    // An empty or missing result has nothing to mask.
    if (result === undefined || result === null || result === '') return { kind: 'allow' }
    // Codex's own words and the names the model gave its subagents: masked only
    // when something the session must not show is in them. Linear.
    if (HARMLESS.test(tool)) {
      const text = JSON.stringify(result)
      const names = new Set(Object.values(g.map))
      const known = (text.match(/[\p{L}\p{N}_$]+/gu) ?? []).some((word) => names.has(word))
      if (!known && !holdsCredential(text)) return { kind: 'allow' }
    }
    const shell = tool === 'Bash' && typeof result === 'string'
    // The filter masked it already: checked again, this finds only what the
    // command printed around the filter (security review, 2026-12-27).
    const command = filtered(input.command, session) ?? input.command
    const out = await g.afterTool(
      tool,
      tool === 'Bash' ? { tool, command } : { tool, input: p.tool_input },
      { result: shell ? { stdout: result } : result },
      deadline,
      budget
    )
    if ('deny' in out) return no(at, out.deny)
    const masked = shell ? (out.result as { stdout: string }).stdout : out.result
    // Nothing to mask: left as it is, so the model does not see it as failed.
    if (JSON.stringify(masked) === JSON.stringify(result)) return { kind: 'allow' }
    return {
      kind: 'replace-result',
      text: typeof masked === 'string' ? masked : JSON.stringify(masked),
    }
  }
}
