// The GitHub Copilot CLI adapter (spec 069 US1; contracts/adapters.md;
// live/copilot.md, recorded on Copilot 1.0.105).
//
// Copilot starts the hook program once per event. Its payloads carry no event
// name, so the moment is read from the fields each event has. What it allows:
// - before a tool, refuse or let it run - never rewrite the arguments, which
//   Copilot writes back into the conversation history (research R11);
// - after a tool, replace the result (`modifiedResult`); the files a write tool
//   wrote are restored on disk first (restore-on-disk.ts);
// - the prompt, rewritten whole (`modifiedTransformedPrompt`), also to block it.
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { VERIFIED, copilotVersion, newerThanVerified } from '../agent-version.ts'
import { Guard, type ToolEvent } from '../guard.ts'
import { FAILED, type Answer, type Moment } from '../hook/failclosed.ts'
import { nodeIO } from '../hook/node-io.ts'
import { STAMP, hash } from '../hook/stamp.ts'
import {
  alive,
  dropStash,
  readStash,
  restoreOnDisk,
  restoreText,
  stashBefore,
  stashMeta,
  sweepStashes,
  writtenPaths,
  type Check,
  type Stash,
} from '../restore-on-disk.ts'
import {
  hasDestroyed,
  isQuarantined,
  loadRemoved,
  loadSession,
  sessionPath,
  startSession,
  updateSession,
} from '../session-state.ts'
import {
  PLACEHOLDER,
  insideProject,
  linkMap,
  makeLinks,
  patchMovesPlaceholder,
  readLinks,
  realOf,
  relinkReplaced,
  removeLinks,
  resolvePlaceholders,
  shellRefusal,
  unmakeLinks,
  wordDir,
  type Plan,
} from '../placeholder-links.ts'
import { unknownTextField } from '../prompt-fields.ts'
import { isIndexing, rootOf, startIndexing, type OpenedForIndex } from './indexing.ts'

export const expresses: Partial<Record<Moment, readonly Answer['kind'][]>> = {
  'session-start': ['allow'],
  // No allow-with-args: R11.
  'before-tool': ['allow', 'refuse'],
  'after-tool': ['allow', 'replace-result', 'restore-on-disk', 'withhold'],
  prompt: ['allow', 'prompt', 'block-prompt'],
  // agentStop and sessionEnd: no tool is running, so files masked for a tool
  // that never ran are restored here (code review of T020).
  'turn-end': ['allow'],
  // postToolUseFailure: the error cannot be replaced (live/copilot.md row 8),
  // so the answer is empty; the files masked for the failed call go back.
  'tool-failed': ['allow'],
}

type Payload = Record<string, unknown>

// The fields of the recorded payloads (Copilot 1.0.105). Another one that
// holds text is one the guard cannot check, so the event is not passed on
// (spec 083's rule; T022m, and T022y2 for a tool event's own fields). `prompt` is the text as typed: the model is sent
// `transformedPrompt`.
const PROMPT_FIELDS = new Set(['sessionId', 'timestamp', 'cwd', 'prompt', 'transformedPrompt'])
const TOOL_FIELDS = new Set(['sessionId', 'timestamp', 'cwd', 'toolName', 'toolArgs', 'toolResult'])
const RESULT_FIELDS = new Set(['resultType', 'textResultForLlm'])
// Copilot 1.0.116 adds the call's id to a tool event (`call_` and hex digits,
// recorded live 2026-11-25). An id of that form is not text; anything else
// under that name is an unknown field like any other (T022z5).
const CALL_ID = /^[A-Za-z0-9_-]{1,200}$/
const unknownToolField = (p: Payload) =>
  unknownTextField(
    typeof p.toolCallId === 'string' && CALL_ID.test(p.toolCallId)
      ? { ...p, toolCallId: undefined }
      : p,
    TOOL_FIELDS
  )

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** Where a session's stashes are kept: under the home directory, never in the
 *  project, where a repository could plant one for a restore to write from
 *  (security review). The session id is hashed: it comes from the payload. */
export function stashDirFor(root: string, session: string): string {
  return join(homedir(), '.veilio', 'stash', short(root), `copilot-${short(session)}.stash`)
}

/** Where the credentials a session removed are kept (session-state.ts), beside its stashes. */
export const removedFileFor = (root: string, session: string): string =>
  stashDirFor(root, session).replace(/\.stash$/, '.removed')

/** Where a session's placeholder-named links are recorded (R13), beside its stashes. */
export const linksDirFor = (root: string, session: string): string =>
  stashDirFor(root, session).replace(/\.stash$/, '.links')

/** The words of a tool call that are paths holding a placeholder (R13):
 *  each is linked before the tool runs. */
function placeholderPaths(tool: string, args: unknown, cwd: string): string[] {
  const a = (args ?? {}) as Payload
  const strings = (v: unknown): string[] =>
    typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  const words =
    tool === 'bash'
      ? strings(a.command).flatMap((c) => c.split(/[\s'"`=:,;|&<>()]+/))
      : tool === 'apply_patch'
        ? (writtenPaths(tool, args, cwd) ?? [])
        : SEARCH.has(tool)
          ? [...strings(a.paths), ...strings(a.path), ...strings(a.glob)]
          : tool === 'glob'
            ? [...strings(a.pattern), ...strings(a.path)]
            : KNOWN.has(tool)
              ? strings(a.path)
              : []
  return words.filter((w) => PLACEHOLDER.test(w))
}

function eventOf(payload: unknown): Payload {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error('not a Copilot event')
  return payload as Payload
}

/** The event with the two fields every answer needs. `run` asks for them,
 *  not `moment`: without them the event still has a moment, so the hook
 *  answers that moment's refusal, where exit 2 passes the raw result (T022y2). */
function payloadOf(payload: unknown): Payload {
  const p = eventOf(payload)
  if (typeof p.sessionId !== 'string' || typeof p.cwd !== 'string')
    throw new Error('not a Copilot event')
  return p
}

/** The moment a payload's shape says, from the fields each recorded event has. A permission request,
 *  the untransformed prompt, a notification or a subagent's stop (`response`)
 *  is not handled. */
function shape(p: Payload): Moment {
  // A result is placed by `toolResult` alone, before anything is refused: an
  // event this cannot place ends the hook with exit 2, and Copilot then
  // passes the raw result on (T022m).
  if ('toolResult' in p) return 'after-tool'
  if ('hookName' in p || 'toolInput' in p || 'response' in p)
    throw new Error('a Copilot event this adapter does not handle')
  if ('error' in p) {
    // A failed tool, as recorded: the call it names, and the error as text.
    if (typeof p.toolName === 'string' && 'toolArgs' in p && typeof p.error === 'string')
      return 'tool-failed'
    throw new Error('a Copilot event this adapter does not handle')
  }
  if (typeof p.toolName === 'string' && 'toolArgs' in p) return 'before-tool'
  if (typeof p.transformedPrompt === 'string') return 'prompt'
  if (!('toolName' in p) && ('stopReason' in p || 'reason' in p)) return 'turn-end'
  // An interactive start has no initial prompt: `source` alone marks it.
  if ('source' in p && !('reason' in p) && !('stopReason' in p)) return 'session-start'
  throw new Error('a Copilot event this adapter does not handle')
}

// The events the installed hooks name on their command line (T022z2).
const EVENTS: Record<string, Moment> = {
  sessionStart: 'session-start',
  preToolUse: 'before-tool',
  postToolUse: 'after-tool',
  postToolUseFailure: 'tool-failed',
  userPromptTransformed: 'prompt',
  agentStop: 'turn-end',
  sessionEnd: 'turn-end',
}

/** The moment: the one the hook names, whatever the payload looks like (`run`
 *  refuses a payload of another shape), so it never rests on shape alone.
 *  With no name the adapter knows (a hook installed before the name was
 *  passed, an empty one, a newer Copilot's), the shape - never a throw for
 *  the name, which would end the hook with exit 2 and pass a raw result on
 *  (T022z7). A failed tool's shape is a tool call with an `error`, and its
 *  only answer is allow: read as the call, which the field check refuses
 *  (T022z2). */
const named = (event?: string): Moment | undefined =>
  event !== undefined && Object.hasOwn(EVENTS, event) ? EVENTS[event] : undefined

export function moment(payload: unknown, event?: string): Moment {
  const at = named(event) ?? shape(eventOf(payload))
  return at === 'tool-failed' && named(event) === undefined ? 'before-tool' : at
}

export function format(answer: Answer, payload: unknown, event?: string): unknown {
  const at = moment(payload, event)
  if (!(expresses[at] ?? []).includes(answer.kind))
    throw new Error(`Copilot cannot be given ${answer.kind} at ${at}`)
  switch (answer.kind) {
    case 'allow':
      return {}
    case 'refuse':
      // The hooks reference: the reason of a deny is permissionDecisionReason.
      return { permissionDecision: 'deny', permissionDecisionReason: answer.reason }
    case 'replace-result':
    case 'restore-on-disk':
      // An object: a bare string is ignored, and the raw result goes on (T021).
      return { modifiedResult: { resultType: 'success', textResultForLlm: answer.text } }
    case 'withhold':
      return { modifiedResult: { resultType: 'success', textResultForLlm: answer.reason } }
    case 'prompt':
      return { modifiedTransformedPrompt: answer.text }
    case 'block-prompt':
      // No block field was confirmed live: the prompt is replaced by the reason.
      return { modifiedTransformedPrompt: answer.reason }
    default:
      throw new Error(`Copilot cannot be given ${answer.kind}`)
  }
}

// The tools mapped below; any other one's result is withheld.
const KNOWN = new Set(['view', 'rg', 'grep', 'glob', 'bash', 'edit', 'create', 'apply_patch'])
// The content search: `rg`, or `grep` on the models given that one instead
// (Claude models, live/copilot.md 2026-11-25). No grep call is recorded: its
// arguments are read as rg's, the searched path under `path` or `paths`.
const SEARCH = new Set(['rg', 'grep'])
// The tools seen starting a subagent (live/copilot.md, 2026-11-25). It runs
// under a session id of its own, with no sessionStart: its prompt is blocked,
// its tools refused and its answer withheld, so it is refused before it starts.
const SUBAGENT = new Set(['task', 'search_code_subagent'])
const NO_SUBAGENT =
  'Veilio refused this: on Copilot a subagent runs outside the guarded session, so its prompt would be blocked and its answer withheld. Do this work yourself, in this session.'

// The files Copilot loads into its own prompt, where no hook masks them
// (audit of 2026-11-25): a real name restored into one would reach the model.
// By name at any depth and in any case: wider than what Copilot is known to
// load, never narrower.
const INSTRUCTION_FILE =
  /(?:^|\/)(?:agents(?:\.override)?|claude|gemini)\.md$|(?:^|\/)\.github\/(?:copilot-instructions\.md$|instructions\/)/i
const NO_NAME_IN_INSTRUCTIONS =
  'Copilot loads this file as instructions without masking, so a placeholder in it is not turned back into a real name the file did not hold'
/** Judged on the real path: a link to such a file is that file. */
export async function instructionFile(path: string): Promise<boolean> {
  return [path, await realOf(path)].some((x) => INSTRUCTION_FILE.test(x.replaceAll('\\', '/')))
}

/** Copilot's tool call as the guard's own events: what its checks run on.
 *  Null: arguments of a shape the checks cannot cover - refused. */
function eventsOf(tool: string, args: unknown, cwd: string): ToolEvent[] | null {
  const abs = (p: unknown) => (typeof p === 'string' ? (isAbsolute(p) ? p : resolve(cwd, p)) : p)
  const a = (args ?? {}) as Payload
  switch (tool) {
    case 'view':
      return [{ tool: 'Read', file_path: abs(a.path) }]
    case 'rg':
    case 'grep': {
      // How the result is printed, under the Grep tool's own names: the core
      // reads a content result by them (spec 074; T022j).
      // Copilot's rg numbers its lines only when asked to (`-n: true`); the
      // core's default is Claude Code's, numbered (audit of 2026-11-25, I2).
      // Taken from a kept session log: no hook payload without `-n` is recorded.
      const format = {
        ...Object.fromEntries(
          ['-A', '-B', '-C', 'output_mode'].filter((k) => k in a).map((k) => [k, a[k]])
        ),
        '-n': a['-n'] === true,
      }
      // Every path it searches is checked, not only the first (security review).
      // Under both keys, one would go unchecked: refused.
      if (a.paths !== undefined && a.path !== undefined) return null
      const where = a.paths ?? a.path
      // grep's own arguments are not recorded: whatever it carries beside
      // the ones read here is checked as an unknown tool's, so a raw-only
      // file under another key still refuses the call.
      const others = Object.fromEntries(
        Object.entries(a).filter(([k]) => !['pattern', 'path', 'paths', 'glob'].includes(k))
      )
      const rest: ToolEvent[] = tool === 'grep' ? [{ tool: 'copilot:grep', input: others }] : []
      if (where === undefined)
        return [{ tool: 'Grep', pattern: a.pattern, path: cwd, ...format }, ...rest]
      // One path may come as a string (T021). How Copilot would read one with
      // a comma, a space or a glob in it is not known, so only plain path
      // characters pass; a path starting with - could be read as an rg flag.
      const list =
        typeof where === 'string' ? (/^[A-Za-z0-9._/@+~-]+$/.test(where) ? [where] : null) : where
      if (!Array.isArray(list) || !list.every((x) => typeof x === 'string' && !x.startsWith('-')))
        return null
      return [
        ...(list as string[]).map((path) => ({
          tool: 'Grep',
          pattern: a.pattern,
          path: abs(path),
          ...format,
        })),
        ...rest,
      ]
    }
    case 'glob':
      return [{ tool: 'Glob', pattern: a.pattern, path: abs(a.path ?? cwd) }]
    case 'bash':
      return [{ tool: 'Bash', command: a.command }]
    case 'edit':
      return [
        { tool: 'Edit', file_path: abs(a.path), old_string: a.old_str, new_string: a.new_str },
      ]
    case 'create':
      return [{ tool: 'Write', file_path: abs(a.path), content: a.file_text }]
    case 'apply_patch':
      // Each file the patch writes, checked with the whole patch as its text.
      return (writtenPaths(tool, args, cwd) ?? []).map((path) => ({
        tool: 'Write',
        file_path: path,
        content: typeof args === 'string' ? args : '',
      }))
    default:
      // A tool with no mapping is checked as a tool with no policy: any
      // path-like argument naming a raw-only file refuses it (security review).
      // Prefixed so it can never be read as one of Claude Code's own tools.
      // The arguments sit under one key, so none can stand in for the
      // event's own fields (`tool`, or a key the guard skips).
      return [{ tool: `copilot:${tool}`, input: args }]
  }
}

/**
 * For the restore of a written file, beside the values learned from the
 * stash's session (checkFor): the strings in `texts` that
 * could be a credential the stash's session destroyed, to check against its
 * salted hashes: each word between spaces, with
 * the quotes, brackets and punctuation around it trimmed, and its pieces
 * between `=`, `:`, `,` and `;`. A credential may hold any character, so a
 * word is never cut at a character inside it.
 * shortcut: a value glued to other text (`id=…&key=VALUE` with no delimiter
 * we cut at) is not recognised; upgrade to hashing every window of each
 * destroyed value's length if a case shows.
 */
export function candidatesIn(texts: readonly string[]): string[] {
  const out = new Set<string>()
  const add = (w: string) => {
    const t = w.replace(/^[\s"'`([{<]+|[\s"'`)\]}>.,;:]+$/g, '')
    if (t.length >= 6) out.add(t)
  }
  for (const text of texts)
    for (const word of text.split(/\s+/)) {
      add(word)
      for (const piece of word.split(/[=:,;]/)) add(piece)
    }
  return [...out]
}

/** The file a line of rg or glob output names, or null when it names none. */
export function fileOfLine(line: string): string | null {
  const looksLikePath = (p: string) => /[/.]/.test(p) && !/\s/.test(p)
  const m = /^(.+?):\d+(?::|$)/.exec(line) ?? /^(.+?)-\d+-/.exec(line)
  if (m && looksLikePath(m[1]!)) return m[1]!
  const bare = line.trim()
  return bare !== '' && bare !== '--' && looksLikePath(bare) ? bare : null
}

const SAVE_FAILED = 'Veilio could not save what this session must keep redacted.'
// Approved 2026-12-20 (strings.md rows 57, 58; T022w, FR-019).
const VERSION_UNREAD = 'could not read the Copilot version'
const VERSION_UNREAD_NEXT = 'check that copilot --version runs, then start a new session'
const versionNewer = (seen: string) =>
  `Copilot ${seen} is newer than ${VERIFIED.copilot}, the version this guard was verified on; update Veilio when a release verifies it, or go back to Copilot ${VERIFIED.copilot}`
const NO = new Set<Answer['kind']>(['refuse', 'withhold', 'block-prompt'])

/** The fail-closed answer, with a reason. */
function no(at: Moment, reason: string): Answer {
  if (at === 'before-tool') return { kind: 'refuse', reason }
  if (at === 'after-tool') return { kind: 'withhold', reason }
  if (at === 'prompt') return { kind: 'block-prompt', reason }
  return { kind: 'allow' }
}

// Each process loads the guard again, and says its notices again: the
// session keeps each one once (T022t).
const noteOf = (g: Guard) => (state: { notices?: string[] }) => {
  state.notices = [...new Set([...(state.notices ?? []), ...g.notices.splice(0)])]
}

/** Saves what `g` learned into the session; false when it could not. */
const keepSession = (g: Guard, session: string, removedFile: string): boolean =>
  updateSession(
    g.root,
    'copilot',
    session,
    (state, mark, quarantine) => {
      for (const value of g.destroyed.learned) mark(value)
      for (const [own, name] of g.quarantined) quarantine(name, own)
      // ...and what it showed, for the events after this one (T022d). Merged,
      // so a parallel event's entries stay; a name quarantined since it was
      // shown is dropped, or it would stay in the project as written: here,
      // or by a parallel event whose quarantine is only in the file.
      const held = new Set(g.quarantined.map(([, name]) => name))
      state.shown = Object.fromEntries(
        Object.entries({ ...state.shown, ...g.shownNames() }).filter(
          ([, name]) => !held.has(name) && !isQuarantined(state, name)
        )
      )
      noteOf(g)(state)
    },
    Date.now(),
    removedFile
  ).ok

/** The session for one batch of the index that goes on in the background
 *  (indexing.ts): as an event opens it, knowing what the session removed. */
export async function openForIndex(cwd: string, session: string): Promise<OpenedForIndex> {
  const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
  await g.load(cwd, homedir())
  if (g.state === 'stopped') return { stopped: String(g.stoppedReason) }
  const loaded = loadSession(g.root, 'copilot', session)
  if (!loaded.ok) return { stopped: loaded.reason }
  if (loaded.state.stopped !== undefined) return { stopped: loaded.state.stopped }
  const removedFile = removedFileFor(g.root, session)
  const removed = loadRemoved(removedFile, loaded.state)
  if (!removed.ok) return { stopped: removed.reason }
  g.destroyed.learn(removed.values)
  g.restoreQuarantine(removed.quarantined)
  g.rememberShown(loaded.state.shown ?? {})
  return { g, keep: () => keepSession(g, session, removedFile) }
}

export async function run(payload: unknown, event?: string): Promise<Answer> {
  const at = moment(payload, event)
  const p = payloadOf(payload)
  // The named event and the payload's shape must agree (T022z2).
  if (named(event) !== undefined) {
    let seen: Moment | null = null
    try {
      seen = shape(p)
    } catch {
      // not a shape this adapter knows
    }
    if (seen !== at) return no(at, FAILED)
  }
  const cwd = p.cwd as string
  const session = p.sessionId as string
  const deadline = Date.now() + 3_500
  const g = new Guard(nodeIO, {
    rawOnly: [],
    mcpRestore: [],
    savedIndex: { hash, stamp: STAMP, elsewhere: isIndexing(await rootOf(cwd)) },
  })
  // A bare cd follows CDPATH: Copilot's shell has the environment the hook has.
  if (process.env.CDPATH) g.cdpath = { value: process.env.CDPATH }
  await g.load(cwd, homedir())

  const note = noteOf(g)
  const stashDir = stashDirFor(g.root, session)
  const linksDir = linksDirFor(g.root, session)
  // Every file a stash names lies inside the project, or nothing of it is
  // written: judged on real paths, so a symlinked folder that leads out of the
  // project is outside it (code review).
  const realRoot = await realpath(g.root).catch(() => g.root)
  const inProject = async (before: Stash) => {
    for (const path of before.keys())
      if (!(await insideProject(realRoot, resolve(path)))) return false
    return true
  }
  // Whether restoring `text` would write a real name that `held` does not hold.
  const gains = (text: string, held: string) =>
    (text.match(new RegExp(PLACEHOLDER.source, 'g')) ?? []).some((ph) => {
      const r = g.restoreWritten(ph, '')
      return !('deny' in r) && r.text !== ph && !held.includes(r.text)
    })
  // The check a written file passes before its real names go back (R11): the
  // strict restore, and never a credential this session destroyed.
  const restoreCheck =
    (state: Parameters<typeof hasDestroyed>[0]): Check =>
    async (path, now, original) => {
      const restoredText = g.restoreWritten(now, original)
      if ('deny' in restoredText) return restoredText
      if ((await instructionFile(path)) && gains(now, original))
        return { deny: NO_NAME_IN_INSTRUCTIONS }
      const back = candidatesIn([restoredText.text]).filter(
        (w) => !now.includes(w) && hasDestroyed(state, w)
      )
      if (back.length)
        return {
          deny: 'a placeholder in it stands for a credential Veilio removed, which is never written back',
        }
      return restoredText
    }
  // Without a readable session, nothing written is trusted: each file goes
  // back to its bytes from before the tool.
  const putBack: Check = async () => ({ deny: 'Veilio could not check it' })
  // A stash belongs to the Copilot process that made it (the hooks' parent).
  // At a turn's end none of that process's tools is running; a stash of a
  // process that has exited is no one's (code review: not by age).
  const dead = (owner: number | null) => owner !== null && !alive(owner)
  const mine = (owner: number | null) => owner === process.ppid || dead(owner)
  // Each stash is checked against the state of the session that made it.
  // What that session removed is learned first, so a removed value glued to
  // other text is caught (T022z1, and T022z7 for the sweeps); `shown`: what it
  // showed too, for this session's own stash. Any doubt: the file goes back.
  const checkFor = (made: string | null, shown = false): Check => {
    if (made === null || g.state === 'stopped') return putBack
    const state = loadSession(g.root, 'copilot', made)
    const removed = state.ok && loadRemoved(removedFileFor(g.root, made), state.state)
    if (!state.ok || !removed || !removed.ok) return putBack
    g.destroyed.learn(removed.values)
    if (shown) g.rememberShown(state.state.shown ?? {})
    return restoreCheck(state.state)
  }

  if (at === 'turn-end') {
    await sweepStashes(stashDir, checkFor, mine, inProject, { temps: true })
    // The model uses the links across turns: they go when the session ends.
    if ('reason' in p) await removeLinks(linksDir, (owner) => mine(owner), g.root)
    return { kind: 'allow' }
  }

  const tool = typeof p.toolName === 'string' ? p.toolName : ''
  const args = p.toolArgs
  // One stash per call: the events before and after a tool carry the same
  // name and arguments, and each runs in a process of its own.
  const stash = {
    dir: stashDir,
    session,
    key: createHash('sha256')
      .update(`${tool}\0${JSON.stringify(args ?? null)}`)
      .digest('hex')
      .slice(0, 32),
  }

  if (at === 'tool-failed') {
    // The tool ran and failed, so no postToolUse follows (T022y3): the files
    // masked for it go back now, or they would hold placeholders for the rest
    // of the turn and the corrected edit would be refused. Only this call's
    // stash: another tool of the turn may still be running. A file the tool
    // changed before it failed is restored as after a tool, all or nothing,
    // with what this session removed and showed (T022z1).
    const before = await readStash(stash)
    if (before) {
      if (await inProject(before)) {
        const made = (await stashMeta(stash))?.session ?? null
        await restoreOnDisk(before, checkFor(made === session ? made : null, true))
      }
      await dropStash(stash)
    }
    return { kind: 'allow' }
  }

  if (at === 'session-start') {
    // Only a new session starts a fresh state file; a resumed one whose file is
    // gone fails closed (what it destroyed is not known).
    // `startup` and `new` begin a session; `resume` (or anything else) continues one.
    const started = startSession(g.root, 'copilot', session, Date.now(), {
      resumed: p.source !== 'new' && p.source !== 'startup',
    })
    // Copilot updates itself after the install (FR-019, T022w): a newer minor
    // than the verified one, or one that cannot be read, stops the guard for
    // the session. Bounded, so the hook answers in time: 3 s is twice a cold
    // start (1.36 s idle, past 1.5 s under load, bench of 2026-12-20) and well
    // inside the hook's 5 s deadline.
    const version = started.ok ? await copilotVersion(3_000) : null
    const versionStop =
      version === null
        ? undefined
        : 'error' in version
          ? `${VERSION_UNREAD} (${version.error}); ${VERSION_UNREAD_NEXT}`
          : newerThanVerified(version.seen, VERIFIED.copilot)
            ? versionNewer(version.seen.join('.'))
            : undefined
    // What the plugin shows on screen at its start (T022t). No recorded run
    // shows a sessionStart answer reaching the person: kept for `veilio guard
    // status` instead.
    const kept = started.ok
      ? updateSession(
          g.root,
          'copilot',
          session,
          (state) => {
            if (versionStop !== undefined) state.stopped = versionStop
            else if (g.state === 'stopped') state.stopped = g.stoppedReason
            else delete state.stopped
            note(state)
          },
          Date.now()
        )
      : undefined
    // A stop that could not be written (the lock held past the wait) must not
    // leave a session that runs: without its file every later event fails closed.
    if (versionStop !== undefined && kept?.ok === false)
      await rm(sessionPath(g.root, 'copilot', session), { force: true }).catch(() => undefined)
    // A Copilot killed mid-turn left its stashes: restored here once the
    // process that made them has exited, this session's or another's.
    const stashes = dirname(stashDir)
    for (const name of await readdir(stashes).catch(() => [] as string[]))
      if (name.endsWith('.stash'))
        await sweepStashes(join(stashes, name), checkFor, dead, inProject)
      else if (name.endsWith('.links')) await removeLinks(join(stashes, name), dead, g.root)
      else if (
        name.includes('.removed') &&
        join(stashes, name) !== removedFileFor(g.root, session)
      ) {
        // Written at each of its session's events: a day untouched, like the
        // session file itself (session-state.ts), and its session is over. A
        // write cut short left a `.tmp` beside it, removed the same way.
        // Only a regular file, and one that cannot be removed does not stop
        // the sweep (T022z4).
        const st = await lstat(join(stashes, name)).catch(() => null)
        if (st?.isFile() && Date.now() - st.mtimeMs > 24 * 3600_000)
          await rm(join(stashes, name), { force: true }).catch(() => undefined)
      }
    // As the plugin does: the files changed since the index was saved are
    // indexed now, within the hook's time; the rest when a result needs them.
    if (started.ok && g.state === 'on' && versionStop === undefined) {
      if (!isIndexing(g.root)) await g.indexProject(deadline).catch(() => undefined)
      if (g.index?.state === 'indexing') startIndexing('copilot', g.root, cwd, session)
    }
    return { kind: 'allow' }
  }
  if (g.state === 'stopped') return no(at, `Veilio guard stopped: ${g.stoppedReason}.`)
  let loaded = loadSession(g.root, 'copilot', session)
  // Copilot 1.0.116 starts the first prompt's hook beside the session start's
  // (live run, 2026-11-25): a prompt that finds no state waits up to a second
  // for it before it is blocked (T022z5).
  for (let i = 0; at === 'prompt' && !loaded.ok && i < 10; i++) {
    await new Promise((done) => setTimeout(done, 100))
    loaded = loadSession(g.root, 'copilot', session)
  }
  if (!loaded.ok)
    return no(
      at,
      `Veilio could not read this session's state (${loaded.reason}). Start a new Copilot session.`
    )
  // A guard stopped at the session's start stays stopped for the session.
  if (loaded.state.stopped !== undefined)
    return no(at, `Veilio guard stopped: ${loaded.state.stopped}.`)
  // A credential destroyed earlier in this session stays destroyed, in any
  // form the core recognises: this process learns each one before it reads
  // anything (T022y7).
  const removedFile = removedFileFor(g.root, session)
  const removed = loadRemoved(removedFile, loaded.state)
  if (!removed.ok)
    return no(
      at,
      `Veilio could not read this session's state (${removed.reason}). Start a new Copilot session.`
    )
  g.destroyed.learn(removed.values)
  // ...and a name quarantined for holding one keeps its placeholder (T022u).
  g.restoreQuarantine(removed.quarantined)
  const held = loaded.state
  g.rememberShown(held.shown ?? {})
  const budget = g.invocation()

  // ...and one destroyed now is kept for the rest of the session. If that
  // cannot be saved, nothing of this event is passed on.
  const keep = () => keepSession(g, session, removedFile)

  // T022p: what the event learned is kept however it ends, a withheld result
  // included; a refusal stands, anything else is refused when it cannot be.
  let kept: boolean
  let answer: Answer
  try {
    answer = await toolEvent()
  } finally {
    kept = keep()
  }
  return kept || NO.has(answer.kind) ? answer : no(at, SAVE_FAILED)

  async function toolEvent(): Promise<Answer> {
    if (at === 'prompt') {
      if (unknownTextField(p, PROMPT_FIELDS) !== undefined) return no(at, FAILED)
      const text = p.transformedPrompt as string
      const state = g.index?.state
      if (state === 'new' || state === 'indexing')
        await g.indexProject(deadline, budget).catch(() => undefined)
      const [scan] = g.learnTogether([text])
      await g.learnRuleNames([text], budget)
      const masked = g.applyText(text, 'prompt', scan, budget)
      return { kind: 'prompt', text: masked }
    }

    if (at === 'before-tool') {
      if (SUBAGENT.has(tool)) return { kind: 'refuse', reason: NO_SUBAGENT }
      if (unknownToolField(p) !== undefined) return no(at, FAILED)
      // A path holding placeholders is followed to its real file (R13); the
      // links it needs are made only once every check below has passed.
      const named = placeholderPaths(tool, args, cwd)
      const plans: Plan[] = []
      for (const word of named) {
        // T022R2: from the folder the command names (a leading cd, --root).
        const from = tool === 'bash' ? wordDir(String((args as Payload).command), word) : ''
        const walk = await resolvePlaceholders(
          join(from, word),
          cwd,
          (seg) => {
            const r = g.restoreWritten(seg, '')
            return 'deny' in r ? null : r.text
          },
          g.root
        )
        if ('deny' in walk) return { kind: 'refuse', reason: `Veilio refused this: ${walk.deny}.` }
        // The core below reads the command's words from the session's folder.
        if (from !== '' && (await g.isRawOnlyPath(walk.real)))
          return {
            kind: 'refuse',
            reason: `Veilio keeps ${word} away from the model. Ask the user for what you need from it.`,
          }
        // Raw-only is judged by the core check below, on the restored path's real file.
        plans.push(...walk.plan)
      }
      if (named.length && tool === 'bash') {
        const why = shellRefusal(String((args as Payload | null)?.command ?? ''))
        if (why) return { kind: 'refuse', reason: `Veilio refused this: ${why}.` }
      }
      if (tool === 'apply_patch' && typeof args === 'string' && patchMovesPlaceholder(args))
        return {
          kind: 'refuse',
          reason:
            'Veilio cannot delete or rename a file by its placeholder name; ask the user to do it.',
        }
      const link = async (): Promise<{ made: Plan[] } | { deny: string }> =>
        plans.length ? makeLinks(plans, { root: g.root, dir: linksDir }) : { made: [] }
      const events = eventsOf(tool, args, cwd)
      if (events === null)
        return {
          kind: 'refuse',
          reason: 'Veilio refused this: its arguments are not in a form it can check.',
        }
      for (const event of events) {
        const checked = await g.beforeTool(event, budget)
        if ('deny' in checked) return { kind: 'refuse', reason: checked.deny }
      }
      const writes = writtenPaths(tool, args, cwd)
      // A patch whose files cannot be named was checked against none of them;
      // one that names no file at all likewise (T022y4).
      if ((writes === null || writes.length === 0) && tool === 'apply_patch')
        return {
          kind: 'refuse',
          reason: 'Veilio refused this patch: it cannot tell which files it writes.',
        }
      // An edit or a create likewise (T022x): neither is recorded, and one that
      // names its file another way than `path` was checked against no file.
      if (writes === null && (tool === 'edit' || tool === 'create'))
        return {
          kind: 'refuse',
          reason: 'Veilio refused this edit: it cannot tell which file it writes.',
        }
      if (writes === null) {
        // The files it writes cannot be named, so they could not be restored:
        // with a placeholder in it, it would write the placeholder (R11).
        // A shell command's placeholders were all linked above (R13), or it was refused.
        if (
          tool !== 'bash' &&
          PLACEHOLDER.test(typeof args === 'string' ? args : JSON.stringify(args ?? null))
        )
          return {
            kind: 'refuse',
            reason:
              'Veilio refused this: it holds a placeholder, and on Copilot the real name cannot be put into a command or a tool it cannot follow. Ask the user to run it.',
          }
        const linked = await link()
        if ('deny' in linked)
          return { kind: 'refuse', reason: `Veilio refused this: ${linked.deny}.` }
        return { kind: 'allow' }
      }
      if (writes.length > 0) {
        // Only a file in the project is masked and restored (code review).
        if (!(await inProject(new Map(writes.map((w) => [w, { original: null, baseline: null }])))))
          return {
            kind: 'refuse',
            reason:
              'Veilio refused this edit: it writes a file outside the project, which Veilio cannot restore.',
          }
        // No real name goes into a file Copilot loads unmasked (T022y6); the
        // restore's own check holds the same line for what the arguments do not show.
        const written = typeof args === 'string' ? args : JSON.stringify(args ?? null)
        for (const path of writes)
          if (
            (await instructionFile(path)) &&
            gains(written, await readFile(path, 'utf8').catch(() => ''))
          )
            return {
              kind: 'refuse',
              reason: `Veilio refused this edit: ${NO_NAME_IN_INSTRUCTIONS}; leave the placeholder out or ask the user to write it.`,
            }
        // Every check passed: the links (R13), then the files masked for the tool.
        const linked = await link()
        if ('deny' in linked)
          return { kind: 'refuse', reason: `Veilio refused this: ${linked.deny}.` }
        const made = linked.made
        // The edit's text matches the file as the model saw it: masked (R11).
        let stashed: Awaited<ReturnType<typeof stashBefore>>
        try {
          stashed = await stashBefore(writes, stash, (path, text) =>
            g.maskForEdit(path, text, deadline, budget)
          )
        } catch (err) {
          // stashBefore undoes its own work when cut short (security review).
          await unmakeLinks(made, { root: g.root, dir: linksDir })
          return {
            kind: 'refuse',
            reason: `Veilio refused this edit: ${err instanceof Error ? err.message : 'its files could not be prepared'}.`,
          }
        }
        // Masking may have destroyed a credential: kept for the rest of the
        // session, or the tool does not run (security review).
        if (!keep()) {
          // Refused, so the tool will not run: its files go back now.
          await restoreOnDisk(stashed, putBack)
          await dropStash(stash)
          await unmakeLinks(made, { root: g.root, dir: linksDir })
          return {
            kind: 'refuse',
            reason: SAVE_FAILED,
          }
        }
        return { kind: 'allow' }
      }
      const linked = await link()
      if ('deny' in linked)
        return { kind: 'refuse', reason: `Veilio refused this: ${linked.deny}.` }
      return { kind: 'allow' }
    }

    // After the tool.
    const result = (p.toolResult ?? {}) as Payload
    // Without its arguments the call cannot be read as any tool's (T022m).
    if (
      !('toolArgs' in p) ||
      unknownToolField(p) !== undefined ||
      unknownTextField(result, RESULT_FIELDS) !== undefined
    )
      return no(at, FAILED)
    const text = result.textResultForLlm
    if (typeof text !== 'string') return no(at, 'Veilio withheld this result: it is not text.')
    const writes = writtenPaths(tool, args, cwd)
    // The session's links, read once ([] when the folder is absent). A tool
    // that replaced one with its own file: back onto the real file, only
    // through the strict restore.
    const links = await readLinks(linksDir)
    // The stash of this call's files, read once: the relink and the restore
    // below both judge a file against its own original.
    const before = writes && writes.length > 0 ? await readStash(stash) : null
    const relinked = links.length
      ? await relinkReplaced(links, (link, t) =>
          restoreText(
            link,
            t,
            before?.get(link) ?? { original: null, baseline: null },
            restoreCheck(held)
          )
        )
      : []
    let notes: string[] = relinked.map(
      (x) => `Veilio put ${x.path} back as it was; it was not written: ${x.reason}`
    )
    let restored = false
    if (writes && writes.length > 0) {
      if (!before || !(await inProject(before)))
        return no(
          at,
          'Veilio withheld this result: it has no record of the files from before the tool ran, so it could not restore them. They may hold placeholders.'
        )
      const r = await restoreOnDisk(before, restoreCheck(held))
      // Only once every file is done: a restore cut short is finished at the turn's end.
      await dropStash(stash)
      restored = true
      notes = [
        ...notes,
        ...r.putBack.map(
          (x) => `Veilio put ${x.path} back as it was; it was not written: ${x.reason}`
        ),
      ]
    }
    // A search whose paths could not be read (refused before it ran, unless
    // the hook failed open) is still masked as a search, not as shell output.
    const events =
      eventsOf(tool, args, cwd) ??
      (SEARCH.has(tool)
        ? [{ tool: 'Grep', pattern: (args as Payload | null)?.pattern, path: cwd }]
        : [])
    const known = KNOWN.has(tool)
    let masked: string
    if (tool === 'view' && events[0]) {
      const path = String(events[0].file_path)
      const lines = text.split('\n').length
      const out = await g.afterTool(
        'Read',
        events[0],
        {
          result: {
            type: 'text',
            file: {
              filePath: path,
              content: text,
              numLines: lines,
              startLine: 1,
              totalLines: lines,
            },
          },
        },
        deadline,
        budget
      )
      if ('deny' in out) return { kind: 'withhold', reason: out.deny }
      masked = String((out.result as { file?: { content?: unknown } })?.file?.content ?? '')
    } else if (known) {
      const event = events[0] ?? { tool: 'Bash', command: '' }
      let shown = text
      if (SEARCH.has(tool) || tool === 'glob') {
        // Copilot returns matches as one text, so a line naming a raw-only file
        // is dropped here, as the guard drops it from Claude Code's (code review).
        const kept: string[] = []
        let dropped = 0
        // Each line names its file (path:N:text, path-N-text, path:N, a bare
        // path), or follows the last heading (rg's heading mode). Failing closed
        // (security reviews): a raw-only path starts a dropped block whether or
        // not it is on disk; in heading mode a block ends only at a blank line,
        // so a content line that looks like a path cannot end it; a numbered
        // line never changes the file; any line naming a raw-only path is
        // dropped whatever block it is in.
        const abs = (path: string) => (isAbsolute(path) ? path : resolve(cwd, path))
        const rawOnly = new Map<string, Promise<boolean>>()
        const onDisk = new Map<string, Promise<boolean>>()
        const isRaw = (p: string) => {
          const a = abs(p)
          if (!rawOnly.has(a)) rawOnly.set(a, g.isRawOnlyPath(a))
          return rawOnly.get(a)!
        }
        const exists = (p: string) => {
          const a = abs(p)
          if (!onDisk.has(a)) onDisk.set(a, nodeIO.exists(a))
          return onDisk.get(a)!
        }
        let inRawOnly = false
        let headings = false
        let boundary = true
        // A line listing a link (R13) beside the same line for its real file is
        // the same match twice: the link's is dropped.
        const linkTo = linkMap(links)
        const lines = new Set(text.split('\n'))
        const twin = (line: string) => {
          const path = fileOfLine(line.trim())
          const real = path === null ? undefined : linkTo.get(abs(path))
          if (real === undefined) return false
          return lines.has(line.replace(path!, isAbsolute(path!) ? real : relative(cwd, real)))
        }
        // A twin heading (rg heading mode) drops its whole block, to the next blank line.
        let twinBlock = false
        for (const line of text.split('\n')) {
          if (twinBlock && line.trim() !== '') continue
          twinBlock = false
          if (twin(line)) {
            twinBlock = SEARCH.has(tool) && fileOfLine(line.trim()) === line.trim()
            continue
          }
          if (Date.now() > deadline)
            return {
              kind: 'withhold',
              reason: 'Veilio withheld a search result it could not check in time.',
            }
          if (line.trim() === '' || line === '--') {
            if (line.trim() === '') boundary = true
            kept.push(line)
            continue
          }
          const bare = line.trim()
          const isHeading = SEARCH.has(tool) && fileOfLine(bare) === bare
          if (isHeading) headings = true
          const path = isHeading ? bare : /^\d+[:-]/.test(line) ? null : fileOfLine(line)
          if (tool === 'glob') inRawOnly = false
          if (path !== null) {
            if (await isRaw(path)) inRawOnly = true
            else if ((!inRawOnly || boundary || !headings) && (await exists(path)))
              inRawOnly = false
          }
          boundary = false
          let named = false
          for (const word of line.split(/[\s:'"=]+/))
            if (/[/.]/.test(word) && (await isRaw(word))) {
              named = true
              break
            }
          if (inRawOnly || named) dropped++
          else kept.push(line)
        }
        shown = kept.join('\n')
        if (dropped)
          notes.push(`Veilio removed ${dropped} line(s) from files it keeps from the model.`)
      }
      // An rg result in content mode is handed over as the Grep tool's own, so
      // the core reads its lines as their files' text (spec 074 pass 2; T022j).
      // One path is the event's; several are none, or the first would be read
      // as the one file searched.
      const content = SEARCH.has(tool) && event.output_mode === 'content'
      // The shell's output likewise, as the Bash tool's stdout: one plain grep
      // or rg is read as its files' text unless its own command moved the shell
      // first. No earlier call has: a cd does not outlive its call on Copilot
      // (live/copilot.md, 2026-11-25), and each event is a new guard.
      const field = content ? 'content' : tool === 'bash' ? 'stdout' : null
      const out = await g.afterTool(
        event.tool,
        content && events.filter((e) => e.tool === 'Grep').length > 1
          ? { ...event, path: undefined }
          : event,
        {
          result: content
            ? { mode: 'content', content: shown }
            : field
              ? { [field]: shown }
              : shown,
        },
        deadline,
        budget
      )
      if ('deny' in out) return { kind: 'withhold', reason: out.deny }
      masked = String(field ? (out.result as Record<string, unknown>)[field] : out.result)
    } else {
      return {
        kind: 'withhold',
        reason: `Veilio withheld the result of ${tool || 'a tool'}: a tool it does not know.`,
      }
    }
    if (notes.length) masked += `\n${g.applyText(notes.join('\n'), 'result', undefined, budget)}`
    return restored && writes
      ? { kind: 'restore-on-disk', paths: writes, text: masked }
      : { kind: 'replace-result', text: masked }
  }
}
