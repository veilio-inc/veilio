// veilio-guard: keeps the project's real identifiers and secrets away from the
// model in Claude Code (spec 033). Wiring only - the decisions are in
// ../vendor/guard/guard.ts (packages/guard/src), and contracts/mod.md lists every event handled here.
//
// Every hook that scrubs has a .catch handler that answers with a constant:
// when scrubbing throws or overruns, the result is withheld, the prompt is not
// sent, the reminder is left out. Nothing in a handler can fail.
import {
  Guard,
  PROMPT_FAILED,
  WITHHELD_FAILED,
  type GuardIO,
  type ToolEvent,
} from '../vendor/guard/guard.ts'
import { bandText, MODEL_NOTE, statusText, stillStopped } from '../vendor/guard/ui.ts'
import { deepRewrite } from '../vendor/guard/fields.ts'
import {
  attachedNotice,
  COMMAND_LINE_REFUSED,
  KNOWN_COMMAND_FIELDS,
  maskedNames,
  unknownFieldRefusal,
  unknownTextField,
  unseenPromptRefusal,
} from '../vendor/guard/prompt-fields.ts'
import {
  commandRows,
  configDirOf,
  ListingCache,
  listingKind,
  parsePublicMarketplaces,
  publicEntries,
  type PublicMarketplace,
} from '../vendor/guard/listings.ts'
import type { AgentOfferInput, Host, Next, On, HookEvent } from '../vendor/guard/host.ts'

type Options = { rawOnly?: string[]; mcpRestore?: string[]; publicMarketplaces?: unknown[] }

// Spec 050 T002: session.start has the 10 s HookBudget; 6 s of it indexes the
// project. A tool result keeps 2 s of its budget for masking.
const START_MS = 6_000
const SLICE_MS = 250
const MASK_RESERVE_MS = 2_000
// Code review of d705b14: reading a listing's provenance has a deadline of
// its own, well inside the hook's budget. Past it, or on any failure, the
// listing goes fully masked; it is never left out.
const LISTING_MS = 300
// What /veilio takes (its handler below): anything else is a status request.
const VEILIO_SWITCHES: ReadonlySet<string> = new Set(['', 'on', 'off'])

function deadline<K extends HookEvent>(next: Next<K>, cap = Infinity): number {
  const left = Number(next?.budget?.remainingMs ?? 8_000) - MASK_RESERVE_MS
  return Date.now() + Math.max(0, Math.min(cap, left))
}

let guard: Guard | null = null
let loading: Promise<Guard> | null = null
let config: { rawOnly: string[]; mcpRestore: string[] } = { rawOnly: [], mcpRestore: [] }
// Guard decision 1: the offers the engine made since the last agent listing,
// each recorded once it is made: the provenance of the next listing's
// entries (vendor/guard/listings.ts). A listing round takes them and starts afresh.
const offers = new Map<string, AgentOfferInput>()
// Marketplaces the user pins as public in the plugin's own settings (never a
// project's .veilio/guard.json), each with its source; entries without one
// are ignored, and said once.
let pinned: PublicMarketplace[] = []
let ignored: string[] = []
let saidIgnored = false
// Spec 083 (strings.md #5): attachments are named once a session.
let saidAttached = false
// Spec 078 (bench only): when VEILIO_GUARD_TIMING names a file, the guard's
// time per afterTool call is written there, one `after\t<ms>` line each. Read
// once; unset, nothing is kept or written.
let timingFile: Promise<string | undefined> | null = null
const timings: string[] = []
async function recordTiming($: Host, ms: number): Promise<void> {
  timingFile ??= $.env.get('VEILIO_GUARD_TIMING').catch(() => undefined)
  const file = await timingFile
  if (!file) return
  timings.push(`after\t${ms}`)
  await $.fs.write(file, `${timings.join('\n')}\n`).catch(() => undefined)
}

// What was read of the plugin cache, by file and mtime, for the session.
const listingCache = new ListingCache()

// The public entries of a skill or agent listing, by the engine's word and
// the plugin cache, within LISTING_MS. Anything that fails or is late leaves
// none: the listing is then masked as a whole.
async function listingEntries($: Host, kind: 'skills' | 'agents'): Promise<string[]> {
  const round = kind === 'agents' ? [...offers.values()] : []
  if (kind === 'agents') offers.clear()
  if (!saidIgnored && ignored.length > 0) {
    saidIgnored = true
    $.ui.log(
      `Veilio ignored publicMarketplaces entries with no source: ${ignored.join(', ')}. ` +
        'Write each as <name>=<source>, such as acme=github:acme/plugins.'
    )
  }
  const io = {
    read: (path: string) => $.fs.read(path),
    mtime: (path: string) => $.fs.stat(path).then((s) => s.mtimeMs),
  }
  const work = (async () => {
    const [dir, home, profile, commands] = await Promise.all([
      $.env.get('CLAUDE_CONFIG_DIR'),
      $.env.get('HOME'),
      $.env.get('USERPROFILE'),
      kind === 'skills' ? $.command.list() : undefined,
    ])
    const configDir = configDirOf({ CLAUDE_CONFIG_DIR: dir, HOME: home, USERPROFILE: profile })
    const installed = await listingCache.installedInCache(io, configDir, pinned)
    const given = kind === 'skills' ? { commands: commandRows(commands) } : { offers: round }
    return publicEntries(kind, given, installed, io, listingCache)
  })().catch((): string[] => [])
  const late = $.clock.sleep(LISTING_MS).then((): string[] => [])
  return Promise.race([work, late]).catch((): string[] => [])
}

/** `git ls-files -z` in `root`, or null. Review round 1 #2: the repository's
 *  config cannot start a program (core.fsmonitor). Cut short by the host
 *  (4 MiB, a large repository; round 3 #3): the whole listing keeps what
 *  came, less the last entry, which may be cut; a pathspec listing is none. */
function gitList($: Host, root: string, pathspec: readonly string[]): Promise<string[] | null> {
  return $.process
    .run(['git', '-c', 'core.fsmonitor=false', 'ls-files', '-z', ...pathspec], { cwd: root })
    .then(
      (r) => {
        if (r.exitCode !== 0) return null
        const files = r.stdout.split('\0').filter(Boolean)
        if (!r.isStdoutTruncated) return files
        return pathspec.length > 0 ? null : files.slice(0, -1)
      },
      () => null
    )
}

// The guard is loaded by whichever event comes first: the first prompt's
// context can arrive before session.start has finished.
async function ready($: Host): Promise<Guard> {
  if (guard) return guard
  if (!loading) {
    const windows = $.env.get('OS').then(
      (os) => os === 'Windows_NT',
      () => false
    )
    const io: GuardIO = {
      read: (path) => $.fs.read(path),
      write: (path, text) => $.fs.write(path, text),
      exists: (path) => $.fs.exists(path),
      realPath: (path) =>
        $.fs.stat(path, { resolve: true }).then(
          (s) => s.realPath,
          () => undefined
        ),
      // Review round 1 #5: the path itself, not where it leads (a link that
      // leads nowhere yet included).
      isLink: (path) =>
        $.fs.stat(path).then(
          (s) => s.isLink === true,
          () => false
        ),
      // Spec 074: a search's line is cut at a path only when it is a file.
      isFile: (path) =>
        $.fs.stat(path, { resolve: true }).then(
          (s) => s.kind === 'file',
          () => false
        ),
      fileSize: (path) =>
        $.fs.stat(path, { resolve: true }).then(
          (s) => s.size,
          () => undefined
        ),
      // Spec 050: the tracked files, so the index can mask a result by what it
      // contains. Not a git checkout, or git missing: only the files a result
      // names are indexed.
      sleep: (ms) => $.clock.sleep(ms),
      // Spec 078 R6: the host's write takes no mode (T020), so a created
      // file is made owner-only by chmod, and checked with stat (macOS, then
      // GNU). Windows: neither (ACLs, as the CLI).
      chmod: async (path) => {
        if (await windows) return
        const r = await $.process.run(['chmod', '600', path])
        if (r.exitCode !== 0) throw new Error(`chmod failed: ${r.stderr ?? ''}`)
      },
      mode: async (path) => {
        if (await windows) return 0o600
        for (const argv of [
          ['stat', '-f', '%Lp', path],
          ['stat', '-c', '%a', path],
        ]) {
          const r = await $.process.run(argv).catch(() => null)
          if (r?.exitCode === 0 && /^[0-7]{3,4}\s*$/.test(r.stdout)) return parseInt(r.stdout, 8)
        }
        return undefined
      },
      // A leftover of an older version's off switch (retireLegacyOffRecord).
      remove: async (path) => {
        // The host has no file delete. No shell parses the path: argv only,
        // and on Windows a literal path (`del` would read `/.veilio` as a switch).
        const r = (await windows)
          ? await $.process.run([
              'powershell',
              '-NoProfile',
              '-Command',
              `Remove-Item -LiteralPath '${path.replace(/\//g, '\\').replace(/'/g, "''")}' -Force`,
            ])
          : await $.process.run(['rm', '-f', path])
        if (r.exitCode !== 0) throw new Error('not removed')
      },
      windows: async () => windows,
      list: (root) => gitList($, root, []),
      listVeilio: (root) => gitList($, root, ['--', ':(icase).veilio']),
    }
    const g = new Guard(io, config)
    // Where the CLI keeps its rules cache (spec 065); none known, no rules.
    const home = Promise.resolve()
      .then(() => Promise.all([$.env.get('HOME'), $.env.get('USERPROFILE')]))
      .then(
        ([h, p]) => (typeof h === 'string' && h) || (typeof p === 'string' && p) || undefined,
        () => undefined
      )
    loading = $.session.cwd().then(async (cwd) => {
      // Spec 086: CDPATH as Claude Code's environment has it, for a bare cd;
      // one the host cannot answer is unknown, and a bare cd is refused.
      g.cdpath = await Promise.resolve()
        .then(() => $.env.get('CDPATH'))
        .then(
          (v) => (typeof v === 'string' && v ? { value: v } : ('unset' as const)),
          () => 'unknown' as const
        )
      await g.load(cwd, await home)
      for (const text of g.notices.splice(0)) $.ui.log(text)
      guard = g
      return g
    })
    // A failed load fails this event closed (its .catch answers) and is tried
    // again on the next one, instead of wedging the session.
    loading.catch(() => {
      loading = null
    })
  }
  return loading
}

// Run by the organisation: managed settings list this plugin in
// prependPlugins, so it runs before every mod a user installs, and a user's
// own settings cannot switch it off (spec 033 US3).
async function isManaged($: Host): Promise<boolean | 'unknown'> {
  // Spec 085 R2-19: a policy that cannot be read is not "not managed":
  // /veilio off must not switch off the organisation's guard.
  let policy: unknown
  try {
    policy = await $.settings.read({ source: 'policy' })
  } catch {
    return 'unknown'
  }
  const prepend =
    policy && typeof policy === 'object'
      ? (policy as { prependPlugins?: unknown }).prependPlugins
      : undefined
  return (
    Array.isArray(prepend) &&
    prepend.some((id) => typeof id === 'string' && id.startsWith('veilio-guard@'))
  )
}

/** strings.md #65 (spec 085 R2-19, approved 2026-11-08). */
const POLICY_UNREAD =
  "Veilio couldn't read your organisation's managed settings, so it stays on. It can't be switched off here until they can be read."

function isTexts(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.every((c) => typeof c === 'string')
}

function deepDisplay(g: Guard, value: unknown): unknown {
  return deepRewrite(value, (s) => g.displayText(s))
}

export function register(on: On, options: Options = {}) {
  config = {
    rawOnly: Array.isArray(options.rawOnly) ? options.rawOnly : [],
    mcpRestore: Array.isArray(options.mcpRestore) ? options.mcpRestore : [],
  }
  ;({ pinned, ignored } = parsePublicMarketplaces(
    Array.isArray(options.publicMarketplaces) ? options.publicMarketplaces : []
  ))
  saidIgnored = false
  saidAttached = false

  on('session.start', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    // Spec 050: index the project while the session starts, then in short
    // slices between calls. A timer runs outside any hook's budget, so each
    // slice stops itself after SLICE_MS to keep the mod free for tool results.
    if (g.state === 'on' && g.index) {
      // A failure turns the background index off; results are then indexed by
      // the files they name, and withheld when that fails.
      const off = (err: unknown) => {
        if (g.index) g.index.state = 'unavailable'
        if (g.index) g.index.reason = String(err instanceof Error ? err.message : err)
      }
      await g.indexProject(deadline(next, START_MS), budget).catch(off)
      const slice = () => {
        if (g.index?.state !== 'indexing') return
        g.indexProject(Date.now() + SLICE_MS).then(() => $.clock.after(0, slice), off)
      }
      $.clock.after(0, slice)
    }
    // The band's first draw can come before the guard has loaded, and draws
    // nothing then; without this it stayed empty until /veilio redrew it.
    $.ui.invalidate('ui.render')
    await $.command.register({
      name: 'veilio',
      description: 'Veilio guard: status, and switch it on or off until this session ends',
      argumentHint: '[on|off]',
      immediate: true,
    })
    return next(e)
  })

  // Spec 083 (strings.md #5): a /clear ends the session with no session.start
  // after it, so attachments are named again from here.
  on('session.end', async ($, e, next) => {
    saidAttached = false
    // /veilio off lasts until the session ends, a /clear included.
    if (guard?.state === 'off') await guard.setEnabled(true).catch(() => undefined)
    return next(e)
  })

  on('tool.call', async ($, e: ToolEvent, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    if (g.state === 'off') return next(e)
    if (g.state === 'stopped')
      return { deny: `Veilio refused this call: ${g.stoppedReason}. Run /veilio.` }
    // Spec 086 FR-011: where Claude Code says the shell is as this call starts.
    if (e.tool === 'Bash' || e.tool === 'PowerShell') g.atHost(await $.session.cwd())
    const before = await g.beforeTool(e, budget)
    for (const text of g.notices.splice(0)) $.ui.log(text)
    if ('deny' in before) {
      $.ui.log(before.deny)
      $.ui.invalidate('ui.render')
      return before
    }
    const outcome = await next(before.args)
    const startedAt = Date.now()
    const after = await g.afterTool(e.tool, before.args, outcome, deadline(next), budget)
    await recordTiming($, Date.now() - startedAt)
    if ('deny' in after && after.deny.startsWith('Veilio withheld')) $.ui.log(after.deny)
    $.ui.invalidate('ui.render')
    return after
  }).catch(async () => ({ deny: WITHHELD_FAILED }))

  on('prompt.submit', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    if (g.state === 'off') return next(e)
    if (g.state === 'stopped')
      return { drop: `Veilio guard stopped: ${g.stoppedReason}. Run /veilio.` }
    // Spec 083: a field the guard does not know, holding text, is not sent.
    const unknown = unknownTextField(e)
    if (unknown !== undefined) return { drop: unknownFieldRefusal(unknown) }
    // What you type is masked with every name the index knows: give it the
    // budget to reach a few more files first (spec 050).
    const state = g.index?.state
    if (state === 'new' || state === 'indexing')
      await g.indexProject(deadline(next), budget).catch(() => undefined)
    // A credential with its key in one is removed from the others too; each
    // text is scanned once.
    // Context the guard cannot read as text cannot be checked: the prompt is
    // not sent (code review of d705b14).
    const raw: unknown = e.context
    if (raw !== undefined && !isTexts(raw)) throw new Error('a context entry is not text')
    const given = raw ?? []
    const [scan, ...scans] = g.learnTogether([e.text, ...given])
    await g.learnRuleNames([e.text, ...given], budget)
    // Spec 083: a slash command's line is masked at command.run and the host
    // applies no rewrite of it here, so it goes only when masking would not
    // change it (its name too: a skill can be named after a project name).
    const text = g.applyText(e.text, 'prompt', scan, budget)
    if (e.command && text !== e.text) return { drop: COMMAND_LINE_REFUSED }
    const context =
      raw !== undefined ? given.map((c, i) => g.applyContext(c, scans[i], budget)) : undefined
    const changed = text !== e.text || (context ?? []).some((c, i) => c !== given[i])
    // An unseen prompt that starts a turn takes no rewrite: one that needs
    // masking is not sent.
    if (changed && e.isMeta && e.turnId === undefined)
      return {
        drop: unseenPromptRefusal(maskedNames([e.text, ...given], [text, ...(context ?? [])])),
      }
    if (Array.isArray(e.attachments) && e.attachments.length > 0 && !saidAttached) {
      saidAttached = true
      const notice = attachedNotice(e.attachments.length)
      $.ui.toast(notice)
      $.ui.log(notice)
    }
    if (changed) $.ui.toast('Veilio masked names in your prompt before sending it.')
    return next({ ...e, text, ...(context ? { context } : {}) })
  }).catch(async () => ({ drop: PROMPT_FAILED }))

  on('prompt.attachment', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    const r = await next(e)
    if (g.state === 'off' || r.text === null) return r
    if (g.state === 'stopped') return { text: null }
    // Only the first message's context carries the guard's note: on 2.1.310
    // the plugins' blocks come as context_sections, and earlier builds sent
    // them with userEmail as session_context.
    const first = e.type === 'context_sections' || e.type === 'session_context'
    // Guard decision 1: a listing's public entries go as written.
    const listing = listingKind(e.type)
    await g.learnRuleNames([r.text], budget)
    const text = first
      ? g.applyContext(r.text, undefined, budget)
      : listing
        ? g.applyListing(r.text, await listingEntries($, listing), budget)
        : g.applyText(r.text, 'result', undefined, budget)
    // Spec 083 FR-005: the masked text, and no other field.
    return { text }
  }).catch(async () => ({ text: null }))

  // Recorded, never changed: the provenance of the agent listing's entries.
  // Only once the engine has made the offer: one a hook beneath withdrew is
  // not recorded, and drops an earlier one of the name.
  on('agent.offer', async ($, e, next) => {
    const r = await next(e)
    if (r.isOffered === true) offers.set(e.agent, e)
    else offers.delete(e.agent)
    return r
  })

  on('prompt.context', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    const r = await next(e)
    if (g.state === 'off') return r
    if (g.state === 'stopped') return { ...r, blocks: [] }
    const raw = r.blocks.map((b) => b.text)
    const scans = g.learnTogether(raw)
    await g.learnRuleNames(raw, budget)
    // Remembered, so the copy Claude Code passes back as an attachment is
    // not judged a second time.
    const blocks = r.blocks.map((b, i) => ({
      ...b,
      text: g.remember(g.applyText(raw[i]!, 'result', scans[i], budget)),
    }))
    return { ...r, blocks: [...blocks, { name: 'veilioGuard', text: MODEL_NOTE }] }
  }).catch(async () => ({ blocks: [] }))

  on('skill.prompt', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    const r = await next(e)
    if (g.state === 'off') return r
    if (g.state === 'stopped') {
      return { text: `Veilio guard stopped: ${g.stoppedReason}. The skill's text was left out.` }
    }
    await g.learnRuleNames([r.text], budget)
    return { ...r, text: g.applyText(r.text, 'result', undefined, budget) }
  }).catch(async () => ({ text: 'Veilio could not check this skill, so its text was left out.' }))

  // What the developer sees: the real names, drawn on this machine only. The
  // stored transcript keeps the placeholders.
  on(
    'ui.render',
    { component: ['AssistantMessage', 'UserMessage', 'CommandOutput'] },
    async ($, e, next) => {
      const g = guard
      const text = e.props?.text
      if (!g || g.state !== 'on' || typeof text !== 'string') return next(e)
      return next({ ...e, props: { ...e.props, text: g.displayText(text) } })
    }
  )

  // A row's input, and its result: an edit's diff, a command's output. Only
  // placeholders change, so the result still fits the tool's schema.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const g = guard
    if (!g || g.state !== 'on' || !e.props) return next(e)
    const props: Record<string, unknown> = { ...e.props, input: deepDisplay(g, e.props.input) }
    if (e.props.output !== undefined) props.output = deepDisplay(g, e.props.output)
    return next({ ...e, props })
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const g = guard
    if (!g || g.state !== 'on' || e.props?.output === undefined) return next(e)
    return next({ ...e, props: { ...e.props, output: deepDisplay(g, e.props.output) } })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const g = guard
    const below = await next(e)
    if (!g) return below
    const { Box, Text } = $.ui.resolve(e)
    const line = Text({
      dimColor: g.state === 'on',
      color: g.state === 'on' ? undefined : 'red',
      children: [bandText(g)],
    })
    return below ? Box({ flexDirection: 'column', children: [line, below] }) : line
  })

  // Spec 083: a command's arguments are masked, a built-in's too: nothing says
  // its line stays out of the model's requests (second review).
  on('command.run', async ($, e, next) => {
    const g = await ready($)
    // One rule budget per hook invocation, threaded through its calls (security review).
    const budget = g.invocation()
    if (g.state === 'off') return next(e)
    const unknown = unknownTextField(e, KNOWN_COMMAND_FIELDS)
    if (unknown !== undefined) return { text: unknownFieldRefusal(unknown) }
    const args = String(e.args ?? '')
    // /veilio's switch runs as typed, stopped too; any other argument of it is
    // masked like any command's (security review of 43b6227).
    const own = e.command === 'veilio' && VEILIO_SWITCHES.has(args.trim())
    const asTyped = own || args.trim() === ''
    // Stopped: nothing can be masked, and what a command records for the model
    // cannot be held back once it ran, so only /veilio's switch runs.
    const stopped = () => `Veilio guard stopped: ${g.stoppedReason}. Run /veilio.`
    if (g.state === 'stopped') return own ? next(e) : { text: stopped() }
    let masked = args
    if (!asTyped) {
      const state = g.index?.state
      if (state === 'new' || state === 'indexing')
        await g.indexProject(deadline(next), budget).catch(() => undefined)
      const [scan] = g.learnTogether([args])
      await g.learnRuleNames([args], budget)
      masked = g.applyText(args, 'prompt', scan, budget)
      if (masked !== args) $.ui.toast('Veilio masked names in your prompt before sending it.')
    }
    // What the command records for the model is passed as it is: the host
    // refuses a hook that changes an entry next gave it (COVERAGE.md). Its
    // printed text goes in the model's requests too, from a plugin not bundled
    // with Claude Code (CommandRunResult): masked, and the row is drawn with
    // the real names.
    const r = await next({ ...e, args: masked })
    // Read again: the run may have switched the guard (/veilio) or stopped it.
    const now = g.state as Guard['state']
    if (typeof r.text !== 'string' || now === 'off') return r
    // Stopped while it ran (another writer's map): its text is withheld.
    if (now === 'stopped') return own ? r : { ...r, text: stopped() }
    await g.learnRuleNames([r.text], budget)
    // /veilio's status is the guard's own prose, which the secret scan misreads
    // ("secrets removed."): only the project's path in it can hold a name.
    if (own) {
      const root = g.root && g.applyText(g.root, 'prompt', undefined, budget)
      return root ? { ...r, text: r.text.split(g.root).join(root) } : r
    }
    return { ...r, text: g.applyText(r.text, 'result', undefined, budget) }
  }).catch(async () => ({ text: PROMPT_FAILED }))

  on('command.run', { command: 'veilio' }, async ($, e) => {
    const g = await ready($)
    const known = await isManaged($)
    const managed = known === true
    const arg = String(e.args ?? '').trim()
    if (arg === 'off' && known === 'unknown') return { text: POLICY_UNREAD }
    if (arg === 'off' && managed) {
      return {
        text: "Veilio guard is set up by your organisation's managed settings, so it can't be switched off here.",
      }
    }
    if (arg === 'off' || arg === 'on') {
      await g.setEnabled(arg === 'on')
      for (const text of g.notices.splice(0)) $.ui.log(text)
      $.ui.invalidate('ui.render')
    }
    const text = statusText(g, managed)
    // Spec 085 L14 (strings.md #8): on does not lift a stop, and says so.
    if (arg === 'on' && g.state === 'stopped') {
      const [, ...rest] = text.split('\n')
      return { text: [stillStopped(g.stoppedReason), ...rest].join('\n') }
    }
    return { text }
  })
}
