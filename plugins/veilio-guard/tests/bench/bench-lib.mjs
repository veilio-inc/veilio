// The parts of run-bench.mjs that decide what runs when, kept free of side
// effects (runAgent excepted: it starts the agent) so they can be tested
// without spending a session.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

// The same tools in every arm. A call outside them is denied, and the denial
// costs every arm the same. Each language's test runner is here, so a task in
// any language can be confirmed in any arm.
export const TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Grep',
  'Glob',
  'Bash(npx vitest:*)',
  'Bash(npm test:*)',
  'Bash(npm run test:*)',
  'Bash(python3 -m unittest:*)',
  'Bash(mvn:*)',
  'Bash(ruby:*)',
  'Bash(git diff:*)',
  'Bash(git status:*)',
  'Bash(ls:*)',
  'Bash(cat:*)',
  'Bash(grep:*)',
].join(',')

// The same tools for Copilot: writes (Copilot's reading tools need no
// permission) and each shell command TOOLS gives Claude Code's Bash, with
// its `:*` (Copilot 1.0.116: `shell(mvn)` allows only a bare `mvn`). Copilot
// names a python3 command `python3` whatever follows, so no rule can allow
// only `python3 -m unittest`: both Copilot arms get every python3 alike
// (live probe, 2026-11-30).
export const COPILOT_TOOLS = [
  'write',
  ...TOOLS.split(',').flatMap((t) => {
    const m = /^Bash\((.+):\*\)$/.exec(t)
    if (!m) return []
    return [`shell(${m[1].startsWith('python3 ') ? 'python3' : m[1]}:*)`]
  }),
]

/** The model of the copilot arms unless --copilot-model names another. */
export const COPILOT_MODEL = 'gpt-6-luna'

/**
 * `copilot` arguments for one headless session: no URL for its tools, and
 * every request to the model in the debug log (wireRequests). The model is
 * named (the bench's --copilot-model; --model is a Claude Code id): left to
 * itself Copilot picks one, and with it the tool set and the price.
 */
export function copilotArgs(prompt, model) {
  if (!model) throw new Error('the copilot arms need --copilot-model <id>')
  return [
    '-p',
    prompt,
    '--deny-url',
    '*',
    '--log-level',
    'debug',
    ...COPILOT_TOOLS.flatMap((t) => ['--allow-tool', t]),
    '--model',
    model,
  ]
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
const count = (s) => {
  const m = /^([\d.]+)([kKmM]?)$/.exec(s)
  if (!m) return null
  return Math.round(Number(m[1]) * ({ k: 1e3, K: 1e3, m: 1e6, M: 1e6 }[m[2]] ?? 1))
}
const millis = (s) =>
  [...String(s).matchAll(/(\d+(?:\.\d+)?)\s*(ms|h|m|s)\b/g)].reduce(
    (t, [, n, u]) => t + Number(n) * { ms: 1, s: 1e3, m: 60e3, h: 3600e3 }[u],
    0
  )

const CREDITS_LINE = /^\s*AI Credits\s+([\d.]+)\s*(?:\(([^)]*)\))?\s*$/
const TOKENS_LINE =
  /^\s*Tokens\s+↑\s*([\d.]+[kKmM]?)\s*(?:\(([^)]*)\))?\s*•\s*↓\s*([\d.]+[kKmM]?)\s*(?:\(([^)]*)\))?\s*$/
// Copilot's tool activity in `-p` output: `● Read a.ts`, `✗ …`, and the
// indented `│` / `└` lines under them. A block whose first line is one of
// these is activity; the reply is what follows the last such block.
const ACTIVITY = /^(?:[●✗/]|\s*[│└])/

/**
 * What `copilot -p` prints last: `AI Credits 0.35 (27s)` and
 * `Tokens ↑ 106.2k (90.4k cached, 15.8k written) • ↓ 1.3k (676 reasoning)`.
 * Only those closing lines are the footer: a reply line that starts with
 * "Tokens" is not. ↑ counts every input token, so the uncached ones are what
 * cached and written leave; with no Tokens line every token figure is null
 * (missing, not zero). Credits are Copilot's own unit: no dollar figure is
 * made of them. `final` is the reply: after the tool activity, before the
 * footer (stdout, as the reply is in no request to the model).
 */
// The footer's other lines, as copilot -p prints them (pilot, 2026-11-05).
const FOOTER_OTHER =
  /^(?:Changes\s+[+-]\d+\s+[+-]\d+|Resume\s+copilot --resume=\S+(?:\s+\S.*)?)\s*$/

export function parseCopilotFooter(stdout) {
  const lines = stdout.replace(ANSI, '').split('\n')
  let at = lines.length
  while (
    at > 0 &&
    (!lines[at - 1].trim() ||
      CREDITS_LINE.test(lines[at - 1]) ||
      TOKENS_LINE.test(lines[at - 1]) ||
      FOOTER_OTHER.test(lines[at - 1]))
  )
    at--
  const foot = lines.slice(at)
  const credit = foot.map((l) => CREDITS_LINE.exec(l)).find(Boolean)
  const tok = foot.map((l) => TOKENS_LINE.exec(l)).find(Boolean)
  const part = (text, word) =>
    count(new RegExp(`([\\d.]+[kKmM]?)\\s+${word}`).exec(text ?? '')?.[1] ?? '0')
  const up = tok ? count(tok[1]) : null
  const cached = tok ? part(tok[2], 'cached') : null
  const written = tok ? part(tok[2], 'written') : null
  const blocks = lines
    .slice(0, at)
    .join('\n')
    .split(/\n\s*\n/)
  const lastActivity = blocks.findLastIndex((b) => ACTIVITY.test(b.replace(/^\n+/, '')))
  return {
    credits: credit ? Number(credit[1]) : null,
    copilotMs: credit?.[2] ? millis(credit[2]) : null,
    inputTokens: tok ? Math.max(0, up - cached - written) : null,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
    outputTokens: tok ? count(tok[3]) : null,
    reasoningTokens: tok ? part(tok[4], 'reasoning') : null,
    final: blocks
      .slice(lastActivity + 1)
      .join('\n\n')
      .trim(),
  }
}

/** Input plus cache, or null when any of the three is missing. */
export const contextTokens = (r) =>
  [r.inputTokens, r.cacheReadTokens, r.cacheWriteTokens].every((v) => typeof v === 'number')
    ? r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens
    : null

const WIRE = '[rust:model_wire] Wire request: '

/**
 * Every request Copilot sent to the model, from its `--log-level debug` log:
 * each follows the WIRE marker, pretty-printed over many lines, read here to
 * its closing brace (braces inside strings skipped). One that cannot be read
 * throws, naming only its number and offset (the log may hold the token): a
 * request skipped would pass for one that held nothing. With `partial` (a
 * session killed mid-write), a cut-off last request is kept as the strings it
 * holds so far.
 */
export function wireRequests(log, { partial = false } = {}) {
  const out = []
  for (let at = log.indexOf(WIRE); at !== -1; at = log.indexOf(WIRE, at + 1)) {
    const n = out.length + 1
    const start = at + WIRE.length
    let depth = 0
    let str = false
    let esc = false
    let end = -1
    for (let i = start; i < log.length && end < 0; i++) {
      const ch = log[i]
      if (str) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') str = false
      } else if (ch === '"') str = true
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) end = i + 1
    }
    if (log[start] === '{' && end < 0 && partial && log.indexOf(WIRE, start) === -1) {
      out.push({ partial: true, input: [{ role: 'user', content: literals(log.slice(start)) }] })
      break
    }
    if (log[start] !== '{' || end < 0)
      throw new Error(`wire request ${n} in the Copilot log (offset ${at}) is cut off`)
    try {
      out.push(JSON.parse(log.slice(start, end)))
    } catch {
      throw new Error(`wire request ${n} in the Copilot log (offset ${at}) is not JSON`)
    }
    at = end - 1
  }
  return out
}

// The complete string literals in a cut-off JSON text, decoded.
const literals = (text) =>
  (text.match(/"(?:[^"\\]|\\.)*"/g) ?? []).flatMap((l) => {
    try {
      return [JSON.parse(l)]
    } catch {
      return []
    }
  })

// Keys that name a structure, not text the model reads.
const STRUCTURE = new Set([
  'type',
  'role',
  'id',
  'call_id',
  'tool_call_id',
  'status',
  'model',
  'tools',
])

/**
 * Every string in a value, decoded, each its own: a name after `\n` stays a
 * whole word (JSON text would make it `\nName`). Data URLs (an image, a file)
 * and the keys in STRUCTURE are left out. Used for Claude's tool results and
 * everything Copilot sent.
 */
export function textOf(value) {
  const out = []
  const walk = (v) => {
    if (typeof v === 'string') {
      if (!v.startsWith('data:')) out.push(v)
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) if (!STRUCTURE.has(k)) walk(x)
  }
  walk(value)
  return out.join('\n')
}

const isCallType = (t) => typeof t === 'string' && /_call$/.test(t)
const isResultType = (t) => typeof t === 'string' && /_call_output$/.test(t)

function commandOf(item) {
  let args = item.arguments ?? {}
  if (typeof args === 'string')
    try {
      args = JSON.parse(args)
    } catch {
      args = {}
    }
  const cmd = args?.command ?? item.action?.command
  if (Array.isArray(cmd)) return cmd.join(' ')
  return typeof cmd === 'string' ? cmd : null
}

/**
 * What the model was sent, from the wire requests (spec 050 FR-011): the
 * instructions, every non-assistant message and every tool result (any
 * `*_call_output`, or the output of a `*_call` that carries one), decoded.
 * The model's own replies and calls, and the tool list, are not. The history
 * repeats in every request, so each text and each call counts once. A request
 * or an item in a shape not known here counts whole, every string in it: a
 * leak is over-reported, never missed.
 */
/** An Anthropic Messages request (Copilot with a Claude model): `system` is
 *  the agent's own prompt; an assistant's `tool_use` is a call, a
 *  `tool_result` its result; any other part is counted whole, so a leak is
 *  over-, never under-, reported. */
function messagesRequest(r, n, { add, addOwn, calls, results }) {
  if (r.system != null) addOwn(textOf(r.system))
  for (const [i, m] of r.messages.entries()) {
    if (m?.role === 'system' || m?.role === 'developer') {
      addOwn(textOf(m.content))
      continue
    }
    const parts = Array.isArray(m?.content) ? m.content : [m?.content ?? m]
    for (const [j, part] of parts.entries()) {
      if (part?.type === 'tool_use') {
        calls.set(part.id ?? `${n}.${i}.${j}`, { name: part.name, arguments: part.input })
      } else if (part?.type === 'tool_result') {
        const t = textOf(part.content)
        results.set(part.tool_use_id ?? `${n}.${i}.${j}`, t)
        add(t)
      } else if (m?.role === 'assistant' && (part?.type === 'text' || part?.type === 'thinking')) {
        continue
      } else add(textOf(part))
    }
  }
}

export function copilotSent(requests) {
  const texts = new Set()
  const add = (t) => t && texts.add(t)
  // The agent's own prompt (its instructions, system and developer messages),
  // kept apart: a name in it is the agent's word, not the project's text
  // (the T022 pilot's created_at).
  const own = new Set()
  const addOwn = (t) => t && own.add(t)
  const calls = new Map()
  const results = new Map()
  for (const r of requests) {
    if (!Array.isArray(r.input) && Array.isArray(r.messages)) {
      messagesRequest(r, requests.indexOf(r), { add, addOwn, calls, results })
      continue
    }
    if (!Array.isArray(r.input)) {
      add(textOf(r))
      continue
    }
    if (r.instructions != null) addOwn(textOf(r.instructions))
    for (const [i, item] of r.input.entries()) {
      const key = item?.call_id ?? item?.id ?? `${requests.indexOf(r)}.${i}`
      if (isResultType(item?.type)) {
        const t = textOf(item.output ?? item)
        results.set(key, t)
        add(t)
      } else if (isCallType(item?.type)) {
        calls.set(key, item)
        if (item.output != null) {
          const t = textOf(item.output)
          results.set(key, t)
          add(t)
        }
      } else if (item?.role === 'assistant' || item?.type === 'reasoning') continue
      else if (item?.role === 'system' || item?.role === 'developer') addOwn(textOf(item.content))
      else if (item?.role) add(textOf(item.content))
      else add(textOf(item))
    }
  }
  const toolCalls = {}
  const shellCommands = []
  for (const c of calls.values()) {
    const name = c.name ?? c.type
    toolCalls[name] = (toolCalls[name] ?? 0) + 1
    if (/^(bash|shell|powershell)$/.test(name) || c.type === 'local_shell_call') {
      const cmd = commandOf(c)
      if (cmd) shellCommands.push(cmd)
    }
  }
  return {
    sent: [...texts].join('\n'),
    agentPrompt: [...own].join('\n'),
    toolResults: [...results.values()],
    toolCalls,
    shellCommands,
    turns: requests.length,
    models: [...new Set(requests.map((r) => r.model).filter(Boolean))],
  }
}

/** The project names (`reference`) that reached the model: in what it was
 *  sent from any source, the agent's own prompt included (project text the
 *  agent puts there, such as AGENTS.md, is a leak too); and, of those, the
 *  ones only in the agent's own prompt (the T022 pilot's created_at). */
export function leaksOf(sent, agentPrompt, reference) {
  const words = (t) => new Set(t.match(/[A-Za-z_$][\w$]*/g) ?? [])
  const inSent = words(sent)
  const inOwn = words(agentPrompt)
  return {
    leakedNames: [...reference].filter((n) => inSent.has(n) || inOwn.has(n)),
    leakedOnlyInAgentPrompt: [...reference].filter((n) => inOwn.has(n) && !inSent.has(n)),
  }
}

/** The GitHub token out of anything the bench writes. */
export function redact(text, token) {
  if (!token) throw new Error('no token to redact')
  return text.replaceAll(token, '<GH_TOKEN>')
}

/** The token out of every string in a record, its keys included. */
export function redactDeep(value, token) {
  if (typeof value === 'string') return redact(value, token)
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, token))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [redact(k, token), redactDeep(v, token)])
    )
  return value
}

/**
 * `copilot plugin list` shows the guard and does not call it disabled.
 * shortcut: the list's wording is not confirmed live beyond showing the name;
 * check the pilot's output and tighten this if it says more.
 */
export const pluginListed = (stdout) =>
  stdout.split('\n').some((l) => /(^|\s)veilio-guard(\s|$)/.test(l) && !/disabled/i.test(l))

/** The guard's hooks ran in this project: they leave a session file of the
 *  agent's (packages/guard session-state.ts: .veilio/sessions/<agent>-<id>.json). */
export function guardRan(repo, agent = 'copilot') {
  const dir = join(repo, '.veilio', 'sessions')
  return (
    existsSync(dir) &&
    readdirSync(dir).some((f) => f.startsWith(`${agent}-`) && f.endsWith('.json'))
  )
}

/**
 * Starts the agent with stdout and stderr to files, and ends it after
 * `timeoutMs`. Async, so the sessions of one wave run side by side.
 */
export async function runAgent(cmd, args, { cwd, env, out, err, timeoutMs }) {
  const outFd = openSync(out, 'w')
  const errFd = openSync(err, 'w')
  const started = Date.now()
  let timedOut = false
  const run = await new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', outFd, errFd] })
    const timer = setTimeout(() => ((timedOut = true), child.kill('SIGTERM')), timeoutMs)
    child.on('error', (error) => (clearTimeout(timer), done({ error })))
    // The end is read here, not after: under concurrency a sibling's
    // synchronous work (its test run, its team hooks) can hold the loop.
    child.on('exit', (status) => (clearTimeout(timer), done({ status, endedAt: Date.now() })))
  })
  closeSync(outFd)
  closeSync(errFd)
  return { run: { ...run, timedOut }, wallMs: (run.endedAt ?? Date.now()) - started }
}

/**
 * `codex exec` arguments for one headless session. `hooks`: what `veilio guard
 * install --agent codex` wrote, given for this session only; nobody can trust
 * them in `/hooks` here, so a guarded session bypasses that.
 */
export function codexArgs(prompt, model, repo, hooks) {
  const toml = Object.entries(hooks ?? {}).flatMap(([event, groups]) => {
    const { command, timeout } = groups[0].hooks[0]
    return [
      '-c',
      `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${timeout}}]}]`,
    ]
  })
  return [
    'exec',
    '--json',
    '--ignore-user-config',
    '-s',
    'workspace-write',
    ...(hooks ? ['--dangerously-bypass-hook-trust', ...toml] : []),
    '-m',
    model,
    '--effort',
    'low',
    '-C',
    repo,
    prompt,
  ]
}

const jsonLines = (text) =>
  text.split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : []
    } catch {
      return []
    }
  })

/** The thread `codex exec --json` ran, from its first event. */
export const codexThread = (stdout) =>
  jsonLines(stdout).find((l) => l.type === 'thread.started')?.thread_id ?? null

/**
 * One Codex session, in the fields readStream gives a Claude one, from its
 * exit, its events and its own logs (`logs`: the session's, then its
 * subagents'). Codex gives no price: a session's share of the plan's limit is
 * `planUsed`, in percent at its end.
 */
export function codexSession({ run, stdout, logs }) {
  const events = jsonLines(stdout)
  const end = events.findLast((l) => l.type === 'turn.completed')
  const final =
    events.findLast((l) => l.type === 'item.completed' && l.item?.type === 'agent_message')?.item
      .text ?? ''
  const lines = logs.flatMap(jsonLines)
  const counts = lines.filter((l) => l.payload?.type === 'token_count').map((l) => l.payload)
  const w = copilotSent([
    {
      instructions: lines
        .filter((l) => l.type === 'session_meta')
        .map((l) => textOf(l.payload.base_instructions))
        .join('\n'),
      input: lines.filter((l) => l.type === 'response_item').map((l) => l.payload),
    },
  ])
  const u = end?.usage
  return {
    subtype: run.timedOut
      ? 'timeout'
      : !u || !lines.length
        ? 'no-result'
        : run.status === 0
          ? 'success'
          : 'error',
    isError: run.status !== 0 || Boolean(run.timedOut),
    // One count per request to the model.
    turns: counts.filter((c) => c.info).length,
    durationMs: null,
    costUsd: null,
    planUsed:
      counts.findLast((c) => c.rate_limits?.primary)?.rate_limits.primary.used_percent ?? null,
    inputTokens: u ? u.input_tokens - u.cached_input_tokens : null,
    cacheReadTokens: u?.cached_input_tokens ?? null,
    cacheWriteTokens: u ? 0 : null,
    outputTokens: u?.output_tokens ?? null,
    reasoningTokens: u?.reasoning_output_tokens ?? null,
    models: [
      ...new Set(lines.filter((l) => l.type === 'turn_context').map((l) => l.payload.model)),
    ],
    toolCalls: w.toolCalls,
    toolCallCount: Object.values(w.toolCalls).reduce((x, y) => x + y, 0),
    permissionDenials: 0,
    guardRefused: w.toolResults.filter((t) => /blocked by PreToolUse hook/.test(t)).length,
    guardWithheld: w.toolResults.filter((t) => /Veilio (?:withheld|could not mask)/.test(t)).length,
    rateLimited: 0,
    finalHasPlaceholders: /__[A-Z]+__\d+/.test(final),
    final: final.slice(-600),
    sent: w.sent,
    agentPrompt: w.agentPrompt,
    plugins: [],
    mcpServers: [],
    mcpStatus: [],
    rawReadCalls: [],
  }
}

// A shell call that prints a source file whole, past the arm's own reading
// tool (spec 062 review): counted apart from test output, which every arm sees.
// head/tail/sed/awk count when they start a command (on a file), not when
// they trim piped test output.
export const RAW_READ_CALL =
  /\bruby\s+-e\b|\bpython3?\s+-c\b|\bnode\s+-e\b|git\s+diff\s+--no-index|File\.read|open\(.+\)\.read|(?:^|&&|;)\s*(?:head|tail|sed\s+-n|awk)\b/

/**
 * One Copilot session, in the fields readStream gives a Claude one, from its
 * exit, its stdout and its debug log; the token taken out of every field.
 * A session killed at its time limit is 'timeout': scored as a failure (no
 * turn cap exists in Copilot), not a run that stops.
 */
export function copilotSession({ run, stdout, stderr = '', log, token }) {
  // copilot -p prints the reply on stdout and the footer on stderr (pilot,
  // 2026-11-05); a footer on stdout is still read.
  const out = parseCopilotFooter(stdout)
  const f = out.credits != null ? out : { ...parseCopilotFooter(stderr), final: out.final }
  const w = copilotSent(wireRequests(log, { partial: Boolean(run.timedOut) }))
  // shortcut: Copilot's wording for a refused permission is not confirmed
  // live; check the pilot's tool results and fix this pattern if it misses.
  const denied = (t) =>
    !/Denied by preToolUse hook/.test(t) &&
    /could not request permission|permission denied/i.test(t)
  const subtype = run.timedOut
    ? 'timeout'
    : f.credits == null || !w.turns
      ? 'no-result'
      : run.status === 0
        ? 'success'
        : 'error'
  return redactDeep(
    {
      subtype,
      isError: run.status !== 0 || Boolean(run.timedOut),
      turns: w.turns,
      durationMs: f.copilotMs,
      costUsd: null,
      credits: f.credits,
      inputTokens: f.inputTokens,
      cacheReadTokens: f.cacheReadTokens,
      cacheWriteTokens: f.cacheWriteTokens,
      outputTokens: f.outputTokens,
      reasoningTokens: f.reasoningTokens,
      models: w.models,
      toolCalls: w.toolCalls,
      toolCallCount: Object.values(w.toolCalls).reduce((x, y) => x + y, 0),
      permissionDenials: w.toolResults.filter(denied).length,
      guardRefused: w.toolResults.filter((t) =>
        /Veilio refused this call|away from the model|Denied by preToolUse hook/.test(t)
      ).length,
      guardWithheld: w.toolResults.filter((t) => /Veilio withheld this result/.test(t)).length,
      rateLimited: 0,
      finalHasPlaceholders: /__[A-Z]+__\d+/.test(f.final),
      final: f.final.slice(-600),
      sent: w.sent,
      agentPrompt: w.agentPrompt,
      plugins: [],
      mcpServers: [],
      mcpStatus: [],
      rawReadCalls: w.shellCommands
        .filter((c) => RAW_READ_CALL.test(c))
        .map((c) => c.slice(0, 160)),
    },
    token
  )
}

/** A session that says nothing about the guard stops the run (resuming the
 *  same --out runs it again); a turn limit or a timeout is scored instead. */
export const sessionStops = (run, s) =>
  Boolean(run.error) ||
  s.subtype === 'no-result' ||
  (s.isError && !['error_max_turns', 'timeout'].includes(s.subtype))

/**
 * The run as waves. A wave is one arm on up to `concurrency` different tasks,
 * started together. Per rep the tasks go in groups of `concurrency`, and each
 * group runs once per arm; the arm that goes first turns with every group and
 * rep, so no arm always runs first. With concurrency 1 this is the order the
 * bench always had.
 *
 * `member` is the team member a task goes to (its place in the group, turned
 * by group and rep), so in a wave every member has its own task and a task is
 * worked by a different member every rep. Arms without a team ignore it.
 */
export function schedule({ tasks, arms, reps, concurrency, members = 1 }) {
  const waves = []
  const groups = []
  for (let i = 0; i < tasks.length; i += concurrency) groups.push(tasks.slice(i, i + concurrency))
  for (let rep = 1; rep <= reps; rep++)
    for (const [g, group] of groups.entries())
      for (let k = 0; k < arms.length; k++)
        waves.push({
          arm: arms[(k + g + rep) % arms.length],
          rep,
          items: group.map((task, j) => ({ task, member: (j + g + rep) % members })),
        })
  return waves
}

/** No new wave once `hours` have passed since `startMs`; no box, no limit. */
export function deadlinePassed(startMs, hours, nowMs = Date.now()) {
  if (hours == null || Number.isNaN(Number(hours))) return false
  return nowMs - startMs >= Number(hours) * 3600_000
}

/** results grouped as { language: { arm: [runs] } }. */
export function byLanguage(runs) {
  const out = {}
  for (const r of runs) {
    const lang = r.language ?? 'unknown'
    ;((out[lang] ??= {})[r.arm] ??= []).push(r)
  }
  return out
}

/** Every arm, in the order the run lists them and the score shows them. */
export const ARM_ORDER = [
  'plain',
  'guard-cold',
  'guard-warm',
  'guard-team',
  'mcp',
  'mcp-team',
  'cli',
  'cli-team',
  'copilot-plain',
  'copilot-guard',
  'codex-plain',
  'codex-guard',
]

/** An arm run with GitHub Copilot CLI instead of Claude Code (spec 069 T022). */
export const isCopilotArm = (arm) => arm.startsWith('copilot-')

/** An arm run with Codex (spec 069 T028). */
export const isCodexArm = (arm) => arm.startsWith('codex-')

/** The unguarded arm of the same agent: a Copilot arm is read against Copilot. */
export const baselineOf = (arm) =>
  isCopilotArm(arm) ? 'copilot-plain' : isCodexArm(arm) ? 'codex-plain' : 'plain'

/** Timing of each guarded arm in `now` against the same arm in `before`
 *  (results.jsonl rows): its median wall time over its own plain arm's, and
 *  the median of each session's slowest guard step. Against its own plain
 *  arm, so a slower machine is not growth. `grew` when either is past
 *  `limit`; a slowest step within 50 ms of before is noise. */
export function timingDrift(now, before, limit = 0.25) {
  const median = (xs) => {
    const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
    if (!s.length) return null
    const m = s.length >> 1
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
  }
  const wall = (rows, arm) => median(rows.filter((r) => r.arm === arm).map((r) => r.wallMs))
  const slowest = (rows, arm) =>
    median(rows.filter((r) => r.arm === arm && r.guardHookMs).map((r) => r.guardHookMs.max))
  const overhead = (rows, arm) => {
    const [a, b] = [wall(rows, arm), wall(rows, baselineOf(arm))]
    return a != null && b ? a / b : null
  }
  const guarded = [...new Set(now.map((r) => r.arm))].filter((a) => a !== baselineOf(a))
  return guarded.flatMap((arm) => {
    const [overheadNow, overheadBefore] = [overhead(now, arm), overhead(before, arm)]
    if (overheadNow == null || overheadBefore == null) return []
    const [slowestNow, slowestBefore] = [slowest(now, arm), slowest(before, arm)]
    const slower =
      slowestNow != null &&
      slowestBefore != null &&
      slowestNow - slowestBefore > 50 &&
      slowestNow > slowestBefore * (1 + limit)
    return [
      {
        arm,
        overheadNow,
        overheadBefore,
        slowestNow,
        slowestBefore,
        grew: overheadNow > overheadBefore * (1 + limit) || slower,
      },
    ]
  })
}

/** An arm whose sessions are worked by a team member: the team module is needed. */
export const isTeamArm = (arm) => arm.endsWith('-team')

const HOOKS = ['members', 'setup', 'beforeSession', 'afterSession', 'afterWave', 'teardown']

/**
 * The team module behind the team arms, or null when no arm needs one.
 * The bench knows nothing of any Cloud instance: signing in, sharing maps and
 * counting what the team's maps hold are the module's.
 */
export async function loadTeam(spec, arms) {
  const arm = arms.find(isTeamArm)
  if (!arm) return null
  if (!spec) throw new Error(`${arm} needs --team <module>: the arm has no team without one`)
  const mod = (await import(spec)).default
  for (const h of HOOKS)
    if (typeof mod?.[h] !== 'function') throw new Error(`the team module is missing ${h}()`)
  return mod
}

/** Call one hook; whatever fields it returns are the record's (or the wave's). */
export async function callTeam(team, hook, args) {
  if (!team) return {}
  return (await team[hook](args)) ?? {}
}

// What a session that must not read raw code may not call. Everything else in
// TOOLS (Edit, Write, Glob, ls, the test runners) stays, so every arm can still
// list files, write its fix and confirm it.
const RAW_READS = ['Read', 'Grep', 'Bash(cat:*)', 'Bash(grep:*)']
const withoutRawReads = (extra) =>
  [...TOOLS.split(',').filter((t) => !RAW_READS.includes(t)), ...extra].join(',')

/**
 * How one arm's session is started, besides what every arm shares.
 *
 * - plain: no guard. guard-*: the guard plugin, the same tools.
 * - copilot-plain, copilot-guard: Copilot CLI with the same tools
 *   (COPILOT_TOOLS); copilot-guard has the guard installed into the
 *   session's own home by `veilio guard install --agent copilot`.
 * - codex-plain, codex-guard: `codex exec` in its own sandbox; codex-guard has
 *   the hooks `veilio guard install --agent codex` writes.
 * - mcp: no guard; code is read only through the Veilio MCP server's
 *   anonymize_file, and a fix goes back through `veilio restore`.
 * - cli: no guard; code is read only through `veilio scrub`, and a fix goes
 *   back through `veilio restore`.
 * - mcp-team, cli-team: mcp and cli in a team member's signed-in CLI home
 *   (`home`, from the team module), so the MCP server and `veilio` number from
 *   the team's maps and the member's reserved blocks. mcp and cli always keep
 *   the signed-out home: `home` is null for them, whatever is passed.
 *
 * The workflow text an mcp or cli session is given comes from the task list
 * (`armPrompts`), so the bench itself says nothing about how a product is used.
 */
export function armArgs(arm, { armPrompts = {}, mcpServer, home } = {}) {
  const base = arm === 'mcp-team' || arm === 'cli-team' ? arm.slice(0, 3) : arm
  if (base === 'mcp' || base === 'cli') {
    const team = base !== arm
    // The product's own workflow text; a team variant only if the task list has one.
    const prompt = armPrompts[arm] ?? armPrompts[base]
    if (!prompt) throw new Error(`the ${arm} arm needs armPrompts.${base} in the task list`)
    if (base === 'mcp' && !mcpServer) throw new Error(`the ${arm} arm needs an mcpServer`)
    if (team && !home) throw new Error(`the ${arm} arm needs the member's signed-in home`)
    const server =
      base === 'mcp' && team
        ? { ...mcpServer, env: { HOME: home, USERPROFILE: home, VEILIO_PROJECT: '' } }
        : mcpServer
    const extra =
      base === 'mcp'
        ? [
            'mcp__veilio__anonymize_file',
            'mcp__veilio__symbol_map_summary',
            'Bash(veilio restore:*)',
          ]
        : ['Bash(veilio scrub:*)', 'Bash(veilio restore:*)']
    return {
      agent: 'claude',
      guard: false,
      allowed: withoutRawReads(extra),
      disallowed: RAW_READS.join(','),
      mcpConfig: base === 'mcp' ? { mcpServers: { veilio: server } } : null,
      appendPrompt: prompt,
      veilioOnPath: true,
      home: team ? home : null,
    }
  }
  if (isCopilotArm(arm))
    return {
      agent: 'copilot',
      guard: arm === 'copilot-guard',
      allowed: COPILOT_TOOLS.join(','),
      disallowed: null,
      mcpConfig: null,
      appendPrompt: null,
      veilioOnPath: false,
    }
  if (isCodexArm(arm))
    return {
      agent: 'codex',
      guard: arm === 'codex-guard',
      allowed: 'the workspace-write sandbox',
      disallowed: null,
      mcpConfig: null,
      appendPrompt: null,
      veilioOnPath: false,
    }
  return {
    agent: 'claude',
    guard: arm !== 'plain',
    allowed: TOOLS,
    disallowed: null,
    mcpConfig: null,
    appendPrompt: null,
    veilioOnPath: false,
  }
}

/**
 * The environment a session runs in. An mcp or cli arm gets the `veilio`
 * wrapper (the arm's CLI home) first on its PATH and no inherited project.
 * The session keeps the runner's HOME: Claude Code signs in through it, and a
 * session under another HOME is "Not logged in" (checked 2026-10-31, with
 * CLAUDE_CONFIG_DIR as well). An agent that runs the CLI build directly would
 * reach the developer's ~/.veilio, so the runner refuses to start while that
 * directory exists (nothing there to read) and stops if a session creates it.
 */
export function sessionEnv(a, { env = process.env, bin, home, token, timing }) {
  // Spec 078, 069 T022o: a guarded session's hooks write their time per event here.
  const timed = a.guard && timing ? { VEILIO_GUARD_TIMING: timing } : {}
  if (a.agent === 'copilot') {
    // Copilot signs in through GH_TOKEN, so its session can have a home of its
    // own: the developer's ~/.copilot and ~/.veilio are never read or written.
    if (!home || !token) throw new Error('a Copilot session needs its own home and a GitHub token')
    // None of the developer's Copilot, GitHub host or XDG settings: Copilot
    // could take its config, model, instructions or sign-in from them.
    const e = Object.fromEntries(
      Object.entries(env).filter(
        ([k]) =>
          !/^(COPILOT_|XDG_(CONFIG|STATE|CACHE|DATA)_HOME$)/.test(k) &&
          !['GH_HOST', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GITHUB_TOKEN'].includes(k)
      )
    )
    return {
      ...e,
      HOME: home,
      USERPROFILE: home,
      COPILOT_HOME: join(home, '.copilot'),
      GH_TOKEN: token,
      VEILIO_PROJECT: '',
      ...timed,
    }
  }
  if (a.agent === 'codex') {
    // Codex signs in from its own folder, so CODEX_HOME stays the developer's
    // (codexArgs leaves its settings out); HOME is the session's, so ~/.veilio
    // is. TMPDIR is beside it: the sandbox may write there, and must not be
    // able to write the session's home, as it cannot write a real one.
    if (!home) throw new Error('a Codex session needs its own home')
    const e = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('ORCA_')))
    return {
      ...e,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: env.CODEX_HOME || join(env.HOME, '.codex'),
      TMPDIR: join(home, '..', 'tmp'),
      VEILIO_PROJECT: '',
      ...timed,
    }
  }
  if (!a.veilioOnPath) return a.guard && timing ? { ...env, ...timed } : env
  return { ...env, VEILIO_PROJECT: '', PATH: `${bin}:${env.PATH}`, ...timed }
}

/** Every file under `dir` with its size and content hash; '' when absent. */
export function veilioFingerprint(dir) {
  if (!existsSync(dir)) return ''
  const rows = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile())
        rows.push(
          `${relative(dir, p)}\t${createHash('sha256').update(readFileSync(p)).digest('hex')}`
        )
    }
  }
  walk(dir)
  return rows.sort().join('\n')
}

const RESTORES = ['right', 'left', 'leftLocal', 'wrong']

/**
 * The score's team section: one column per team arm that ran, so a refusal or
 * a wrong restore shows under the arm it happened in.
 */
export function teamTable(runs) {
  const teamRuns = runs.filter((r) => r.team)
  const arms = ARM_ORDER.filter((a) => teamRuns.some((r) => r.arm === a))
  if (!arms.length) return { arms, rows: [] }
  const of = (a) => teamRuns.filter((r) => r.arm === a)
  const row = (label, f) => [label, ...arms.map((a) => String(f(of(a))))]
  const sum = (rs, f) => rs.reduce((s, r) => s + (f(r.team) ?? 0), 0)
  const kinds = [...new Set(teamRuns.map((r) => r.team.publish))].sort()
  return {
    arms,
    rows: [
      row('sessions', (rs) => rs.length),
      ...kinds.map((k) =>
        row(`publish ${k}`, (rs) => rs.filter((r) => r.team.publish === k).length)
      ),
      row(
        'sessions with a refused publish',
        (rs) => rs.filter((r) => !['ok', 'unchanged'].includes(r.team.publish)).length
      ),
      row(
        'sessions whose reservation was refused',
        (rs) => rs.filter((r) => r.team.pull?.refused).length
      ),
      row('teammate placeholders restored right · left · left-local · wrong', (rs) =>
        RESTORES.map((k) => sum(rs, (t) => t.restore?.[k])).join(' · ')
      ),
      row('minted outside the local family after a refusal', (rs) =>
        sum(rs, (t) => t.regressed?.length)
      ),
      row('new names minted in sessions', (rs) => sum(rs, (t) => t.minted)),
      row('Cloud requests by the team module (pull and publish; not the sessions’ own)', (rs) =>
        sum(rs, (t) => t.requests)
      ),
    ],
  }
}

/** Spec 078: each call the guard refused and each result it withheld, with the
 *  command or tool that met it, from a session's stream-json lines. */
export function guardStops(lines) {
  const calls = new Map()
  const stops = []
  for (const l of lines)
    for (const c of l.message?.content ?? []) {
      if (c.type === 'tool_use')
        calls.set(c.id, c.name === 'Bash' ? String(c.input?.command ?? '') : c.name)
      if (c.type !== 'tool_result') continue
      const body = Array.isArray(c.content)
        ? c.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('')
        : String(c.content ?? '')
      const kind = /Veilio refused this call|away from the model/.test(body)
        ? 'refused'
        : /Veilio withheld this result/.test(body)
          ? 'withheld'
          : null
      if (kind)
        stops.push({
          kind,
          call: (calls.get(c.tool_use_id) ?? '').slice(0, 160),
          reason: body.slice(0, 200),
        })
    }
  return stops
}

/** Spec 078: the guard's time per afterTool call (ms), from the lines the
 *  guard writes when VEILIO_GUARD_TIMING names a file: p50, p95, max, count. */
export function hookTimes(text) {
  const ms = String(text ?? '')
    .split('\n')
    .map((l) => Number(/^after\t(\d+(?:\.\d+)?)/.exec(l)?.[1]))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
  if (ms.length === 0) return null
  const at = (q) => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)]
  return { n: ms.length, p50: at(0.5), p95: at(0.95), max: ms[ms.length - 1] }
}

/** A session's timing file as its row's fields (spec 069 T022o).
 *  `guardWithheldLate`: the results the hook's own deadline withheld (the
 *  Copilot hook marks them `late`), so they are not read as the model's
 *  failures. No file: both null. */
export function hookRow(file) {
  if (!existsSync(file)) return { guardHookMs: null, guardWithheldLate: null }
  const text = readFileSync(file, 'utf8')
  return {
    guardHookMs: hookTimes(text),
    guardWithheldLate: text.split('\n').filter((l) => /^after\t[\d.]+\tlate$/.test(l)).length,
  }
}
