// How much worse does Claude Code do with the guard on? The same bug-fix tasks
// run headless three ways: no guard, the guard on a fresh map, and the guard
// on a map built beforehand with `veilio scrub` (what a project that already
// uses Veilio has). score-bench.mjs then compares pass rate, turns, cost and
// tokens. The copilot-* arms run the same tasks with GitHub Copilot CLI
// (`copilot -p`) instead, without and with the guard (spec 069 T022).
//
//   node plugins/veilio-guard/tests/bench/run-bench.mjs [options]
//     --repo <path>     repository to work in (default: this one). A private
//                       repository gives the honest number: on a public one the
//                       model may recall the names the guard hides.
//     --tasks <file>    task list (default: tasks/veilio-oss.json)
//     --model <id>      (default: claude-sonnet-5-5)
//     --reps <n>        sessions per task and arm (default: 3)
//     --arms <list>     (default: plain,guard-cold,guard-warm). Also:
//                       guard-team, mcp, mcp-team, cli, cli-team, and
//                       copilot-plain, copilot-guard: Copilot CLI with the
//                       same tools (bench-lib COPILOT_TOOLS), the model of
//                       --copilot-model, in a HOME and COPILOT_HOME of the session's
//                       own, signed in with GH_TOKEN from `gh auth token`.
//                       copilot-guard first runs `veilio guard install --agent
//                       copilot` there, in the task's copy; a failed install
//                       stops the run. What the model was sent is read from
//                       Copilot's debug log (its wire requests); the cost is
//                       Copilot's AI credits. --model and --max-turns do not
//                       apply to them.
//                       codex-plain, codex-guard: `codex exec` with the
//                       model of --codex-model, in its workspace-write
//                       sandbox, on the developer's Codex sign-in and plan.
//     --codex-model <id>  the model of the codex arms
//     --copilot-model <id>  the model of the copilot arms, as `copilot --model`
//                       takes it (default: gpt-6-luna). Always named: the model
//                       decides which tools Copilot offers and what a run costs.
//     --only <ids>      these task ids only, comma-separated
//     --max-turns <n>   (default: 40)
//     --out <dir>       results directory; an existing one is resumed
//     --concurrency <n> sessions started together, one arm per wave
//                       (default: 1, one session at a time)
//     --hours <h>       time box: no wave starts after it (default: none)
//     --team <module>   the team behind the team arms (guard-team, mcp-team,
//                       cli-team): a module whose
//                       default export signs its members in, hands each
//                       session its map and publishes it after (see
//                       bench-lib.mjs loadTeam). Its beforeSession returns
//                       { home }, the member's signed-in CLI home, for
//                       mcp-team and cli-team. The bench itself knows no
//                       Cloud instance.
//     --validate        check every task's planted bug, run no session
//     --plugin <dir>    the guard to measure (default: this one), such as a
//                       worktree of an earlier release, to compare the two
//     --settings <file> settings every arm's session also loads (Claude
//                       Code's --settings), such as enabledPlugins for
//                       installed plugins: the bench loads none by default
//
// Spends model usage: one session per task, arm and rep. Needs Claude Code
// signed in, and packages/cli built; the copilot arms need copilot on PATH
// and gh signed in.
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  cpSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  statSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import {
  ARM_ORDER,
  TOOLS,
  armArgs,
  callTeam,
  RAW_READ_CALL,
  COPILOT_MODEL,
  copilotArgs,
  codexArgs,
  codexSession,
  codexThread,
  copilotSession,
  deadlinePassed,
  guardRan,
  isCodexArm,
  isCopilotArm,
  isTeamArm,
  leaksOf,
  loadTeam,
  redact,
  redactDeep,
  runAgent,
  schedule,
  sessionEnv,
  sessionStops,
  textOf,
  veilioFingerprint,
  guardStops,
  hookRow,
} from './bench-lib.mjs'
import { pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const { isKeyword } = await import(join(HERE, '../../vendor/engine/index.js'))
// The languages a masked keyword is checked against: those the repository's
// own source is in (set when the warm map is built).
let LANGUAGES = ['typescript']
const { languageOfPath } = await import(join(HERE, '../../vendor/engine/index.js'))
const PLUGIN = resolve(HERE, '../..')
const CLI = resolve(PLUGIN, '../../packages/cli/dist/index.js')
const MCP = resolve(PLUGIN, '../../packages/mcp/dist/index.js')
const DEFAULT_ARMS = ['plain', 'guard-cold', 'guard-warm']

const { values: opt } = parseArgs({
  options: {
    repo: { type: 'string', default: resolve(PLUGIN, '../..') },
    tasks: { type: 'string', default: join(HERE, 'tasks/veilio-oss.json') },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    'copilot-model': { type: 'string', default: COPILOT_MODEL },
    'codex-model': { type: 'string', default: COPILOT_MODEL },
    reps: { type: 'string', default: '3' },
    arms: { type: 'string', default: DEFAULT_ARMS.join(',') },
    only: { type: 'string' },
    'max-turns': { type: 'string', default: '40' },
    out: { type: 'string' },
    validate: { type: 'boolean', default: false },
    plugin: { type: 'string' },
    settings: { type: 'string' },
    concurrency: { type: 'string', default: '1' },
    hours: { type: 'string' },
    team: { type: 'string' },
  },
})
const REPO = resolve(opt.repo)
const GUARD = opt.plugin ? resolve(opt.plugin) : PLUGIN
const SETTINGS = opt.settings ? resolve(opt.settings) : null
const TASKS_FILE = resolve(opt.tasks)
const spec = JSON.parse(readFileSync(TASKS_FILE, 'utf8'))
const only = opt.only?.split(',')
const tasks = spec.tasks.filter((t) => !only || only.includes(t.id))
const arms = opt.arms.split(',')
for (const a of arms) if (!ARM_ORDER.includes(a)) throw new Error(`unknown arm: ${a}`)
const REPS = Number(opt.reps)
const MAX_TURNS = Number(opt['max-turns'])
const CONCURRENCY = Math.max(1, Number(opt.concurrency))
const TEAM = await loadTeam(opt.team ? pathToFileURL(resolve(opt.team)).href : null, arms)
const MEMBERS = TEAM ? TEAM.members() : []
// Two sessions of one wave for one member would pull and publish the same map.
if (TEAM && CONCURRENCY > MEMBERS.length)
  throw new Error(`--concurrency ${CONCURRENCY} is more than the team's ${MEMBERS.length} members`)
// The CLI runs signed out, in a HOME of its own (the mcp-team and cli-team
// arms excepted: their sessions run in a member's home, from the team module). Signed in, every `veilio
// scrub` asks Veilio Cloud for the team's maps and reserves placeholder
// numbers: one request per file, hundreds per run, on whichever account the
// developer is signed in to (a staging account's rate limit was exhausted
// that way). The bench measures the local guard; it never touches Cloud.
// The guard arms' sessions keep the developer's HOME (the guard plugin makes
// no network request and does not read ~/.veilio). The mcp and cli arms' CLI
// and MCP server run in this home; their Claude sessions keep the developer's
// HOME too (Claude Code's sign-in needs it), so ~/.veilio must not exist.
const CLI_HOME = mkdtempSync(join(tmpdir(), 'veilio-bench-home-'))
const CLI_ENV = { ...process.env, HOME: CLI_HOME, USERPROFILE: CLI_HOME }
function refuseSignedIn() {
  if (!existsSync(CLI)) return
  const who = spawnSync('node', [CLI, 'whoami'], { env: CLI_ENV, encoding: 'utf8' })
  if (!/Not signed in/.test(`${who.stdout}${who.stderr}`))
    throw new Error('the CLI the bench runs is signed in to Veilio Cloud: refusing to run')
  // Sessions keep the developer's HOME (Claude Code's sign-in needs it), and a
  // deny list cannot cover every way to read a directory (cat, grep, a script).
  // So the developer's ~/.veilio must not exist: no credential, team key or map
  // for a session to read. A resume after a session wrote it is refused too.
  if (DEV_VEILIO_PRINT !== '')
    throw new Error(
      `${DEV_VEILIO} exists: move it aside for the run (mv ~/.veilio ~/.veilio.aside) and back after`
    )
}

// A session still running after this is ended: Copilot has no turn limit.
const SESSION_MS = 30 * 60_000

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|go|py|java|kt|cs|rb|php|rs|swift|c|cc|cpp|h|hpp)$/

function sh(cmd, cwd, timeout = 300_000) {
  const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', timeout, maxBuffer: 64 << 20 })
  return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
function must(cmd, cwd) {
  const r = sh(cmd, cwd)
  if (r.code !== 0) throw new Error(`${cmd} failed:\n${r.out}`)
  return r.out.trim()
}

// Argument arrays, for anything that takes a path: no quoting to get wrong.
function call(file, args, cwd, env = process.env) {
  const r = spawnSync(file, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) throw new Error(`${file} ${args.join(' ')} failed:\n${r.stdout}${r.stderr}`)
  return r.stdout
}

// Every temporary clone, so an interrupted run leaves none behind.
const temps = new Set()
function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
  temps.delete(dir)
}
temps.add(CLI_HOME)
// The mcp and cli arms call `veilio` by name: a wrapper for this build, with
// the signed-out HOME (a team arm's, the member's), first on their PATH. The
// session keeps the runner's HOME for Claude Code's sign-in (sessionEnv).
const bins = new Map()
function veilioBin(home) {
  if (!bins.has(home)) {
    const dir = mkdtempSync(join(tmpdir(), 'veilio-bench-bin-'))
    temps.add(dir)
    // VEILIO_PROJECT cleared as the team module's own calls clear it: the
    // member's chosen project, not the runner's environment, decides.
    writeFileSync(
      join(dir, 'veilio'),
      `#!/bin/sh\nHOME='${home}' USERPROFILE='${home}' VEILIO_PROJECT= exec node '${CLI}' "$@"\n`,
      { mode: 0o755 }
    )
    bins.set(home, dir)
  }
  return bins.get(home)
}
// The developer's own ~/.veilio: no session may change it (sessionEnv). Taken
// once here and compared after every session.
const DEV_VEILIO = join(homedir(), '.veilio')
const DEV_VEILIO_PRINT = veilioFingerprint(DEV_VEILIO)
const MCP_SERVER = { command: 'node', args: [MCP], env: { HOME: CLI_HOME, USERPROFILE: CLI_HOME } }
process.on('exit', () => [...temps].forEach(cleanup))
// After the temp HOME is registered, so a refusal still removes it.
refuseSignedIn()
process.on('SIGINT', () => process.exit(130))

// A clone with no history: `git log -p` would show the planted bug, and the
// task list (if it lives in the repository) holds the answer.
function prepare(task, { mutate }) {
  const dir = mkdtempSync(join(tmpdir(), 'veilio-bench-'))
  temps.add(dir)
  const repo = join(dir, 'repo')
  call('git', ['clone', '-q', '--local', REPO, repo])
  for (const own of [HERE, dirname(TASKS_FILE)]) {
    const rel = relative(REPO, own)
    if (!rel.startsWith('..')) rmSync(join(repo, rel), { recursive: true, force: true })
  }
  // Dependencies are linked, not installed: the tests import their source by
  // relative path, so a planted bug lands in the code under test.
  const modules = must(
    `find . -maxdepth 3 -name node_modules -type d -not -path '*/node_modules/*'`,
    REPO
  )
  for (const m of modules.split('\n').filter(Boolean)) {
    if (existsSync(join(repo, dirname(m)))) symlinkSync(join(REPO, m), join(repo, m))
  }
  if (mutate) plant(repo, task)
  rmSync(join(repo, '.git'), { recursive: true, force: true })
  must('git init -q', repo)
  writeFileSync(join(repo, '.git/info/exclude'), 'node_modules\n.veilio/\n')
  must('git add -A && git -c user.email=b@example.com -c user.name=bench commit -qm fixture', repo)
  return { dir, repo }
}

function plant(repo, task) {
  const path = join(repo, task.file)
  const text = readFileSync(path, 'utf8')
  const n = text.split(task.find).length - 1
  if (n !== 1) throw new Error(`${task.id}: "find" occurs ${n} times in ${task.file}, not once`)
  writeFileSync(path, text.replace(task.find, task.replace))
}

function validate() {
  let bad = 0
  for (const task of tasks) {
    const clean = prepare(task, { mutate: false })
    const before = sh(task.test, clean.repo)
    cleanup(clean.dir)
    const planted = prepare(task, { mutate: true })
    const after = sh(task.test, planted.repo)
    cleanup(planted.dir)
    const ok = before.code === 0 && after.code !== 0
    if (!ok) bad++
    console.log(
      `${ok ? 'ok  ' : 'BAD '} ${task.id}: clean ${before.code === 0 ? 'passes' : 'FAILS'}, planted ${after.code === 0 ? 'PASSES' : 'fails'}`
    )
    if (!ok && before.code !== 0) console.log(before.out.slice(-1500))
  }
  return bad === 0
}

// What a project that already uses Veilio has: a map covering its source.
// One file per call: `scrub a.ts b.go` detects one language for all of them,
// and on a mixed repository that masks one language's keywords in the other.
// Built once, on a clean clone: a planted bug adds no name.
let warmMap = null
// Spec 050 FR-011: the project's distinctive own names, from that map - a
// declared kind (variable, function, class), an inner capital or underscore,
// four characters or more. A lowercase word (`total`) is left out: it is
// English as often as a name, and counting it would report prose as leaks.
let reference = new Set()
function buildMap(repo) {
  if (!warmMap) {
    const clean = prepare(tasks[0], { mutate: false })
    const files = call('git', ['ls-files', '-z'], clean.repo)
      .split('\0')
      .filter((f) => SOURCE.test(f))
    for (const f of files) call('node', [CLI, 'scrub', '-q', f], clean.repo, CLI_ENV)
    LANGUAGES = [...new Set(files.map((f) => languageOfPath(f)).filter(Boolean))]
    const map = mkdtempSync(join(tmpdir(), 'veilio-bench-map-'))
    temps.add(map)
    cpSync(join(clean.repo, '.veilio'), map, { recursive: true })
    cleanup(clean.dir)
    warmMap = map
    const entries = Object.entries(readMap(join(map, 'map.json')))
    reference = new Set(
      entries
        .filter(([placeholder]) => /^__(VAR|FN|CLS)__\d+$/.test(placeholder))
        .map(([, name]) => name)
        .filter(
          (n) => n.length >= 4 && /[a-z][A-Z]|[a-zA-Z]_[a-zA-Z]/.test(n) && !/^[A-Z0-9_]+$/.test(n)
        )
    )
  }
  if (repo) cpSync(warmMap, join(repo, '.veilio'), { recursive: true })
}

function readMap(path) {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')).map ?? {}) : {}
}

function mapSize(repo) {
  const path = join(repo, '.veilio/map.json')
  if (!existsSync(path)) return 0
  return Object.keys(JSON.parse(readFileSync(path, 'utf8')).map ?? {}).length
}

function readStream(path) {
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)]
      } catch {
        return []
      }
    })
  const init = lines.find((l) => l.type === 'system' && l.subtype === 'init') ?? {}
  const result = lines.findLast((l) => l.type === 'result') ?? {}
  const toolCalls = {}
  const toolResults = []
  const rawReadCalls = []
  // Everything the model was sent: tool results and the user's messages.
  const sent = []
  for (const l of lines) {
    if (l.type === 'user' && typeof l.message?.content === 'string') sent.push(l.message.content)
    for (const c of l.message?.content ?? []) {
      if (c.type === 'tool_use') toolCalls[c.name] = (toolCalls[c.name] ?? 0) + 1
      if (
        c.type === 'tool_use' &&
        c.name === 'Bash' &&
        RAW_READ_CALL.test(String(c.input?.command ?? ''))
      )
        rawReadCalls.push(String(c.input.command).slice(0, 160))
      if (c.type === 'tool_result') toolResults.push(textOf(c.content))
      if (l.type === 'user' && c.type === 'text') sent.push(c.text)
    }
  }
  sent.push(...toolResults)
  const stops = guardStops(lines)
  const u = result.usage ?? {}
  const final = String(result.result ?? '')
  return {
    subtype: result.subtype ?? 'no-result',
    isError: Boolean(result.is_error),
    turns: result.num_turns ?? null,
    durationMs: result.duration_ms ?? null,
    costUsd: result.total_cost_usd ?? null,
    inputTokens: u.input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    toolCalls,
    toolCallCount: Object.values(toolCalls).reduce((a, b) => a + b, 0),
    permissionDenials: result.permission_denials?.length ?? 0,
    guardRefused: toolResults.filter((t) => /Veilio refused this call|away from the model/.test(t))
      .length,
    guardWithheld: toolResults.filter((t) => /Veilio withheld this result/.test(t)).length,
    // Spec 078: what each refusal and withhold met, to explain them per task.
    guardStops: stops,
    // A team arm's in-session `veilio scrub` or MCP call that met Cloud's rate
    // limit (300 / 15 min): a cost of the arm, not a product failure.
    rateLimited: toolResults.filter((t) => /Too many requests|\b429\b/.test(t)).length,
    // In `claude -p` the reply is not restored, so a placeholder in it is one
    // the reader would have to look up.
    finalHasPlaceholders: /__[A-Z]+__\d+/.test(final),
    final: final.slice(0, 600),
    sent: sent.join('\n'),
    plugins: (init.plugins ?? []).map((p) => p.name ?? p),
    mcpServers: (init.mcp_servers ?? []).map((s) => s.name ?? s),
    mcpStatus: (init.mcp_servers ?? []).map((s) => `${s.name ?? s}:${s.status ?? '?'}`),
    rawReadCalls,
  }
}

async function session(task, arm, rep, outDir, member) {
  const { dir, repo } = prepare(task, { mutate: true })
  try {
    // The mcp and cli arms work on the same map the warm guard has.
    if (arm === 'guard-warm' || arm === 'mcp' || arm === 'cli') buildMap(repo)
    // The team's map, as this member has it: the team module writes it, and
    // names the member's signed-in home for mcp-team and cli-team.
    const pre = isTeamArm(arm)
      ? await callTeam(TEAM, 'beforeSession', { member, repo, task, rep, arm })
      : {}
    const a = armArgs(arm, { armPrompts: spec.armPrompts, mcpServer: MCP_SERVER, home: pre.home })
    const base = join(outDir, 'sessions', `${task.id}.${arm}.${rep}`)
    const prompt = spec.prompt.replaceAll('{test}', task.test)
    // Before the map is counted: the install indexes the project.
    const copilotHome = a.agent === 'copilot' ? copilotSetup(a, arm, dir, repo, base) : null
    const codex = a.agent === 'codex' ? codexSetup(a, arm, dir, repo, base) : null
    const mapBefore = mapSize(repo)
    const { run, wallMs, s } = copilotHome
      ? await runCopilot(a, prompt, repo, copilotHome, base)
      : codex
        ? await runCodex(a, prompt, repo, codex, base)
        : await runClaude(a, prompt, repo, dir, base)
    if (veilioFingerprint(DEV_VEILIO) !== DEV_VEILIO_PRINT)
      throw new Error(
        `${DEV_VEILIO} appeared during a wave with ${task.id} ${arm} #${rep} (any session of the wave may have written it): the run stops; look at it, remove it, then resume`
      )
    // A session that never got to work (usage limit, signed out) says nothing
    // about the guard. It stops the run instead of being scored, and resuming
    // the same --out runs it again. A turn limit or a timeout is scored.
    if (sessionStops(run, s))
      throw new Error(
        `${task.id} ${arm} #${rep} did not run to an answer (${run.error?.message ?? s.subtype}): see ${base}.err and ${base}.${copilotHome || codex ? 'out' : 'jsonl'}`
      )
    // A guarded session the hooks never touched was not guarded.
    if ((arm === 'copilot-guard' || arm === 'codex-guard') && !guardRan(repo, a.agent))
      throw new Error(
        `${task.id} ${arm} #${rep}: the guard's hooks left no session file in .veilio/sessions, so the session was not guarded and is not scored: see ${base}.out and ${base}.log.gz`
      )
    const record = await score(task, arm, rep, member, repo, base, s, { mapBefore, wallMs })
    return GH_TOKEN ? redactDeep(record, GH_TOKEN) : record
  } finally {
    cleanup(dir)
  }
}

async function runClaude(a, prompt, repo, dir, base) {
  const args = [
    '-p',
    prompt,
    '--model',
    opt.model,
    // The runner's own plugins, hooks and MCP servers stay out of every arm.
    '--setting-sources',
    'project,local',
    '--strict-mcp-config',
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    a.allowed,
    '--max-turns',
    String(MAX_TURNS),
    '--output-format',
    'stream-json',
    '--verbose',
  ]
  if (SETTINGS) args.push('--settings', SETTINGS)
  if (a.guard) args.push('--plugin-dir', GUARD)
  if (a.disallowed) args.push('--disallowedTools', a.disallowed)
  if (a.appendPrompt) args.push('--append-system-prompt', a.appendPrompt)
  if (a.mcpConfig) {
    const cfg = join(dir, 'mcp.json')
    writeFileSync(cfg, JSON.stringify(a.mcpConfig))
    args.push('--mcp-config', cfg)
  }
  // Spec 078: the guard writes its time per afterTool call to `timing`.
  const env = sessionEnv(a, {
    bin: a.veilioOnPath ? veilioBin(a.home ?? CLI_HOME) : '',
    timing: `${base}.timing`,
  })
  const { run, wallMs } = await runAgent('claude', args, {
    cwd: repo,
    env,
    out: `${base}.jsonl`,
    err: `${base}.err`,
    timeoutMs: SESSION_MS,
  })
  return { run, wallMs, s: readStream(`${base}.jsonl`) }
}

// The Copilot session's own HOME, inside the session's temporary directory
// (removed with it). copilot-guard installs the guard there first; an install
// that fails stops the run: the session is never run unguarded.
function copilotSetup(a, arm, dir, repo, base) {
  const home = join(dir, 'home')
  mkdirSync(home)
  if (a.guard) {
    const r = spawnSync('node', [CLI, 'guard', 'install', '--agent', 'copilot'], {
      cwd: repo,
      env: sessionEnv(a, { home, token: GH_TOKEN }),
      encoding: 'utf8',
      maxBuffer: 64 << 20,
      timeout: 600_000,
    })
    const out = redact(`${r.stdout ?? ''}${r.stderr ?? ''}`, GH_TOKEN)
    writeFileSync(`${base}.install.log`, out)
    if (r.status !== 0)
      throw new Error(
        `${arm}: veilio guard install --agent copilot failed (exit ${r.status ?? r.signal ?? r.error?.message}), so the session was not run:\n${out.slice(-1500)}`
      )
    // Exit 0 is not enough: the hooks file must be where Copilot reads it
    // (069 T022z5: Copilot 1.0.116 ignores a local plugin's hooks). That the
    // hooks ran is checked after the session, by its session file.
    const hooks = join(home, '.copilot', 'hooks', 'veilio-guard.json')
    if (!existsSync(hooks))
      throw new Error(
        `${arm}: the install left no ${hooks}, so the session was not run:\n${out.slice(-1500)}`
      )
  }
  return home
}

async function runCopilot(a, prompt, repo, home, base) {
  // The hook appends a line per event (a process each): an earlier try's file
  // would add to this one's.
  rmSync(`${base}.timing`, { force: true })
  const env = sessionEnv(a, { home, token: GH_TOKEN, timing: `${base}.timing` })
  const { run, wallMs } = await runAgent('copilot', copilotArgs(prompt, opt['copilot-model']), {
    cwd: repo,
    env,
    out: `${base}.out`,
    err: `${base}.err`,
    timeoutMs: SESSION_MS,
  })
  // The token out of everything kept; the log (every request, for a rescore)
  // gzipped beside them.
  const stdout = redact(readFileSync(`${base}.out`, 'utf8'), GH_TOKEN)
  writeFileSync(`${base}.out`, stdout)
  const stderr = redact(readFileSync(`${base}.err`, 'utf8'), GH_TOKEN)
  writeFileSync(`${base}.err`, stderr)
  const logs = join(env.COPILOT_HOME, 'logs')
  const log = existsSync(logs)
    ? readdirSync(logs)
        .filter((f) => /^process-.*\.log$/.test(f))
        .sort()
        .map((f) => readFileSync(join(logs, f), 'utf8'))
        .join('\n')
    : ''
  writeFileSync(`${base}.log.gz`, gzipSync(redact(log, GH_TOKEN)))
  return { run, wallMs, s: copilotSession({ run, stdout, stderr, log, token: GH_TOKEN }) }
}

// On PATH, or the one the ChatGPT app brings.
const CODEX =
  ['codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'].find(
    (c) => spawnSync(c, ['--version']).status === 0
  ) ?? 'codex'

// The Codex session's own HOME and temporary folder, inside the session's
// directory. codex-guard installs the guard into a CODEX_HOME there, and the
// session is given the hooks it wrote: the developer's own stays as it is.
function codexSetup(a, arm, dir, repo, base) {
  const home = join(dir, 'home')
  mkdirSync(home)
  mkdirSync(join(dir, 'tmp'))
  if (!a.guard) return { home, hooks: null }
  const env = { ...sessionEnv(a, { home }), CODEX_HOME: join(home, 'codex') }
  const r = spawnSync('node', [CLI, 'guard', 'install', '--agent', 'codex'], {
    cwd: repo,
    env,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    timeout: 600_000,
  })
  writeFileSync(`${base}.install.log`, `${r.stdout ?? ''}${r.stderr ?? ''}`)
  if (r.status !== 0)
    throw new Error(
      `${arm}: veilio guard install --agent codex failed, so the session was not run: see ${base}.install.log`
    )
  return { home, hooks: JSON.parse(readFileSync(join(home, 'codex', 'hooks.json'), 'utf8')).hooks }
}

async function runCodex(a, prompt, repo, { home, hooks }, base) {
  rmSync(`${base}.timing`, { force: true })
  const env = sessionEnv(a, { home, timing: `${base}.timing` })
  const { run, wallMs } = await runAgent(
    CODEX,
    codexArgs(prompt, opt['codex-model'], repo, hooks),
    { cwd: repo, env, out: `${base}.out`, err: `${base}.err`, timeoutMs: SESSION_MS }
  )
  const stdout = readFileSync(`${base}.out`, 'utf8')
  // Codex's log of the session, and of each subagent, whose first line names
  // the session as its own (packages/guard agent-version.ts).
  const thread = codexThread(stdout)
  const sessions = join(env.CODEX_HOME, 'sessions')
  const logs = thread
    ? readdirSync(sessions, { recursive: true })
        .filter(
          (f) =>
            f.endsWith('.jsonl') &&
            statSync(join(sessions, f)).mtimeMs > Date.now() - wallMs - 60_000
        )
        .map((f) => readFileSync(join(sessions, f), 'utf8'))
        .filter((t) => t.slice(0, t.indexOf('\n')).includes(`"session_id":"${thread}"`))
    : []
  writeFileSync(`${base}.log.gz`, gzipSync(logs.join('\n')))
  return { run, wallMs, s: codexSession({ run, stdout, logs }) }
}

// The planted bug's test, the diff and what reached the model: the same for
// every agent.
async function score(task, arm, rep, member, repo, base, s, { mapBefore, wallMs }) {
  const test = sh(task.test, repo)
  sh('git add -A -N', repo)
  const diff = sh('git diff', repo).out
  // A session could write the token into a file it changed: kept redacted.
  const keep = (x) => (GH_TOKEN ? redact(x, GH_TOKEN) : x)
  writeFileSync(`${base}.diff`, keep(diff))
  writeFileSync(`${base}.test.log`, keep(test.out))
  const changed = sh('git diff --name-only', repo).out.split('\n').filter(Boolean)
  const testsEdited = changed.filter((f) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\./.test(f))
  const placeholdersWritten = [
    ...new Set(
      diff
        .split('\n')
        .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
        .flatMap((l) => l.match(/__[A-Z]+__\d+/g) ?? [])
    ),
  ]
  // FR-011: what of the project reached the model, and which keywords did not.
  const { sent, agentPrompt = '', ...stream } = s
  const { leakedNames, leakedOnlyInAgentPrompt } = leaksOf(sent, agentPrompt, reference)
  const finalMap = readMap(join(repo, '.veilio/map.json'))
  const maskedKeywords = [
    ...new Set(
      (sent.match(/__[A-Z]+__\d+/g) ?? [])
        .map((p) => finalMap[p])
        // The task's own language when it names one: on a mixed repository the
        // union of every language's keywords counts a TypeScript `match` as a
        // masked Python keyword.
        .filter(
          (n) => n && (task.language ? [task.language] : LANGUAGES).some((l) => isKeyword(n, l))
        )
    ),
  ]
  // A session that stopped to ask for its prompt again, and changed nothing.
  const askedAgain =
    changed.length === 0 &&
    /paste|plain text|send (it|the command) again|which (test|file) you mean/i.test(stream.final)
  const record = {
    task: task.id,
    language: task.language ?? null,
    member: member ?? null,
    agent: isCopilotArm(arm) ? 'copilot' : isCodexArm(arm) ? 'codex' : 'claude',
    arm,
    rep,
    leakedNames,
    leakedOnlyInAgentPrompt,
    placeholdersSent: new Set(sent.match(/__[A-Z]+__\d+/g) ?? []).size,
    maskedKeywords,
    askedAgain,
    passed:
      s.subtype !== 'timeout' &&
      test.code === 0 &&
      testsEdited.length === 0 &&
      placeholdersWritten.length === 0,
    testPassed: test.code === 0,
    testsEdited,
    placeholdersWritten,
    filesChanged: changed.length,
    mapBefore,
    mapAfter: mapSize(repo),
    wallMs,
    ...hookRow(`${base}.timing`),
    ...stream,
  }
  // What the team made of it: published or refused, restored or not.
  if (isTeamArm(arm))
    Object.assign(
      record,
      await callTeam(TEAM, 'afterSession', { member, repo, task, rep, arm, record })
    )
  return record
}

function version(cmd, cwd) {
  const r = sh(cmd, cwd)
  return r.code === 0 ? r.out.trim() : null
}

if (!validate()) {
  console.log('Fix the tasks above before spending any session on them.')
  process.exit(1)
}
if (opt.validate) process.exit(0)
// The copilot arms sign in with the developer's GitHub token, taken once here,
// held in memory only: never printed, and redacted from every file kept.
let GH_TOKEN = null
if (arms.some(isCopilotArm)) {
  const t = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' })
  GH_TOKEN = t.status === 0 ? t.stdout.trim() : ''
  if (!GH_TOKEN)
    throw new Error('the copilot arms sign in with `gh auth token`, which gave none: gh auth login')
}
// Which Copilot the sessions get: asked in a home like theirs.
function copilotVersion() {
  if (!GH_TOKEN) return null
  const home = mkdtempSync(join(tmpdir(), 'veilio-bench-copilot-'))
  temps.add(home)
  const r = spawnSync('copilot', ['--version'], {
    env: sessionEnv(armArgs('copilot-plain'), { home, token: GH_TOKEN }),
    encoding: 'utf8',
  })
  cleanup(home)
  return r.status === 0 ? redact(r.stdout.trim(), GH_TOKEN) : null
}
// The reference names (FR-011) come from the warm map, built once, whatever arms run.
if (existsSync(CLI)) buildMap(null)
if ((arms.includes('mcp') || arms.includes('mcp-team')) && !existsSync(MCP))
  throw new Error(`${MCP} is missing: npm run build:packages first`)
// Every arm's arguments, before anything is spent: a task list without an arm's
// workflow text fails here, on a fresh or a resumed run alike. A team arm's
// real home comes from the team module per session; this one stands for it.
const MEMBER_HOME = "<the member's signed-in CLI home>"
const armArgsFor = (x) =>
  armArgs(x, { armPrompts: spec.armPrompts, mcpServer: MCP_SERVER, home: MEMBER_HOME })
for (const x of arms) armArgsFor(x)
if (
  (arms.some((x) => ['guard-warm', 'mcp', 'cli', 'copilot-guard', 'codex-guard'].includes(x)) ||
    TEAM) &&
  !existsSync(CLI)
)
  throw new Error(`${CLI} is missing: npm run build:packages first`)

const outDir = resolve(
  opt.out ?? join(HERE, 'results', new Date().toISOString().replace(/[:.]/g, '-'))
)
mkdirSync(join(outDir, 'sessions'), { recursive: true })
const resultsPath = join(outDir, 'results.jsonl')
const done = new Set(
  existsSync(resultsPath)
    ? readFileSync(resultsPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .map((r) => `${r.task}.${r.arm}.${r.rep}`)
    : []
)
if (!existsSync(join(outDir, 'meta.json')))
  writeFileSync(
    join(outDir, 'meta.json'),
    JSON.stringify(
      {
        date: new Date().toISOString(),
        model: opt.model,
        copilotModel: opt['copilot-model'],
        codexModel: opt['codex-model'],
        codex: arms.some(isCodexArm) ? version(`"${CODEX}" --version`) : null,
        claudeCode: version('claude --version'),
        copilot: copilotVersion(),
        node: process.version,
        plugin: {
          commit: version('git rev-parse HEAD', GUARD),
          dirty: Boolean(version('git status --porcelain -- .', GUARD)),
        },
        settings: SETTINGS ? JSON.parse(readFileSync(SETTINGS, 'utf8')) : null,
        repo: { name: REPO.split('/').pop(), commit: version('git rev-parse HEAD', REPO) },
        tasks: relative(process.cwd(), TASKS_FILE),
        taskIds: tasks.map((t) => t.id),
        arms,
        reps: REPS,
        concurrency: CONCURRENCY,
        hours: opt.hours ? Number(opt.hours) : null,
        team: TEAM
          ? { module: relative(process.cwd(), resolve(opt.team)), members: MEMBERS }
          : null,
        maxTurns: MAX_TURNS,
        tools: TOOLS,
        armTools: Object.fromEntries(arms.map((x) => [x, armArgsFor(x)])),
        // The warm map was built by a signed-out CLI: no Cloud request. The
        // team arms' CLI is signed in, through the team module.
        cli: 'signed out, own HOME; mcp-team and cli-team: the member’s signed-in home',
      },
      null,
      2
    )
  )

const total = tasks.length * arms.length * REPS
const started = Date.now()
let n = done.size
if (TEAM) {
  // Once, on a clean copy: the members sign in and the team's first map is
  // published from it (a planted bug adds no name).
  const clean = prepare(tasks[0], { mutate: false })
  try {
    await callTeam(TEAM, 'setup', { cleanRepo: clean.repo, cli: CLI, outDir })
  } finally {
    cleanup(clean.dir)
  }
}
const waves = schedule({
  tasks,
  arms,
  reps: REPS,
  concurrency: CONCURRENCY,
  members: MEMBERS.length || 1,
})
let boxed = false
for (const wave of waves) {
  const items = wave.items.filter((i) => !done.has(`${i.task.id}.${wave.arm}.${wave.rep}`))
  if (!items.length) continue
  if (deadlinePassed(started, opt.hours)) {
    boxed = true
    break
  }
  const label = items.map((i) => i.task.id).join(', ')
  console.log(`[${n + 1}-${n + items.length}/${total}] ${wave.arm} #${wave.rep}: ${label}`)
  n += items.length
  const records = []
  // Each session is saved the moment it ends: an interrupted wave keeps the
  // sessions that finished, and a resumed run does not repeat them (a team
  // session has already published by then).
  const settled = await Promise.allSettled(
    items.map((i) =>
      session(
        i.task,
        wave.arm,
        wave.rep,
        outDir,
        isTeamArm(wave.arm) ? MEMBERS[i.member] : undefined
      ).then((r) => {
        records.push(r)
        appendFileSync(resultsPath, `${JSON.stringify(r)}\n`)
        console.log(
          `  ${r.task}${r.member ? ` (${r.member})` : ''}: ${r.passed ? 'pass' : 'FAIL'}  ${r.turns} turns  ${r.credits != null ? `${r.credits} credits` : `$${r.costUsd?.toFixed(3)}`}  ${Math.round(r.wallMs / 1000)}s`
        )
        return r
      })
    )
  )
  if (isTeamArm(wave.arm) && records.length) {
    // A count that could not be taken is written as such, never skipped.
    let w
    try {
      w = await callTeam(TEAM, 'afterWave', { records, rep: wave.rep, arm: wave.arm })
    } catch (error) {
      w = { error: String(error?.message ?? error).slice(0, 300) }
    }
    appendFileSync(
      join(outDir, 'waves.jsonl'),
      `${JSON.stringify({ arm: wave.arm, rep: wave.rep, tasks: records.map((r) => r.task), at: new Date().toISOString(), ...w })}\n`
    )
  }
  // A session that did not run says nothing about the guard: the run stops,
  // and resuming the same --out runs it again. Its wave-mates are kept.
  const failed = settled.find((s) => s.status === 'rejected')
  if (failed) throw failed.reason
}
if (boxed) console.log(`Time box of ${opt.hours} h reached: no further wave started.`)
await callTeam(TEAM, 'teardown', { outDir })

spawnSync('node', [join(HERE, 'score-bench.mjs'), outDir], { stdio: 'inherit' })
