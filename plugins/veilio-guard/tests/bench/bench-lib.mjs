// The parts of run-bench.mjs that decide what runs when, kept free of side
// effects so they can be tested without spending a session.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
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
// permission) and each shell command TOOLS gives Claude Code's Bash.
export const COPILOT_TOOLS = [
  'write',
  ...TOOLS.split(',').flatMap((t) => {
    const m = /^Bash\((.+):\*\)$/.exec(t)
    return m ? [`shell(${m[1]})`] : []
  }),
]

/**
 * `copilot` arguments for one headless session: no URL for its tools, and
 * every request to the model in the debug log (wireRequests). Copilot's own
 * default model: the bench's --model is a Claude Code model id.
 */
export function copilotArgs(prompt) {
  return [
    '-p',
    prompt,
    '--deny-url',
    '*',
    '--log-level',
    'debug',
    ...COPILOT_TOOLS.flatMap((t) => ['--allow-tool', t]),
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

/**
 * What `copilot -p` prints last: `AI Credits 0.35 (27s)` and
 * `Tokens ↑ 106.2k (90.4k cached, 15.8k written) • ↓ 1.3k (676 reasoning)`.
 * ↑ counts every input token, so the uncached ones are what cached and written
 * leave. Credits are Copilot's own unit: no dollar figure is made of them.
 * `final` is the reply, everything before the footer.
 */
export function parseCopilotFooter(stdout) {
  const lines = stdout.replace(ANSI, '').split('\n')
  const at = lines.findIndex((l) => /^\s*(AI Credits|Tokens)\s/.test(l))
  const foot = at < 0 ? [] : lines.slice(at)
  const credit = foot
    .map((l) => /^\s*AI Credits\s+([\d.]+)\s*(?:\(([^)]*)\))?/.exec(l))
    .find(Boolean)
  const tok = foot
    .map((l) =>
      /^\s*Tokens\s+↑\s*([\d.]+[kKmM]?)\s*(?:\(([^)]*)\))?\s*•\s*↓\s*([\d.]+[kKmM]?)\s*(?:\(([^)]*)\))?/.exec(
        l
      )
    )
    .find(Boolean)
  const part = (text, word) =>
    count(new RegExp(`([\\d.]+[kKmM]?)\\s+${word}`).exec(text ?? '')?.[1] ?? '0')
  const up = tok ? count(tok[1]) : null
  const cached = tok ? part(tok[2], 'cached') : null
  const written = tok ? part(tok[2], 'written') : null
  return {
    credits: credit ? Number(credit[1]) : null,
    copilotMs: credit?.[2] ? millis(credit[2]) : null,
    inputTokens: tok ? Math.max(0, up - cached - written) : null,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
    outputTokens: tok ? count(tok[3]) : null,
    reasoningTokens: tok ? part(tok[4], 'reasoning') : null,
    final: (at < 0 ? lines : lines.slice(0, at)).join('\n').trim(),
  }
}

const WIRE = '[rust:model_wire] Wire request: '

/**
 * Every request Copilot sent to the model, from its `--log-level debug` log:
 * each follows the WIRE marker, pretty-printed over many lines, read here to
 * its closing brace (braces inside strings skipped). One that cannot be read
 * throws: a request skipped would pass for one that held nothing.
 */
export function wireRequests(log) {
  const out = []
  for (let at = log.indexOf(WIRE); at !== -1; at = log.indexOf(WIRE, at + 1)) {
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
    if (log[start] !== '{' || end < 0)
      throw new Error(`a wire request in the Copilot log is cut off (at ${at})`)
    try {
      out.push(JSON.parse(log.slice(start, end)))
    } catch (error) {
      throw new Error(`a wire request in the Copilot log is not JSON (at ${at}): ${error.message}`)
    }
    at = end - 1
  }
  return out
}

const partsText = (c) =>
  typeof c === 'string'
    ? c
    : Array.isArray(c) && c.every((p) => typeof p?.text === 'string')
      ? c.map((p) => p.text).join('\n')
      : JSON.stringify(c ?? '')

/**
 * What the model was sent, from the wire requests (spec 050 FR-011): the
 * instructions, every non-assistant message and every tool result, decoded
 * (so a name after `\n` is a whole word). The model's own replies and tool
 * calls, and the tool list, are not. The history repeats in every request, so
 * each text and each call counts once. A request in a shape not known here
 * counts whole: a leak is over-reported, never missed.
 */
export function copilotSent(requests) {
  const texts = new Set()
  const calls = new Map()
  const results = new Map()
  for (const r of requests) {
    if (!Array.isArray(r.input)) {
      texts.add(JSON.stringify(r))
      continue
    }
    if (typeof r.instructions === 'string') texts.add(r.instructions)
    for (const item of r.input) {
      if (item?.type === 'function_call') calls.set(item.call_id ?? calls.size, item)
      else if (item?.type === 'function_call_output') {
        const t = partsText(item.output)
        results.set(item.call_id ?? `r${results.size}`, t)
        texts.add(t)
      } else if (item?.role === 'assistant' || item?.type === 'reasoning') continue
      else if (item?.role) texts.add(partsText(item.content))
      else texts.add(JSON.stringify(item))
    }
  }
  const toolCalls = {}
  const shellCommands = []
  for (const c of calls.values()) {
    toolCalls[c.name] = (toolCalls[c.name] ?? 0) + 1
    if (/^(bash|shell|powershell)$/.test(c.name)) {
      try {
        const cmd = JSON.parse(c.arguments ?? '{}').command
        if (typeof cmd === 'string') shellCommands.push(cmd)
      } catch {
        // an argument string that is not JSON names no command
      }
    }
  }
  return {
    sent: [...texts].join('\n'),
    toolResults: [...results.values()],
    toolCalls,
    shellCommands,
    turns: requests.length,
    models: [...new Set(requests.map((r) => r.model).filter(Boolean))],
  }
}

/** The GitHub token out of anything the bench writes. */
export function redact(text, token) {
  if (!token) throw new Error('no token to redact')
  return text.replaceAll(token, '<GH_TOKEN>')
}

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
]

/** An arm run with GitHub Copilot CLI instead of Claude Code (spec 069 T022). */
export const isCopilotArm = (arm) => arm.startsWith('copilot-')

/** The unguarded arm of the same agent: a Copilot arm is read against Copilot. */
export const baselineOf = (arm) => (isCopilotArm(arm) ? 'copilot-plain' : 'plain')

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
export function sessionEnv(a, { env = process.env, bin, home, token }) {
  if (a.agent === 'copilot') {
    // Copilot signs in through GH_TOKEN, so its session can have a home of its
    // own: the developer's ~/.copilot and ~/.veilio are never read or written.
    if (!home || !token) throw new Error('a Copilot session needs its own home and a GitHub token')
    const e = {
      ...env,
      HOME: home,
      USERPROFILE: home,
      COPILOT_HOME: join(home, '.copilot'),
      GH_TOKEN: token,
      VEILIO_PROJECT: '',
    }
    // Copilot prefers these to GH_TOKEN: the runner's token alone signs in.
    delete e.COPILOT_GITHUB_TOKEN
    delete e.GITHUB_TOKEN
    return e
  }
  if (!a.veilioOnPath) return env
  return { ...env, VEILIO_PROJECT: '', PATH: `${bin}:${env.PATH}` }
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
