// Reads a run-bench.mjs results directory and writes summary.md beside it:
// per arm, how many sessions fixed the bug, and what it took (turns, cost,
// tokens, time), against the no-guard arm of the same agent (plain, or
// copilot-plain for the Copilot arms, whose cost is Copilot's AI credits).
//
//   node plugins/veilio-guard/tests/bench/score-bench.mjs <results-dir> [--baseline <text>]
//     [--baseline-results <earlier results-dir>]
//
// --baseline-results reads each guarded arm's timing against the same arm in
// an earlier run (bench-lib timingDrift) and exits 1 when it grew past 25%:
// the gate that would have caught the release bench of 2026-12-20.
//
// --baseline names an earlier run's figures to read the new ones against,
// printed under the result as given.
//
// Pass rate leads. A placeholder costs about as many tokens as the name it
// hides, so the token count can stay flat while the model does worse.
import { readFileSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ARM_ORDER,
  baselineOf,
  byLanguage,
  contextTokens,
  isCodexArm,
  isCopilotArm,
  teamTable,
  timingDrift,
} from './bench-lib.mjs'

const dir = process.argv[2]
const bi = process.argv.indexOf('--baseline')
const baselineNote = bi > 0 ? process.argv[bi + 1] : null
const bri = process.argv.indexOf('--baseline-results')
const baselineDir = bri > 0 ? process.argv[bri + 1] : null
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
const runs = readFileSync(join(dir, 'results.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .map((r) => ({ ...r, contextTokens: contextTokens(r) }))

// From the results, not meta.json: a resumed run can cover more than it began with.
const arms = ARM_ORDER.filter((a) => runs.some((r) => r.arm === a))
const tasks = [...new Set(runs.map((r) => r.task))]
const reps = Math.max(...runs.map((r) => r.rep))
const METRICS = [
  ['turns', 'turns', (v) => v.toFixed(0)],
  ['toolCallCount', 'tool calls', (v) => v.toFixed(0)],
  ['contextTokens', 'input tokens (incl. cache)', (v) => `${(v / 1000).toFixed(0)}k`],
  ['outputTokens', 'output tokens', (v) => `${(v / 1000).toFixed(1)}k`],
  ['costUsd', 'cost (USD)', (v) => `$${v.toFixed(3)}`],
  // Copilot's own unit: no dollar figure is made of it.
  ...(runs.some((r) => r.credits != null)
    ? [['credits', 'AI credits (Copilot)', (v) => v.toFixed(2)]]
    : []),
  ['wallMs', 'wall time', (v) => `${(v / 1000).toFixed(0)}s`],
]

const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  if (!s.length) return null
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const of = (arm, task) => runs.filter((r) => r.arm === arm && (!task || r.task === task))
const pct = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`
// What a session cost: USD for Claude Code, AI credits for Copilot.
const costKey = (arm) => (isCopilotArm(arm) ? 'credits' : 'costUsd')
const fmtCost = (arm, v) => (isCopilotArm(arm) ? `${v.toFixed(2)} cr` : `$${v.toFixed(3)}`)

// Tasks differ in size, so the guard's overhead is the geometric mean of its
// per-task ratio to the no-guard arm, not a ratio of pooled medians.
function pairedRatio(arm, key, pool = runs) {
  const among = (a, t) => pool.filter((r) => r.arm === a && r.task === t)
  const ratios = tasks
    .map((t) => [
      median(among(arm, t).map((r) => r[key])),
      median(among(baselineOf(arm), t).map((r) => r[key])),
    ])
    .filter(([a, b]) => a != null && b)
    .map(([a, b]) => a / b)
  if (!ratios.length) return null
  return Math.exp(ratios.reduce((s, x) => s + Math.log(x), 0) / ratios.length)
}

const out = []
out.push(`# Guard benchmark: ${meta.repo.name}`, '')
const copilotModels = [...new Set(runs.flatMap((r) => r.models ?? []))]
out.push(
  `${meta.date.slice(0, 10)} · model \`${meta.model}\` · Claude Code ${meta.claudeCode}${meta.copilot ? ` · Copilot ${meta.copilot} (models \`${copilotModels.join('`, `') || '?'}\`)` : ''} · plugin ${meta.plugin.commit?.slice(0, 7)}${meta.plugin.dirty ? ' (uncommitted changes)' : ''} · repo ${meta.repo.commit?.slice(0, 7)} · ${tasks.length} tasks × up to ${reps} reps, ${runs.length} sessions · max ${meta.maxTurns} turns`,
  ''
)
if (meta.settings?.enabledPlugins)
  out.push(
    `Every arm also loaded these installed plugins: ${Object.keys(meta.settings.enabledPlugins).join(', ')}.`,
    ''
  )
out.push(
  'Arms: **plain** has no guard. **guard-cold** has the guard on an empty map, which grows as Claude reads. **guard-warm** has the guard on a map `veilio scrub` built from the whole repository first, which is what a project already using Veilio has. **guard-team** has the guard on the map a team member pulled from the team, published back after the session. **mcp** has no guard: Claude reads code only through the Veilio MCP server and restores its fix with `veilio restore`. **cli** has no guard: Claude reads code only through `veilio scrub` and restores with `veilio restore`. Both work on the warm map. **mcp-team** and **cli-team** are mcp and cli with the CLI and MCP server signed in as a team member, on the map that member pulled, published back after the session, like guard-team. **copilot-plain** and **copilot-guard** are the same tasks in GitHub Copilot CLI instead of Claude Code, with the same tools, without and with the guard (installed by `veilio guard install --agent copilot`, which indexes the project first); they are read against copilot-plain, not plain.',
  ''
)
if (meta.concurrency > 1)
  out.push(
    `Sessions ran ${meta.concurrency} at a time, one arm per wave${meta.team ? `; the team arm's members: ${meta.team.members.join(', ')}` : ''}.`,
    ''
  )

if (meta.codex) {
  const used = runs.map((r) => r.planUsed).filter((x) => x != null)
  out.push(
    `Codex: ${meta.codex}, model \`${meta.codexModel}\`, low effort. Used of the plan's limit, as its sessions reported: ${Math.min(...used)}% at the first to ${Math.max(...used)}% at the last.`,
    ''
  )
}
out.push('## Result', '')
// The time box can stop a run inside a group, leaving arms with different
// tasks behind them: the raw counts are then not like for like.
const covered = arms.map((a) => of(a).length)
if (new Set(covered).size > 1)
  out.push(
    `_The arms ran different numbers of sessions (${arms.map((a, i) => `${a} ${covered[i]}`).join(', ')}). The percentages pair tasks both arms ran; the "bug fixed" and "What went wrong" counts do not._`,
    ''
  )
out.push(`| | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`)
const passRow = arms.map((a) => {
  const rs = of(a)
  return `${rs.filter((r) => r.passed).length}/${rs.length} (${((100 * rs.filter((r) => r.passed).length) / rs.length).toFixed(0)}%)`
})
out.push(`| bug fixed | ${passRow.join(' | ')} |`)
const counted = (a, key) => of(a).filter((r) => typeof r[key] === 'number').length
for (const [key, label, fmt] of METRICS) {
  const cells = arms.map((a) => {
    const m = median(of(a).map((r) => r[key]))
    if (m == null) return '–'
    const ratio = a === baselineOf(a) ? null : pairedRatio(a, key)
    // A session with no figure is left out; say so where it happens.
    const missing = of(a).length - counted(a, key)
    const note = missing ? ` [${missing} without]` : ''
    return ratio == null ? `${fmt(m)}${note}` : `${fmt(m)} (${pct(ratio - 1)})${note}`
  })
  out.push(`| ${label}, median | ${cells.join(' | ')} |`)
}
const perPass = arms.map((a) => {
  // Codex gives no price, only the share of the plan's limit used.
  if (isCodexArm(a)) return '–'
  const rs = of(a)
  const passes = rs.filter((r) => r.passed).length
  if (!passes) return '–'
  const k = costKey(a)
  if (counted(a, k) < rs.length) return 'unknown: a session has no cost'
  return fmtCost(a, rs.reduce((s, r) => s + r[k], 0) / passes)
})
out.push(`| cost per bug fixed | ${perPass.join(' | ')} |`, '')
out.push(
  'The percentage beside a guarded median is the geometric mean, over tasks, of that arm\'s per-task median against plain\'s. "Cost per bug fixed" is everything the arm spent, divided by the bugs it fixed. It is what Claude Code reports as `total_cost_usd`; on a subscription that is usage, not a bill. For the Copilot arms it is the AI credits (cr) `copilot -p` prints, and their percentages are against copilot-plain.',
  ''
)

if (baselineNote) out.push(`Read against: ${baselineNote}`, '')

const langs = byLanguage(runs)
if (Object.keys(langs).length > 1 || !langs.unknown) {
  out.push('## Per language', '')
  out.push(`| language | ${arms.map((a) => `${a}: fixed · cost · input`).join(' | ')} |`)
  out.push(`|---|${arms.map(() => '---').join('|')}|`)
  for (const [lang, byArm] of Object.entries(langs).sort()) {
    const pool = Object.values(byArm).flat()
    const cells = arms.map((a) => {
      const rs = byArm[a] ?? []
      if (!rs.length) return '–'
      const fixed = `${rs.filter((r) => r.passed).length}/${rs.length}`
      if (a === baselineOf(a)) {
        const c = median(rs.map((r) => r[costKey(a)]))
        const ctx = median(rs.map((r) => r.contextTokens))
        return `${fixed} · ${c == null ? '–' : fmtCost(a, c)} · ${ctx == null ? '–' : `${(ctx / 1000).toFixed(0)}k`}`
      }
      const rc = pairedRatio(a, costKey(a), pool)
      const rt = pairedRatio(a, 'contextTokens', pool)
      return `${fixed} · ${rc == null ? '–' : pct(rc - 1)} · ${rt == null ? '–' : pct(rt - 1)}`
    })
    out.push(`| ${lang} | ${cells.join(' | ')} |`)
  }
  out.push(
    '',
    "Plain (and copilot-plain) shows its median cost and input; a guarded arm, its paired difference from its own agent's plain arm within that language.",
    ''
  )
}

const teamRuns = runs.filter((r) => r.team)
if (teamRuns.length) {
  out.push('## The team', '')
  const t = teamTable(runs)
  out.push(`| | ${t.arms.join(' | ')} |`, `|---|${t.arms.map(() => '---').join('|')}|`)
  for (const [label, ...cells] of t.rows) out.push(`| ${label} | ${cells.join(' | ')} |`)
  out.push('')
  const wavesPath = join(dir, 'waves.jsonl')
  if (existsSync(wavesPath)) {
    const waves = readFileSync(wavesPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
    const last = waves.findLast((w) => !w.error) ?? {}
    out.push(
      `After ${waves.length} team waves the team's ${last.maps != null ? `${last.maps} maps hold` : 'namespace holds'} ${last.placeholders ?? '?'} placeholders: ${last.placeholderTwoNames ?? '?'} naming two different names, and ${last.nameTwoPlaceholders ?? '?'} names under two placeholders (each restores).${last.misattributed != null ? ` ${last.misattributed} numbered by one member and published by another.` : ''} A refused publish keeps its clashes out of these maps; the restore probe above is where they show.`,
      ''
    )
  }
}

out.push('## What reached the model (spec 050 FR-011)', '')
out.push(
  'A project name here is one of its distinctive declared names (a variable, function or class name with an inner capital or underscore, four characters or more) found as a whole word in anything the model was sent. A masked keyword is a placeholder the model was sent whose real name is a keyword of a language the repository source is written in.',
  ''
)
const has = (key) => (r) => Array.isArray(r[key]) && r[key].length > 0
const measured = runs.some((r) => Array.isArray(r.leakedNames))
if (!measured) out.push('_This run predates these measures; rescore a newer run._', '')
else {
  out.push(`| sessions where… | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`)
  out.push(
    `| a project name reached the model | ${arms.map((a) => of(a).filter(has('leakedNames')).length).join(' | ')} |`
  )
  out.push(
    `| …of which only in the agent's own prompt | ${arms.map((a) => of(a).filter(has('leakedOnlyInAgentPrompt')).length).join(' | ')} |`
  )
  // The headline: a name from the project's own text (a tool result, the
  // prompt), not one the agent's built-in prompt happens to share.
  const outside = (r) =>
    (r.leakedNames ?? []).some((n) => !(r.leakedOnlyInAgentPrompt ?? []).includes(n))
  out.push(
    `| …outside the agent's own prompt | ${arms.map((a) => of(a).filter(outside).length).join(' | ')} |`
  )
  out.push(
    `| distinct project names that reached it, most in one session | ${arms.map((a) => Math.max(0, ...of(a).map((r) => r.leakedNames?.length ?? 0))).join(' | ')} |`
  )
  out.push(
    `| a keyword was masked | ${arms.map((a) => of(a).filter(has('maskedKeywords')).length).join(' | ')} |`
  )
  out.push(
    `| it stopped to ask for the prompt again | ${arms.map((a) => of(a).filter((r) => r.askedAgain).length).join(' | ')} |`
  )
  out.push(
    `| it printed a file past its reading tool (shell one-liner) | ${arms.map((a) => of(a).filter((r) => r.rawReadCalls?.length).length).join(' | ')} |`
  )
  out.push('')
}

out.push('## What went wrong', '')
const reasons = [
  ['test still fails', (r) => !r.testPassed],
  ['edited a test file', (r) => r.testsEdited.length > 0],
  ['wrote a placeholder into the code', (r) => r.placeholdersWritten.length > 0],
  ['hit the turn limit', (r) => r.subtype === 'error_max_turns'],
  ['ran past the 30-minute limit (Copilot)', (r) => r.subtype === 'timeout'],
  [
    'session ended in error',
    (r) => r.isError && !['error_max_turns', 'timeout'].includes(r.subtype),
  ],
  ['a call was refused by the guard', (r) => r.guardRefused > 0],
  ['a result was withheld by the guard', (r) => r.guardWithheld > 0],
  ['a result was withheld at the hook’s time limit', (r) => r.guardWithheldLate > 0],
  ['a call was denied by permissions', (r) => r.permissionDenials > 0],
  ['final reply still shows placeholders', (r) => r.finalHasPlaceholders],
]
out.push(`| sessions where… | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`)
for (const [label, test] of reasons)
  out.push(`| ${label} | ${arms.map((a) => of(a).filter(test).length).join(' | ')} |`)
out.push('')

// Spec 078: the guard's time per afterTool call (p95 bound: 50 ms over the
// baseline guard), and what every refusal and withhold met.
const timed = runs.filter((r) => r.guardHookMs)
if (timed.length) {
  out.push('## Guard time per tool result', '')
  out.push('| arm | calls | p50 ms | p95 ms (worst session) | max ms |', '|---|---|---|---|---|')
  for (const a of arms) {
    const rs = timed.filter((r) => r.arm === a)
    if (!rs.length) continue
    const n = rs.reduce((x, r) => x + r.guardHookMs.n, 0)
    const p50 = median(rs.map((r) => r.guardHookMs.p50))
    const p95 = Math.max(...rs.map((r) => r.guardHookMs.p95))
    const max = Math.max(...rs.map((r) => r.guardHookMs.max))
    out.push(`| ${a} | ${n} | ${p50} | ${p95} | ${max} |`)
  }
  out.push('')
}
let timingGrew = false
if (baselineDir) {
  const before = readFileSync(join(baselineDir, 'results.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  const drift = timingDrift(runs, before)
  timingGrew = drift.some((d) => d.grew)
  const x = (v) => (v == null ? '–' : `${v.toFixed(1)}×`)
  const ms = (v) => (v == null ? '–' : `${Math.round(v)}`)
  out.push(
    '## Timing against baseline',
    '',
    `Against ${baselineDir}. Wall time is over the arm's own plain arm; past 25% is growth.`,
    ''
  )
  out.push(
    '| arm | wall over plain, before | now | slowest guard step ms, before | now | |',
    '|---|---|---|---|---|---|'
  )
  for (const d of drift)
    out.push(
      `| ${d.arm} | ${x(d.overheadBefore)} | ${x(d.overheadNow)} | ${ms(d.slowestBefore)} | ${ms(d.slowestNow)} | ${d.grew ? '**grew**' : 'held'} |`
    )
  if (!drift.length) out.push('| (no guarded arm in both runs) | | | | | |')
  out.push('')
}
const stopped = runs.filter((r) => r.guardStops?.length)
if (stopped.length) {
  out.push('## Refused and withheld, one by one', '')
  out.push('| session | kind | call | reason |', '|---|---|---|---|')
  for (const r of stopped)
    for (const st of r.guardStops)
      out.push(
        `| ${r.task} ${r.arm} #${r.rep} | ${st.kind} | \`${st.call.replace(/[|`\n]/g, ' ')}\` | ${st.reason.replace(/[|\n]/g, ' ')} |`
      )
  out.push('')
}

out.push('## Per task', '')
out.push(`| task | ${arms.map((a) => `${a}: fixed · turns · cost`).join(' | ')} |`)
out.push(`|---|${arms.map(() => '---').join('|')}|`)
for (const t of tasks)
  out.push(
    `| ${t} | ${arms
      .map((a) => {
        const rs = of(a, t)
        if (!rs.length) return '–'
        const cost = median(rs.map((r) => r[costKey(a)]))
        return `${rs.filter((r) => r.passed).length}/${rs.length} · ${median(rs.map((r) => r.turns)) ?? '–'} · ${cost == null ? '–' : fmtCost(a, cost)}`
      })
      .join(' | ')} |`
  )
out.push('')

// A run is only evidence if each arm was what it says it was.
const warnings = []
// Claude Code's sessions against each other: Copilot lists no plugins here.
const baseline = (runs.find((r) => !isCopilotArm(r.arm) && !isCodexArm(r.arm))?.plugins ?? [])
  .filter((p) => !/veilio/i.test(p))
  .sort()
  .join(', ')
for (const r of runs) {
  const wantsGuard = r.arm.startsWith('guard-') || /^(?:copilot|codex)-guard$/.test(r.arm)
  if (r.arm !== baselineOf(r.arm) && r.mapAfter === 0 && wantsGuard)
    warnings.push(`${r.task} ${r.arm} #${r.rep}: the map is empty after the session`)
  const ownOnly = r.leakedOnlyInAgentPrompt ?? []
  const leaked = (r.leakedNames ?? []).filter((n) => !ownOnly.includes(n))
  if (r.arm !== baselineOf(r.arm) && leaked.length)
    warnings.push(
      `${r.task} ${r.arm} #${r.rep}: project names reached the model (${leaked.slice(0, 5).join(', ')})`
    )
  if (r.arm !== baselineOf(r.arm) && r.maskedKeywords?.length)
    warnings.push(
      `${r.task} ${r.arm} #${r.rep}: keywords were masked (${r.maskedKeywords.join(', ')})`
    )
  if (r.subtype === 'no-result') warnings.push(`${r.task} ${r.arm} #${r.rep}: no result line`)
  // Copilot and Codex list no plugins in their output: a placeholder in what the model
  // was sent is the sign the guard ran, and none the sign it did not.
  if (isCopilotArm(r.arm) || isCodexArm(r.arm)) {
    if (wantsGuard && !r.placeholdersSent)
      warnings.push(
        `${r.task} ${r.arm} #${r.rep}: no placeholder reached the model: did the guard run?`
      )
    if (!wantsGuard && r.placeholdersSent)
      warnings.push(`${r.task} ${r.arm} #${r.rep}: an unguarded session was sent placeholders`)
    continue
  }
  const guarded = r.plugins.some((p) => /veilio/i.test(p))
  if (!wantsGuard && guarded)
    warnings.push(`${r.task} ${r.arm} #${r.rep}: an unguarded session loaded the guard`)
  if (wantsGuard && !guarded)
    warnings.push(`${r.task} ${r.arm} #${r.rep}: guarded session did not list the guard`)
  if (r.arm !== 'plain' && r.arm !== 'guard-cold' && r.mapBefore === 0)
    warnings.push(`${r.task} ${r.arm} #${r.rep}: started on an empty map`)
  // Claude Code loads a few plugins of its own whatever the settings say; what
  // matters is that every session loads the same ones.
  const others = r.plugins
    .filter((p) => !/veilio/i.test(p))
    .sort()
    .join(', ')
  if (others !== baseline)
    warnings.push(
      `${r.task} ${r.arm} #${r.rep}: other plugins differ (${others || 'none'}, not ${baseline || 'none'})`
    )
  const mcpArm = r.arm === 'mcp' || r.arm === 'mcp-team'
  if (mcpArm && (r.mcpStatus ?? []).join() !== 'veilio:connected')
    warnings.push(
      `${r.task} ${r.arm} #${r.rep}: the MCP server was not connected (${(r.mcpStatus ?? []).join(', ') || 'none'})`
    )
  if (mcpArm ? r.mcpServers.join() !== 'veilio' : r.mcpServers.length)
    warnings.push(`${r.task} ${r.arm} #${r.rep}: MCP servers loaded (${r.mcpServers.join(', ')})`)
  if (r.rateLimited)
    warnings.push(
      `${r.task} ${r.arm} #${r.rep}: ${r.rateLimited} tool result(s) met Cloud's rate limit (429)`
    )
}
out.push('## Checks on the run itself', '')
out.push(
  warnings.length
    ? warnings.map((w) => `- ${w}`).join('\n')
    : `Every arm was what it says: the guard loaded only where it should, every session loaded the same other plugins (${baseline || 'none'}: Claude Code's own), no MCP server outside the mcp arms (where only Veilio's, connected), every masked session had a map, and every copilot-guard and codex-guard session (no copilot-plain or codex-plain one) was sent placeholders.`
)
out.push('')

const md = out.join('\n')
writeFileSync(join(dir, 'summary.md'), md)
console.log(md)
if (timingGrew) {
  console.error('score-bench: timing grew against the baseline run (see "Timing against baseline")')
  process.exit(1)
}
