// node --test plugins/veilio-guard/tests/bench/bench-lib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  ARM_ORDER,
  TOOLS,
  armArgs,
  timingDrift,
  byLanguage,
  COPILOT_TOOLS,
  baselineOf,
  callTeam,
  COPILOT_MODEL,
  codexArgs,
  codexSession,
  codexThread,
  copilotArgs,
  contextTokens,
  copilotSent,
  leaksOf,
  copilotSession,
  guardRan,
  pluginListed,
  redactDeep,
  runAgent,
  sessionStops,
  textOf,
  deadlinePassed,
  isCopilotArm,
  isTeamArm,
  parseCopilotFooter,
  redact,
  wireRequests,
  loadTeam,
  schedule,
  sessionEnv,
  veilioFingerprint,
  teamTable,
  guardStops,
  hookTimes,
  hookRow,
} from './bench-lib.mjs'

const tasks = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id }))
const arms = ['plain', 'guard-warm', 'guard-team']

test('every (task, arm, rep) is scheduled exactly once', () => {
  const waves = schedule({ tasks, arms, reps: 3, concurrency: 4, members: 4 })
  const seen = waves.flatMap((w) => w.items.map((i) => `${i.task.id}.${w.arm}.${w.rep}`))
  assert.equal(seen.length, tasks.length * arms.length * 3)
  assert.equal(new Set(seen).size, seen.length)
})

test('a wave holds one arm and up to n different tasks', () => {
  for (const w of schedule({ tasks, arms, reps: 2, concurrency: 4, members: 4 })) {
    assert.ok(w.items.length <= 4 && w.items.length > 0)
    assert.equal(new Set(w.items.map((i) => i.task.id)).size, w.items.length)
    assert.ok(arms.includes(w.arm))
  }
})

test('the arm that runs first turns with every group and rep', () => {
  const waves = schedule({ tasks, arms, reps: 2, concurrency: 4, members: 4 })
  const firsts = new Set()
  for (let i = 0; i < waves.length; i += arms.length) firsts.add(waves[i].arm)
  assert.equal(firsts.size, arms.length)
})

test('in a wave every member has its own task, and a task changes member between reps', () => {
  const waves = schedule({ tasks, arms: ['guard-team'], reps: 3, concurrency: 4, members: 4 })
  for (const w of waves) assert.equal(new Set(w.items.map((i) => i.member)).size, w.items.length)
  for (const t of tasks) {
    const members = waves.flatMap((w) =>
      w.items.filter((i) => i.task.id === t.id).map((i) => i.member)
    )
    assert.equal(new Set(members).size, 3, `${t.id} worked by ${members}`)
  }
})

test('concurrency 1 keeps the old order: per rep, per task, the arms turning', () => {
  const waves = schedule({
    tasks: tasks.slice(0, 2),
    arms: ['plain', 'guard-cold', 'guard-warm'],
    reps: 1,
    concurrency: 1,
    members: 1,
  })
  const order = waves.map((w) => `${w.items[0].task.id}.${w.arm}`)
  // arm = arms[(k + i + rep) % 3], rep 1
  assert.deepEqual(order, [
    'a.guard-cold',
    'a.guard-warm',
    'a.plain',
    'b.guard-warm',
    'b.plain',
    'b.guard-cold',
  ])
})

test('no wave starts after the time box; no box, no limit', () => {
  const start = 1_000_000
  assert.equal(deadlinePassed(start, 3, start + 3 * 3600_000 - 1), false)
  assert.equal(deadlinePassed(start, 3, start + 3 * 3600_000), true)
  assert.equal(deadlinePassed(start, undefined, start + 1e12), false)
})

test('every arm may run each language test command', () => {
  for (const p of [
    'Bash(npx vitest:*)',
    'Bash(python3 -m unittest:*)',
    'Bash(mvn:*)',
    'Bash(ruby:*)',
  ])
    assert.ok(TOOLS.split(',').includes(p), p)
})

test('the score groups sessions by arm and language', () => {
  const runs = [
    { arm: 'plain', language: 'java', passed: true },
    { arm: 'plain', language: 'java', passed: false },
    { arm: 'guard-team', language: 'ruby', passed: true },
    { arm: 'plain' },
  ]
  const g = byLanguage(runs)
  assert.deepEqual(Object.keys(g).sort(), ['java', 'ruby', 'unknown'])
  assert.equal(g.java.plain.length, 2)
  assert.equal(g.ruby['guard-team'].length, 1)
})

test('the team arm needs a team module', async () => {
  await assert.rejects(() => loadTeam(null, ['plain', 'guard-team']), /guard-team needs --team/)
  assert.equal(await loadTeam(null, ['plain', 'guard-warm']), null)
})

test('the mcp-team and cli-team arms need a team module too; mcp and cli do not', async () => {
  await assert.rejects(() => loadTeam(null, ['mcp', 'mcp-team']), /mcp-team needs --team/)
  await assert.rejects(() => loadTeam(null, ['cli-team']), /cli-team needs --team/)
  assert.equal(await loadTeam(null, ['plain', 'mcp', 'cli']), null)
  assert.deepEqual(
    ['plain', 'guard-warm', 'guard-team', 'mcp', 'mcp-team', 'cli', 'cli-team'].filter(isTeamArm),
    ['guard-team', 'mcp-team', 'cli-team']
  )
})

test('a team module must implement every hook', async () => {
  const url = 'data:text/javascript,export default { members: () => ["m1"] }'
  await assert.rejects(() => loadTeam(url, ['guard-team']), /missing setup/)
})

test('team hooks are called with their arguments and their fields come back', async () => {
  const calls = []
  const team = {
    members: () => ['m1', 'm2'],
    setup: async (a) => calls.push(['setup', Object.keys(a).sort().join()]),
    beforeSession: async (a) => calls.push(['before', a.member]),
    afterSession: async (a) => (
      calls.push(['after', a.member, a.record.passed]),
      { publish: 'ok' }
    ),
    afterWave: async (a) => (calls.push(['wave', a.records.length]), { clashes: 0 }),
    teardown: async () => calls.push(['teardown']),
  }
  await callTeam(team, 'setup', { cleanRepo: '/x', cli: '/cli', outDir: '/o' })
  await callTeam(team, 'beforeSession', { member: 'm1', repo: '/r', task: { id: 'a' } })
  const extra = await callTeam(team, 'afterSession', {
    member: 'm1',
    repo: '/r',
    task: { id: 'a' },
    record: { passed: true },
  })
  const wave = await callTeam(team, 'afterWave', { records: [{}, {}] })
  await callTeam(team, 'teardown', {})
  assert.deepEqual(extra, { publish: 'ok' })
  assert.deepEqual(wave, { clashes: 0 })
  assert.deepEqual(calls, [
    ['setup', 'cleanRepo,cli,outDir'],
    ['before', 'm1'],
    ['after', 'm1', true],
    ['wave', 2],
    ['teardown'],
  ])
  // No module (the arm is not a team arm): nothing is called, nothing comes back.
  assert.deepEqual(await callTeam(null, 'afterSession', {}), {})
})

test('plain and guard arms keep their tools and get no extra prompt or server', () => {
  for (const arm of ['plain', 'guard-cold', 'guard-warm', 'guard-team']) {
    const a = armArgs(arm, {})
    assert.equal(a.allowed, TOOLS)
    assert.equal(a.disallowed, null)
    assert.equal(a.mcpConfig, null)
    assert.equal(a.appendPrompt, null)
    assert.equal(a.guard, arm !== 'plain')
    assert.equal(a.veilioOnPath, false)
  }
})

test('the mcp arm reads only through the MCP server and restores with the CLI', () => {
  const server = { command: 'node', args: ['/mcp/index.js'], env: { HOME: '/h' } }
  const a = armArgs('mcp', { armPrompts: { mcp: 'use anonymize_file' }, mcpServer: server })
  assert.equal(a.guard, false)
  assert.deepEqual(a.mcpConfig, { mcpServers: { veilio: server } })
  const allowed = a.allowed.split(',')
  for (const t of [
    'mcp__veilio__anonymize_file',
    'mcp__veilio__symbol_map_summary',
    'Bash(veilio restore:*)',
  ])
    assert.ok(allowed.includes(t), t)
  for (const t of ['Read', 'Grep', 'Bash(cat:*)', 'Bash(grep:*)']) {
    assert.ok(!allowed.includes(t), `${t} still allowed`)
    assert.ok(a.disallowed.split(',').includes(t), `${t} not denied`)
  }
  assert.equal(a.appendPrompt, 'use anonymize_file')
  assert.equal(a.veilioOnPath, true)
})

test('the cli arm reads only through veilio scrub and restores with veilio restore', () => {
  const a = armArgs('cli', { armPrompts: { cli: 'use veilio scrub' } })
  assert.equal(a.guard, false)
  assert.equal(a.mcpConfig, null)
  const allowed = a.allowed.split(',')
  assert.ok(allowed.includes('Bash(veilio scrub:*)') && allowed.includes('Bash(veilio restore:*)'))
  for (const t of ['Read', 'Grep', 'Bash(cat:*)', 'Bash(grep:*)'])
    assert.ok(!allowed.includes(t), t)
  assert.equal(a.appendPrompt, 'use veilio scrub')
  assert.equal(a.veilioOnPath, true)
})

test('an mcp or cli arm without its workflow text is refused', () => {
  assert.throws(() => armArgs('mcp', { mcpServer: {} }), /armPrompts\.mcp/)
  assert.throws(() => armArgs('cli', {}), /armPrompts\.cli/)
  assert.throws(() => armArgs('mcp', { armPrompts: { mcp: 'x' } }), /mcpServer/)
})

const prompts = { mcp: 'use anonymize_file', cli: 'use veilio scrub' }
const solo = {
  command: 'node',
  args: ['/mcp/index.js'],
  env: { HOME: '/out', USERPROFILE: '/out' },
}

test('the mcp and cli arms keep the signed-out home', () => {
  assert.equal(armArgs('mcp', { armPrompts: prompts, mcpServer: solo }).home, null)
  assert.equal(armArgs('cli', { armPrompts: prompts }).home, null)
  // A member's home handed to a solo arm is ignored: it never signs a solo arm in.
  const a = armArgs('mcp', { armPrompts: prompts, mcpServer: solo, home: '/m1' })
  assert.equal(a.home, null)
  assert.deepEqual(a.mcpConfig.mcpServers.veilio.env, { HOME: '/out', USERPROFILE: '/out' })
})

test('mcp-team is the mcp arm with the MCP server in the member’s signed-in home', () => {
  const a = armArgs('mcp-team', { armPrompts: prompts, mcpServer: solo, home: '/m1' })
  const base = armArgs('mcp', { armPrompts: prompts, mcpServer: solo })
  assert.equal(a.allowed, base.allowed)
  assert.equal(a.disallowed, base.disallowed)
  assert.equal(a.guard, false)
  assert.equal(a.veilioOnPath, true)
  assert.equal(a.appendPrompt, 'use anonymize_file') // the product's own workflow text
  assert.equal(a.home, '/m1')
  const server = a.mcpConfig.mcpServers.veilio
  assert.deepEqual(Object.keys(a.mcpConfig.mcpServers), ['veilio'])
  assert.equal(server.command, 'node')
  assert.deepEqual(server.args, ['/mcp/index.js'])
  assert.deepEqual(server.env, { HOME: '/m1', USERPROFILE: '/m1', VEILIO_PROJECT: '' })
  // The solo server is not changed in place.
  assert.equal(solo.env.HOME, '/out')
})

test('cli-team is the cli arm with veilio in the member’s signed-in home', () => {
  const a = armArgs('cli-team', { armPrompts: prompts, home: '/m2' })
  const base = armArgs('cli', { armPrompts: prompts })
  assert.equal(a.allowed, base.allowed)
  assert.equal(a.disallowed, base.disallowed)
  assert.equal(a.mcpConfig, null)
  assert.equal(a.appendPrompt, 'use veilio scrub')
  assert.equal(a.home, '/m2')
  assert.equal(a.veilioOnPath, true)
  assert.equal(a.guard, false)
})

test('a team variant of the workflow text is taken when the task list has one', () => {
  const a = armArgs('cli-team', { armPrompts: { ...prompts, 'cli-team': 'team text' }, home: '/m' })
  assert.equal(a.appendPrompt, 'team text')
})

test('mcp-team and cli-team are refused without a member home, a server or workflow text', () => {
  assert.throws(() => armArgs('mcp-team', { armPrompts: prompts, mcpServer: solo }), /home/)
  assert.throws(() => armArgs('cli-team', { armPrompts: prompts }), /home/)
  assert.throws(() => armArgs('mcp-team', { armPrompts: prompts, home: '/m' }), /mcpServer/)
  assert.throws(() => armArgs('cli-team', { home: '/m' }), /armPrompts\.cli/)
})

test('guard-team is unchanged by a home', () => {
  assert.deepEqual(armArgs('guard-team', { home: '/m1' }), armArgs('guard-warm', {}))
})

test('the team table has a column per team arm: publish, refusals, restores, minted', () => {
  const t = (arm, team) => ({ arm, team })
  const restore = (right, left, leftLocal, wrong) => ({ right, left, leftLocal, wrong })
  const runs = [
    t('guard-team', {
      publish: 'ok',
      minted: 3,
      restore: restore(3, 0, 0, 0),
      requests: 4,
      pull: { refused: null },
      regressed: [],
    }),
    t('cli-team', {
      publish: 'cap',
      minted: 2,
      restore: restore(0, 1, 1, 0),
      requests: 5,
      pull: { refused: { reason: 'cap' } },
      regressed: ['__VAR__9'],
    }),
    t('cli-team', {
      publish: 'unchanged',
      minted: 0,
      restore: restore(0, 0, 0, 0),
      requests: 1,
      pull: { refused: null },
      regressed: [],
    }),
    { arm: 'plain' },
  ]
  const { arms, rows } = teamTable(runs)
  assert.deepEqual(arms, ['guard-team', 'cli-team']) // the score's arm order, only arms that ran
  const row = (label) => rows.find((r) => r[0] === label)?.slice(1)
  assert.deepEqual(row('sessions'), ['1', '2'])
  assert.deepEqual(row('publish ok'), ['1', '0'])
  assert.deepEqual(row('publish cap'), ['0', '1'])
  assert.deepEqual(row('publish unchanged'), ['0', '1'])
  assert.deepEqual(row('sessions with a refused publish'), ['0', '1'])
  assert.deepEqual(row('sessions whose reservation was refused'), ['0', '1'])
  assert.deepEqual(row('teammate placeholders restored right · left · left-local · wrong'), [
    '3 · 0 · 0 · 0',
    '0 · 1 · 1 · 0',
  ])
  assert.deepEqual(row('minted outside the local family after a refusal'), ['0', '1'])
  assert.deepEqual(row('new names minted in sessions'), ['3', '2'])
  assert.deepEqual(
    row('Cloud requests by the team module (pull and publish; not the sessions’ own)'),
    ['4', '6']
  )
  assert.deepEqual(teamTable([{ arm: 'plain' }]), { arms: [], rows: [] })
})

test('the score lists every arm in the run order, the Copilot arms last', () => {
  assert.deepEqual(
    ARM_ORDER.filter((a) => a !== 'guard-cold'),
    [
      'plain',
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
  )
})

// An mcp or cli arm's session keeps the runner's HOME: Claude Code is "Not
// logged in" under any other (checked 2026-10-31). Its own `veilio` wrapper
// comes first on PATH, and the runner checks the developer's ~/.veilio after
// each session instead (veilioFingerprint).
test('the mcp and cli arms keep HOME and put the arm wrapper first on PATH', () => {
  const runner = {
    HOME: '/dev-home',
    USERPROFILE: '/dev-home',
    PATH: '/usr/bin',
    VEILIO_PROJECT: 'p',
    OTHER: 'x',
  }
  for (const arm of ['mcp', 'cli', 'mcp-team', 'cli-team']) {
    const a = armArgs(arm, {
      armPrompts: { mcp: 'm', cli: 'c' },
      mcpServer: { command: 'node' },
      home: '/member',
    })
    const env = sessionEnv(a, { env: runner, bin: '/bin-dir' })
    assert.equal(env.HOME, '/dev-home', arm)
    assert.equal(env.USERPROFILE, '/dev-home', arm)
    assert.equal(env.CLAUDE_CONFIG_DIR, undefined, arm)
    assert.equal(env.VEILIO_PROJECT, '', arm)
    assert.equal(env.PATH, '/bin-dir:/usr/bin', arm)
    assert.equal(env.OTHER, 'x', arm)
  }
  for (const arm of ['plain', 'guard-warm', 'guard-team'])
    assert.equal(sessionEnv(armArgs(arm, {}), { env: runner, bin: '' }), runner, arm)
})

test('the ~/.veilio fingerprint changes when any file in it changes, and is empty when absent', () => {
  const d = mkdtempSync(join(tmpdir(), 'fp-'))
  try {
    assert.equal(veilioFingerprint(join(d, 'none')), '')
    mkdirSync(join(d, 'v', 'maps'), { recursive: true })
    writeFileSync(join(d, 'v', 'credential.json'), '{}')
    const before = veilioFingerprint(join(d, 'v'))
    assert.equal(veilioFingerprint(join(d, 'v')), before)
    writeFileSync(join(d, 'v', 'maps', 'm.json'), '{}')
    const added = veilioFingerprint(join(d, 'v'))
    assert.notEqual(added, before)
    writeFileSync(join(d, 'v', 'credential.json'), '{"t":1}')
    assert.notEqual(veilioFingerprint(join(d, 'v')), added)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

// Spec 069 T022: the same tasks with GitHub Copilot CLI instead of Claude Code.
test('the Copilot arms are read against copilot-plain, every other arm against plain', () => {
  assert.equal(isCopilotArm('copilot-plain'), true)
  assert.equal(isCopilotArm('copilot-guard'), true)
  assert.equal(isCopilotArm('guard-cold'), false)
  assert.equal(baselineOf('copilot-guard'), 'copilot-plain')
  assert.equal(baselineOf('copilot-plain'), 'copilot-plain')
  for (const a of ['plain', 'guard-warm', 'mcp', 'cli-team']) assert.equal(baselineOf(a), 'plain')
})

test('copilot-guard is the guarded Copilot arm; neither gets an extra prompt, server or wrapper', () => {
  for (const arm of ['copilot-plain', 'copilot-guard']) {
    const a = armArgs(arm, {})
    assert.equal(a.agent, 'copilot', arm)
    assert.equal(a.guard, arm === 'copilot-guard', arm)
    assert.equal(a.allowed, COPILOT_TOOLS.join(','), arm)
    assert.equal(a.mcpConfig, null, arm)
    assert.equal(a.appendPrompt, null, arm)
    assert.equal(a.veilioOnPath, false, arm)
  }
  assert.equal(armArgs('plain', {}).agent, 'claude')
})

test('Copilot gets the tools every Claude arm has: writes, and the same shell commands', () => {
  assert.equal(COPILOT_TOOLS[0], 'write')
  const shells = TOOLS.split(',').filter((t) => t.startsWith('Bash('))
  assert.equal(COPILOT_TOOLS.length, shells.length + 1)
  for (const t of [
    'shell(npx vitest:*)',
    'shell(npm run test:*)',
    'shell(mvn:*)',
    'shell(git diff:*)',
  ])
    assert.ok(COPILOT_TOOLS.includes(t), t)
  // Copilot names a python3 command `python3`: the narrower rule never matches.
  assert.ok(COPILOT_TOOLS.includes('shell(python3:*)'))
  assert.ok(COPILOT_TOOLS.every((t) => t === 'write' || t.endsWith(':*)')))
})

test("a Claude model on Copilot: its system prompt is the agent's own, tool calls and results are read", () => {
  const s = copilotSent([
    {
      model: 'claude-sonnet-5.5',
      system: [{ type: 'text', text: '- `todos`: id, created_at, updated_at' }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'fix\nPromptName' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'AssistantName' },
            { type: 'tool_use', id: 'u1', name: 'bash', input: { command: 'cat a.py' } },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'u1',
              content: [{ type: 'text', text: 'x\nResultName' }],
            },
          ],
        },
        { role: 'user', content: [{ type: 'something_new', body: 'OddPart' }] },
      ],
    },
  ])
  assert.ok(words(s.agentPrompt).has('created_at'))
  assert.ok(!words(s.sent).has('created_at'))
  for (const n of ['PromptName', 'ResultName', 'OddPart']) assert.ok(words(s.sent).has(n), n)
  assert.ok(!words(s.sent).has('AssistantName'))
  assert.deepEqual(s.toolResults, ['x\nResultName'])
  assert.deepEqual(s.toolCalls, { bash: 1 })
  assert.deepEqual(s.shellCommands, ['cat a.py'])
  assert.deepEqual(leaksOf(s.sent, s.agentPrompt, new Set(['created_at', 'ResultName'])), {
    leakedNames: ['created_at', 'ResultName'],
    leakedOnlyInAgentPrompt: ['created_at'],
  })
})

test('a Copilot session is headless, offline for its tools and logs what the model was sent', () => {
  const args = copilotArgs('fix it', 'some-model')
  assert.deepEqual(args.slice(0, 6), ['-p', 'fix it', '--deny-url', '*', '--log-level', 'debug'])
  const allowed = args.flatMap((x, i) => (args[i - 1] === '--allow-tool' ? [x] : []))
  assert.deepEqual(allowed, COPILOT_TOOLS)
  assert.ok(!args.includes('--allow-all-tools'))
})

// Left to itself Copilot picks the model, and with it the tool set and the
// price: `rg` and `apply_patch` on one, `grep`, `edit` and `create` on another,
// at 30 times the credits (the live run of 2026-11-25).
test('a Copilot session names its model, and none is started without one', () => {
  const args = copilotArgs('fix it', 'some-model')
  assert.equal(args[args.indexOf('--model') + 1], 'some-model')
  assert.equal(args.filter((x) => x === '--model').length, 1)
  assert.throws(() => copilotArgs('fix it'), /--copilot-model/)
  assert.throws(() => copilotArgs('fix it', ''), /--copilot-model/)
  // The model the pilots ran on, and the bench's default for these arms.
  assert.equal(COPILOT_MODEL, 'gpt-6-luna')
  assert.deepEqual(copilotArgs('fix it', COPILOT_MODEL).slice(-2), ['--model', 'gpt-6-luna'])
})

test('a Copilot session runs in its own HOME and COPILOT_HOME, signed in by GH_TOKEN only', () => {
  const runner = {
    HOME: '/dev-home',
    USERPROFILE: '/dev-home',
    PATH: '/usr/bin',
    VEILIO_PROJECT: 'p',
    COPILOT_GITHUB_TOKEN: 'other',
    GITHUB_TOKEN: 'other',
    COPILOT_HOME: '/dev-home/.copilot',
    OTHER: 'x',
  }
  for (const arm of ['copilot-plain', 'copilot-guard']) {
    const env = sessionEnv(armArgs(arm, {}), { env: runner, home: '/s', token: 'gho_t' })
    assert.equal(env.HOME, '/s', arm)
    assert.equal(env.USERPROFILE, '/s', arm)
    assert.equal(env.COPILOT_HOME, '/s/.copilot', arm)
    assert.equal(env.GH_TOKEN, 'gho_t', arm)
    assert.equal(env.COPILOT_GITHUB_TOKEN, undefined, arm)
    assert.equal(env.GITHUB_TOKEN, undefined, arm)
    assert.equal(env.VEILIO_PROJECT, '', arm)
    assert.equal(env.PATH, '/usr/bin', arm)
    assert.equal(env.OTHER, 'x', arm)
    assert.equal(runner.HOME, '/dev-home', 'the runner env is not changed')
  }
  assert.throws(() => sessionEnv(armArgs('copilot-plain', {}), { env: runner, home: '/s' }))
  assert.throws(() => sessionEnv(armArgs('copilot-plain', {}), { env: runner, token: 'gho_T' }))
})

const FOOTER = [
  'I fixed the off-by-one in src/x.ts; the test passes.',
  '',
  'AI Credits 0.35 (27s)',
  'Tokens     ↑ 106.2k (90.4k cached, 15.8k written) • ↓ 1.3k (676 reasoning)',
  '',
].join('\n')

test("Copilot's footer gives credits, its time and tokens, in the keys the score sums", () => {
  const f = parseCopilotFooter(FOOTER)
  assert.deepEqual(f, {
    credits: 0.35,
    copilotMs: 27_000,
    inputTokens: 0,
    cacheReadTokens: 90_400,
    cacheWriteTokens: 15_800,
    outputTokens: 1_300,
    reasoningTokens: 676,
    final: 'I fixed the off-by-one in src/x.ts; the test passes.',
  })
})

test('the footer is read through colour codes, minutes, millions and an uncached remainder', () => {
  const f = parseCopilotFooter(
    'done\n\x1b[2mAI Credits\x1b[0m 1.2 (1m 5s)\n\x1b[2mTokens\x1b[0m ↑ 1.5M (1.2M cached, 100k written) • ↓ 900\n'
  )
  assert.equal(f.credits, 1.2)
  assert.equal(f.copilotMs, 65_000)
  assert.equal(f.inputTokens, 200_000)
  assert.equal(f.cacheReadTokens, 1_200_000)
  assert.equal(f.cacheWriteTokens, 100_000)
  assert.equal(f.outputTokens, 900)
  assert.equal(f.reasoningTokens, 0)
  assert.equal(f.final, 'done')
})

// T022 release bench, 2026-12-20: Copilot 1.0.117 sometimes names the session's
// flags after the resume id; the run stopped on a session that had fixed the bug.
test('a Resume line that names flags after the id is still the footer', () => {
  const f = parseCopilotFooter(
    'fixed\n\nChanges    +1 -1\nAI Credits 0.33 (13s)\nTokens     ↑ 87.0k (68.7k cached, 18.3k written) • ↓ 649 (132 reasoning)\nResume     copilot --resume=b820ae63 "--deny-url=*"\n'
  )
  assert.equal(f.credits, 0.33)
  assert.equal(f.outputTokens, 649)
  assert.equal(f.final, 'fixed')
})

test('no footer: no figures, so the session is not taken as run', () => {
  const f = parseCopilotFooter('Error: not signed in\n')
  assert.equal(f.credits, null)
  assert.equal(f.outputTokens, null)
  assert.equal(f.final, 'Error: not signed in')
})

// The shape of `--log-level debug`: a log line, then the request pretty-printed.
const wire = (body) =>
  `2026-11-05T10:00:00.000Z [DEBUG] [rust:model_wire] Wire request: ${JSON.stringify(body, null, 2)}\n`
const REQ1 = {
  model: 'claude-sonnet-4.5',
  input: [
    { role: 'system', content: [{ type: 'input_text', text: 'You are Copilot.' }] },
    { role: 'user', content: [{ type: 'input_text', text: 'Fix the bug {"}" brace' }] },
  ],
  tools: [{ name: 'view', description: 'reads armArgs' }],
}
const REQ2 = {
  model: 'claude-sonnet-4.5',
  input: [
    ...REQ1.input,
    { role: 'assistant', content: [{ type: 'output_text', text: 'I will read it: sessionEnv' }] },
    { type: 'function_call', call_id: 'c1', name: 'view', arguments: '{"path":"src/a.ts"}' },
    // A name right after a newline: in the raw log it reads `\nveilioFingerprint`.
    { type: 'function_call_output', call_id: 'c1', output: 'line one\nveilioFingerprint(dir)' },
    { type: 'function_call', call_id: 'c2', name: 'bash', arguments: '{"command":"cat a.ts"}' },
    { type: 'function_call_output', call_id: 'c2', output: [{ type: 'input_text', text: 'x' }] },
  ],
}
const LOG = [
  '2026-11-05T10:00:00.000Z [INFO] starting\n',
  wire(REQ1),
  '2026-11-05T10:00:01.000Z [DEBUG] [rust:model_wire] Wire response: {"id": 1}\n',
  wire(REQ2),
  '2026-11-05T10:00:02.000Z [DEBUG] [rust:model_wire] Wire request: {"model": "gpt-5-mini", "input": [{"role": "user", "content": "Title this: armArgs"}]}\n',
].join('')

test('every wire request in the log is read whole, braces inside strings included', () => {
  const reqs = wireRequests(LOG)
  assert.equal(reqs.length, 3)
  assert.deepEqual(reqs[0], REQ1)
  assert.deepEqual(reqs[1], REQ2)
  assert.equal(reqs[2].model, 'gpt-5-mini')
  assert.deepEqual(wireRequests('2026 [INFO] nothing sent\n'), [])
})

test('a wire request that cannot be read stops the session, never passes as nothing sent', () => {
  assert.throws(() => wireRequests('x [rust:model_wire] Wire request: {\n  "model": "m",\n'))
  assert.throws(() => wireRequests('x [rust:model_wire] Wire request: {"a": tru}\n'))
})

test("what Copilot sent: prompts and tool results, decoded; not the model's own words or tool list", () => {
  const s = copilotSent(wireRequests(LOG))
  const tokens = new Set(s.sent.match(/[A-Za-z_$][\w$]*/g))
  // Decoded, so the name after the newline is a whole word (raw JSON has `nveilioFingerprint`).
  assert.ok(tokens.has('veilioFingerprint'))
  assert.ok(s.sent.includes('Fix the bug {"}" brace'))
  assert.ok(s.agentPrompt.includes('You are Copilot.'), "the agent's own prompt, kept apart")
  // A side request (a title, another model) was sent to a model too.
  assert.ok(tokens.has('armArgs'))
  assert.ok(!tokens.has('sessionEnv'), "the model's own reply is not what it was sent")
  assert.ok(!s.sent.includes('reads armArgs'), 'the tool list is not counted')
  // The history repeats in every request: each text and each call is counted once.
  assert.equal(s.agentPrompt.split('You are Copilot.').length - 1, 1)
  assert.deepEqual(s.toolCalls, { view: 1, bash: 1 })
  assert.deepEqual(s.shellCommands, ['cat a.ts'])
  assert.equal(s.turns, 3)
  assert.deepEqual(s.models, ['claude-sonnet-4.5', 'gpt-5-mini'])
  assert.deepEqual(s.toolResults, ['line one\nveilioFingerprint(dir)', 'x'])
})

test('a request in a shape the bench does not know counts whole: a leak is over-, never under-, reported', () => {
  const s = copilotSent([{ model: 'm', messages: [{ role: 'user', content: 'see armArgs' }] }])
  assert.ok(s.sent.includes('armArgs'))
})

test('the GitHub token is taken out of anything written', () => {
  assert.equal(redact('a gho_SECRET b gho_SECRET', 'gho_SECRET'), 'a <GH_TOKEN> b <GH_TOKEN>')
  assert.equal(redact('nothing', 'gho_SECRET'), 'nothing')
  assert.throws(() => redact('x', ''))
})

// Code review of 1ac2cf8 (spec 069 T022).

const words = (s) => new Set(s.match(/[A-Za-z_$][\w$]*/g) ?? [])

test('textOf: every string inside, decoded, so a name after a newline is a whole word', () => {
  assert.equal(textOf('a\nb'), 'a\nb')
  const t = textOf({ x: ['one\nSecretService', { y: 'two' }], n: 3 })
  assert.ok(words(t).has('SecretService'))
  assert.ok(!words(t).has('nSecretService'))
  assert.ok(words(t).has('two'))
  // A picture or a file as a data URL is not text sent as words.
  assert.ok(
    !textOf([{ type: 'input_image', image_url: 'data:image/png;base64,QUJD' }]).includes('base64')
  )
})

test("the Claude stream's tool result blocks are read with the same helper, newlines decoded", () => {
  const content = [
    { type: 'text', text: 'line\nveilioFingerprint(dir)' },
    { type: 'text', text: 'more' },
  ]
  const t = textOf(content)
  assert.ok(words(t).has('veilioFingerprint'))
  assert.ok(words(t).has('more'))
})

test('a request of unknown shape counts every string in it, decoded', () => {
  const asString = copilotSent([{ model: 'm', input: 'x\nSecretService' }])
  assert.ok(words(asString.sent).has('SecretService'))
  const chat = copilotSent([
    {
      model: 'm',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: [{ type: 'text', text: 'x\nChatName' }] },
        { role: 'tool', tool_call_id: 't', content: 'y\nToolName' },
      ],
    },
  ])
  assert.ok(words(chat.sent).has('ChatName'))
  assert.ok(words(chat.sent).has('ToolName'))
  assert.ok(!words(chat.sent).has('nChatName'))
  const odd = copilotSent([{ model: 'm', input: [{ type: 'something_new', body: 'a\nOddName' }] }])
  assert.ok(words(odd.sent).has('OddName'))
})

test('instructions in any shape are counted', () => {
  const s = copilotSent([
    { model: 'm', instructions: [{ type: 'input_text', text: 'i\nInstrName' }], input: [] },
    { model: 'm', instructions: { text: 'ObjName' }, input: [] },
  ])
  // Counted as the agent's own prompt, kept apart from the project's text.
  assert.ok(words(s.agentPrompt).has('InstrName'))
  assert.ok(words(s.agentPrompt).has('ObjName'))
})

test('text parts beside an image or a file are counted; the data is not', () => {
  const s = copilotSent([
    {
      model: 'm',
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_image', image_url: 'data:image/png;base64,QUJD' },
            { type: 'input_text', text: 'see\nPartName' },
            { type: 'input_file', filename: 'notes.txt', file_data: 'data:text/plain;base64,QUJD' },
          ],
        },
      ],
    },
  ])
  assert.ok(words(s.sent).has('PartName'))
  assert.ok(!s.sent.includes('QUJD'))
})

test('every kind of tool call and result counts, not only function_call', () => {
  const s = copilotSent([
    {
      model: 'm',
      input: [
        { type: 'custom_tool_call', call_id: 'a', name: 'apply_patch', input: '*** Begin Patch' },
        {
          type: 'custom_tool_call_output',
          call_id: 'a',
          output: 'Veilio refused this call\nCustName',
        },
        {
          type: 'local_shell_call',
          call_id: 'b',
          action: { command: ['bash', '-lc', 'head -5 a.ts'] },
        },
        { type: 'local_shell_call_output', call_id: 'b', output: 'Veilio withheld this result' },
        { type: 'mcp_call', id: 'c', name: 'read', arguments: '{}', output: 'mcp\nMcpName' },
        { type: 'future_call', call_id: 'd', name: 'future' },
        { type: 'future_call_output', call_id: 'd', output: 'could not request permission' },
      ],
    },
  ])
  assert.deepEqual(s.toolCalls, { apply_patch: 1, local_shell_call: 1, read: 1, future: 1 })
  assert.equal(s.toolResults.length, 4)
  for (const n of ['CustName', 'McpName']) assert.ok(words(s.sent).has(n), n)
  assert.deepEqual(s.shellCommands, ['bash -lc head -5 a.ts'])
})

test("a Copilot session takes none of the developer's Copilot, GitHub or XDG settings", () => {
  const runner = {
    HOME: '/dev-home',
    PATH: '/usr/bin',
    COPILOT_HOME: '/dev-home/.copilot',
    COPILOT_MODEL: 'x',
    COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/dev',
    COPILOT_GITHUB_TOKEN: 't',
    XDG_CONFIG_HOME: '/c',
    XDG_STATE_HOME: '/s',
    XDG_CACHE_HOME: '/k',
    XDG_DATA_HOME: '/d',
    GH_HOST: 'ghe.example',
    GH_ENTERPRISE_TOKEN: 't',
    GITHUB_ENTERPRISE_TOKEN: 't',
    GITHUB_TOKEN: 't',
    OTHER: 'x',
  }
  const env = sessionEnv(armArgs('copilot-guard', {}), { env: runner, home: '/s', token: 'gho_t' })
  const left = Object.keys(env).filter((k) => /^(COPILOT_|XDG_|GH_|GITHUB_)/.test(k))
  assert.deepEqual(left.sort(), ['COPILOT_HOME', 'GH_TOKEN'])
  assert.equal(env.COPILOT_HOME, '/s/.copilot')
  assert.equal(env.GH_TOKEN, 'gho_t')
  assert.equal(env.OTHER, 'x')
})

test('the guard counts as installed only when copilot plugin list shows it, not disabled', () => {
  assert.equal(pluginListed('Installed plugins:\n  veilio-guard (enabled)\n'), true)
  assert.equal(pluginListed('veilio-guard 1.0.0\n'), true)
  assert.equal(pluginListed('No plugins installed.\n'), false)
  assert.equal(pluginListed('  veilio-guard (disabled)\n'), false)
  assert.equal(pluginListed('  veilio-guard-old (enabled)\n'), false)
})

test("the guard ran only if it left a Copilot session file in the project's .veilio", () => {
  const d = mkdtempSync(join(tmpdir(), 'gr-'))
  try {
    assert.equal(guardRan(d), false)
    mkdirSync(join(d, '.veilio', 'sessions'), { recursive: true })
    writeFileSync(join(d, '.veilio', 'sessions', 'codex-1.json'), '{}')
    assert.equal(guardRan(d), false)
    writeFileSync(join(d, '.veilio', 'sessions', 'copilot-abc.json'), '{}')
    assert.equal(guardRan(d), true)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('a wire request that cannot be read is named by number and offset, never quoted', () => {
  const log = `a [rust:model_wire] Wire request: {"a": 1}\nb [rust:model_wire] Wire request: {"t": "gho_SECRET", "x": tru}\n`
  assert.throws(
    () => wireRequests(log),
    (e) =>
      !e.message.includes('gho_SECRET') &&
      !e.message.includes('tru') &&
      /request 2\b/.test(e.message)
  )
  const cut = `a [rust:model_wire] Wire request: {"t": "gho_SECRET",\n`
  assert.throws(
    () => wireRequests(cut),
    (e) => !e.message.includes('gho_SECRET')
  )
})

test('the token is taken out of every field of a record, keys included', () => {
  const r = redactDeep(
    {
      final: 'x gho_S',
      models: ['gho_S'],
      rawReadCalls: ['cat gho_S'],
      toolCalls: { gho_S: 1 },
      n: 3,
      nil: null,
    },
    'gho_S'
  )
  assert.ok(!JSON.stringify(r).includes('gho_S'))
  assert.equal(r.n, 3)
  assert.equal(r.nil, null)
  assert.deepEqual(r.toolCalls, { '<GH_TOKEN>': 1 })
})

// Pilot, 2026-11-05: copilot -p prints the reply on stdout and its footer
// (Changes, AI Credits, Tokens, Resume) on stderr.
test('the footer is read from stderr, where copilot -p prints it; the reply from stdout', () => {
  const log = wire({ model: 'gpt-6-luna', input: [{ role: 'user', content: 'fix' }] })
  const s = copilotSession({
    run: { status: 0 },
    stdout: '● Read a.ts\n  └ 3 lines read\n\nI fixed it.\n',
    stderr:
      '\n\nChanges    +0 -0\nAI Credits 0.39 (33s)\nTokens     ↑ 80.7k (62.3k cached, 18.5k written) • ↓ 1.9k (1.5k reasoning)\nResume     copilot --resume=cfaaf599\n',
    log,
    token: 'gho_X',
  })
  assert.equal(s.subtype, 'success')
  assert.equal(s.credits, 0.39)
  assert.equal(s.outputTokens, 1900)
  assert.match(s.final, /I fixed it\./)
})

test('a token in the log reaches no field of the session it makes', () => {
  const log = wire({
    model: 'gho_S',
    input: [
      { role: 'user', content: 'fix' },
      { type: 'function_call', call_id: 'c', name: 'bash', arguments: '{"command":"head gho_S"}' },
      { type: 'function_call_output', call_id: 'c', output: 'gho_S' },
    ],
  })
  const s = copilotSession({
    run: { status: 0 },
    stdout: `said gho_S\n\n${FOOTER.split('\n').slice(2).join('\n')}`,
    log,
    token: 'gho_S',
  })
  assert.ok(!JSON.stringify(s).includes('gho_S'))
})

test('a Copilot session past its time is ended and kept as a failure, not a stopped run', async () => {
  const d = mkdtempSync(join(tmpdir(), 'to-'))
  try {
    const { run } = await runAgent(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: d,
      env: process.env,
      out: join(d, 'o'),
      err: join(d, 'e'),
      timeoutMs: 300,
    })
    assert.equal(run.timedOut, true)
    const s = copilotSession({ run, stdout: '● Read a.ts\n', log: '', token: 'gho_T' })
    assert.equal(s.subtype, 'timeout')
    assert.equal(s.isError, true)
    assert.equal(sessionStops(run, s), false)
    // A timeout with half a request in the log: what was there still counts.
    const half = copilotSession({
      run,
      stdout: '',
      log: `${wire(REQ1)}x [rust:model_wire] Wire request: {\n  "input": [{"role": "user", "content": "a\\nHalfName"`,
      token: 'gho_T',
    })
    assert.ok(words(half.sent).has('HalfName'))
    const done = await runAgent(process.execPath, ['-e', ''], {
      cwd: d,
      env: process.env,
      out: join(d, 'o'),
      err: join(d, 'e'),
      timeoutMs: 5000,
    })
    assert.equal(done.run.timedOut, false)
    assert.equal(done.run.status, 0)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('a session with no footer, or no request, stops the run; one that ended in error too', () => {
  const ok = copilotSession({ run: { status: 0 }, stdout: FOOTER, log: wire(REQ1), token: 'gho_T' })
  assert.equal(ok.subtype, 'success')
  assert.equal(sessionStops({ status: 0 }, ok), false)
  const none = copilotSession({ run: { status: 0 }, stdout: 'x', log: wire(REQ1), token: 'gho_T' })
  assert.equal(none.subtype, 'no-result')
  assert.equal(sessionStops({ status: 0 }, none), true)
  const err = copilotSession({
    run: { status: 1 },
    stdout: FOOTER,
    log: wire(REQ1),
    token: 'gho_T',
  })
  assert.equal(sessionStops({ status: 1 }, err), true)
})

test('no Tokens line: the token figures are missing, not zero', () => {
  const f = parseCopilotFooter('done\n\nAI Credits 0.35 (27s)\n')
  assert.equal(f.credits, 0.35)
  for (const k of [
    'inputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'outputTokens',
    'reasoningTokens',
  ])
    assert.equal(f[k], null, k)
  assert.equal(
    contextTokens({ inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null }),
    null
  )
  assert.equal(contextTokens({ inputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 3 }), 6)
})

test('the score shows a session without token figures as missing', () => {
  const d = mkdtempSync(join(tmpdir(), 'sc-'))
  try {
    writeFileSync(
      join(d, 'meta.json'),
      JSON.stringify({
        date: '2026-11-05',
        model: 'm',
        plugin: {},
        repo: { name: 'r' },
        maxTurns: 1,
      })
    )
    const r = (rep, tok) => ({
      task: 't',
      arm: 'copilot-plain',
      rep,
      passed: true,
      testPassed: true,
      testsEdited: [],
      placeholdersWritten: [],
      plugins: [],
      mcpServers: [],
      credits: 0.3,
      costUsd: null,
      turns: 2,
      toolCallCount: 1,
      wallMs: 1000,
      inputTokens: tok,
      cacheReadTokens: tok,
      cacheWriteTokens: tok,
      outputTokens: tok,
    })
    writeFileSync(
      join(d, 'results.jsonl'),
      `${JSON.stringify(r(1, 100))}\n${JSON.stringify(r(2, null))}\n`
    )
    const out = spawnSync(process.execPath, [join(import.meta.dirname, 'score-bench.mjs'), d], {
      encoding: 'utf8',
    })
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /input tokens \(incl\. cache\), median \| 0k \[1 without\]/)
    assert.match(out.stdout, /output tokens, median \| 0\.1k \[1 without\]/)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

// The T022 pilot: created_at counted as a leak for copilot-guard came only
// from Copilot's own system prompt (its todos table), not the project's text.
test("the agent's own prompt is kept apart from the project's text", () => {
  const s = copilotSent([
    {
      model: 'm',
      instructions: [{ type: 'input_text', text: 'todos: id, created_at' }],
      input: [
        { role: 'system', content: 'tables: updated_at' },
        { role: 'developer', content: [{ type: 'input_text', text: 'mode: haulierId' }] },
        { role: 'user', content: 'fix it' },
        { type: 'function_call_output', call_id: 'c', output: 'class GatewayFault {}' },
      ],
    },
  ])
  assert.match(s.sent, /GatewayFault/)
  assert.match(s.sent, /fix it/)
  for (const own of ['created_at', 'updated_at', 'haulierId']) {
    assert.doesNotMatch(s.sent, new RegExp(own))
    assert.match(s.agentPrompt, new RegExp(own))
  }
})

test("score-bench counts names in the agent's own prompt on a row of their own", () => {
  const d = mkdtempSync(join(tmpdir(), 'sb-'))
  try {
    writeFileSync(
      join(d, 'meta.json'),
      JSON.stringify({
        date: '2026-11-05',
        model: 'm',
        arms: ['copilot-plain', 'copilot-guard'],
        reps: 1,
        tasks: ['t'],
        plugin: {},
        repo: { name: 'r' },
        maxTurns: 1,
      })
    )
    const r = (arm, leakedNames, leakedOnlyInAgentPrompt) => ({
      task: 't',
      arm,
      rep: 1,
      passed: true,
      testPassed: true,
      testsEdited: [],
      placeholdersWritten: [],
      plugins: [],
      mcpServers: [],
      credits: 0.3,
      costUsd: null,
      turns: 2,
      toolCallCount: 1,
      wallMs: 1000,
      inputTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      outputTokens: 1,
      leakedNames,
      leakedOnlyInAgentPrompt,
    })
    writeFileSync(
      join(d, 'results.jsonl'),
      `${JSON.stringify(r('copilot-plain', ['GatewayFault'], []))}\n${JSON.stringify(r('copilot-guard', ['created_at'], ['created_at']))}\n`
    )
    const out = spawnSync(process.execPath, [join(import.meta.dirname, 'score-bench.mjs'), d], {
      encoding: 'utf8',
    })
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /\| a project name reached the model \| 1 \| 1 \|/)
    assert.match(out.stdout, /\| …of which only in the agent's own prompt \| 0 \| 1 \|/)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

// Code review: a name in the agent's own prompt (AGENTS.md, Copilot's
// instructions) did reach the model; it is counted, and marked as such.
test("every source counts as a leak; names only in the agent's own prompt are marked", () => {
  const ref = new Set(['GatewayFault', 'created_at', 'haulierId'])
  const r = leaksOf('class GatewayFault; haulierId', 'todos: created_at; haulierId', ref)
  assert.deepEqual(r.leakedNames.sort(), ['GatewayFault', 'created_at', 'haulierId'])
  assert.deepEqual(r.leakedOnlyInAgentPrompt, ['created_at'])
})

test('the reply is what follows the tool activity; only the closing footer is cut', () => {
  const out = [
    '● Read src/a.ts',
    '  └ 20 lines read',
    '',
    '✗ Run npm test',
    '  │ failed',
    '',
    'The bug was an off-by-one.',
    '',
    'Tokens are counted per call, so I left them alone.',
    '',
    'AI Credits 0.35 (27s)',
    'Tokens     ↑ 106.2k (90.4k cached, 15.8k written) • ↓ 1.3k (676 reasoning)',
    '',
  ].join('\n')
  const f = parseCopilotFooter(out)
  assert.equal(
    f.final,
    'The bug was an off-by-one.\n\nTokens are counted per call, so I left them alone.'
  )
  assert.equal(f.credits, 0.35)
  // A reply line that starts with "Tokens" is not the footer when one follows it.
  assert.equal(parseCopilotFooter('Tokens are fine.\n').final, 'Tokens are fine.')
  assert.equal(parseCopilotFooter('Tokens are fine.\n').outputTokens, null)
})

// Spec 078: refusals and withholds are explained per session, and the guard's
// time per tool result is measured.
test('guardStops pairs each refusal and withhold with the call that met it', () => {
  const lines = [
    {
      message: {
        content: [
          { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'echo __CLS__1 | base64' } },
        ],
      },
    },
    {
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: 'Veilio refused this call: no.' },
        ],
      },
    },
    { message: { content: [{ type: 'tool_use', id: 'b', name: 'Read', input: {} }] } },
    {
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'b',
            content: [{ type: 'text', text: 'Veilio withheld this result: x.' }],
          },
        ],
      },
    },
    {
      message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'ls' } }] },
    },
    { message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'a.ts' }] } },
  ]
  assert.deepEqual(
    guardStops(lines).map((s) => [s.kind, s.call]),
    [
      ['refused', 'echo __CLS__1 | base64'],
      ['withheld', 'Read'],
    ]
  )
})

test('hookTimes reads the timing lines: p50, p95, max and count', () => {
  const text = Array.from({ length: 20 }, (_, i) => `after\t${i + 1}`).join('\n') + '\nnoise\n'
  assert.deepEqual(hookTimes(text), { n: 20, p50: 10, p95: 19, max: 20 })
  assert.equal(hookTimes(''), null)
})

// Spec 069 T022o: the Copilot hook writes the same file, a line per event.
test('a guard session is told where to write its hook times; a plain one is not', () => {
  const runner = { HOME: '/dev-home', PATH: '/usr/bin' }
  const timing = '/r/t.copilot-guard.1.timing'
  const co = (arm) =>
    sessionEnv(armArgs(arm, {}), { env: runner, home: '/s', token: 'gho_t', timing })
  assert.equal(co('copilot-guard').VEILIO_GUARD_TIMING, timing)
  assert.equal('VEILIO_GUARD_TIMING' in co('copilot-plain'), false)
  assert.equal(
    sessionEnv(armArgs('guard-warm', {}), { env: runner, bin: '', timing }).VEILIO_GUARD_TIMING,
    timing
  )
  assert.equal(sessionEnv(armArgs('plain', {}), { env: runner, bin: '', timing }), runner)
  // The install and `copilot plugin list` calls name no file: nothing is written for them.
  const setup = sessionEnv(armArgs('copilot-guard', {}), {
    env: runner,
    home: '/s',
    token: 'gho_t',
  })
  assert.equal('VEILIO_GUARD_TIMING' in setup, false)
})

test('a copilot-guard row carries guardHookMs, and the results withheld for time apart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-timing-'))
  try {
    const file = join(dir, 'x.timing')
    assert.deepEqual(hookRow(file), { guardHookMs: null, guardWithheldLate: null })
    // What `veilio-guard copilot` writes: every event, the bench reads the results.
    writeFileSync(
      file,
      [
        'start\t3',
        'prompt\t40',
        'before\t12',
        'after\t30',
        'before\t5001\tlate',
        'after\t5003\tlate',
        'after\t50',
        'end\t1',
        '',
      ].join('\n')
    )
    assert.deepEqual(hookRow(file), {
      guardHookMs: { n: 3, p50: 50, p95: 5003, max: 5003 },
      guardWithheldLate: 1,
    })
    // The Claude Code plugin's file: the same lines, none late.
    writeFileSync(file, 'after\t7\nafter\t9\n')
    assert.deepEqual(hookRow(file), {
      guardHookMs: { n: 2, p50: 7, p95: 9, max: 9 },
      guardWithheldLate: 0,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Release bench of 2026-12-20: guard-warm's sessions went from 31 s to 75 s
// and no check said so. The gate reads a run against an earlier one.
const timedRun = (rows) =>
  rows.map(([arm, task, wallMs, max]) => ({
    arm,
    task,
    wallMs,
    guardHookMs: max == null ? null : { n: 1, p50: max, p95: max, max },
  }))
const BEFORE = timedRun([
  ['plain', 'a', 10_000],
  ['plain', 'b', 12_000],
  ['guard-warm', 'a', 30_000, 100],
  ['guard-warm', 'b', 32_000, 120],
])

test('timing that grew past the limit against its own plain arm is flagged', () => {
  const now = timedRun([
    ['plain', 'a', 10_000],
    ['plain', 'b', 12_000],
    ['guard-warm', 'a', 75_000, 11_000],
    ['guard-warm', 'b', 77_000, 21_000],
  ])
  const [row] = timingDrift(now, BEFORE)
  assert.equal(row.arm, 'guard-warm')
  assert.equal(row.grew, true)
  assert.ok(row.overheadNow > row.overheadBefore * 1.25)
  assert.equal(row.slowestNow, 16_000)
  assert.equal(row.slowestBefore, 110)
})

test('a slower machine slows plain too: the overhead holds, nothing is flagged', () => {
  const now = timedRun([
    ['plain', 'a', 20_000],
    ['plain', 'b', 24_000],
    ['guard-warm', 'a', 60_000, 110],
    ['guard-warm', 'b', 64_000, 125],
  ])
  assert.equal(timingDrift(now, BEFORE)[0].grew, false)
})

test('a slowest guard step within 50 ms of before is noise, not growth', () => {
  const now = timedRun([
    ['plain', 'a', 10_000],
    ['plain', 'b', 12_000],
    ['guard-warm', 'a', 30_000, 140],
    ['guard-warm', 'b', 32_000, 160],
  ])
  assert.equal(timingDrift(now, BEFORE)[0].grew, false)
})

test('an arm only one run has is not compared', () => {
  const now = timedRun([
    ['copilot-plain', 'a', 20_000],
    ['copilot-guard', 'a', 30_000, 400],
  ])
  assert.deepEqual(timingDrift(now, BEFORE), [])
})

// Spec 069 T028: the Codex arms.
test('codex-guard is the guarded Codex arm, read against codex-plain', () => {
  assert.equal(baselineOf('codex-guard'), 'codex-plain')
  assert.equal(baselineOf('codex-plain'), 'codex-plain')
  assert.equal(armArgs('codex-guard').guard, true)
  assert.equal(armArgs('codex-plain').guard, false)
  assert.equal(armArgs('codex-plain').agent, 'codex')
})

test('a Codex session keeps the sign-in, and has its own home the sandbox cannot write', () => {
  const env = { HOME: '/dev-home', ORCA_PANE_KEY: 'x', PATH: '/bin' }
  const e = sessionEnv(armArgs('codex-guard'), { env, home: '/s/home', timing: '/r/t' })
  assert.equal(e.CODEX_HOME, '/dev-home/.codex')
  assert.equal(e.HOME, '/s/home')
  assert.equal(e.TMPDIR, '/s/tmp')
  assert.equal(e.VEILIO_GUARD_TIMING, '/r/t')
  assert.equal('ORCA_PANE_KEY' in e, false)
  assert.throws(() => sessionEnv(armArgs('codex-plain'), { env }), /own home/)
})

test('only a guarded Codex session is given hooks and the trust bypass', () => {
  const plain = codexArgs('fix it', 'm', '/repo', null)
  assert.equal(plain.includes('--dangerously-bypass-hook-trust'), false)
  assert.equal(plain.includes('-c'), false)
  const hooks = { PreToolUse: [{ hooks: [{ type: 'command', command: `'a' "b"`, timeout: 125 }] }] }
  const guard = codexArgs('fix it', 'm', '/repo', hooks)
  assert.equal(guard.includes('--dangerously-bypass-hook-trust'), true)
  assert.equal(
    guard[guard.indexOf('-c') + 1],
    `hooks.PreToolUse=[{hooks=[{type="command",command="'a' \\"b\\"",timeout=125}]}]`
  )
  assert.equal(guard.at(-1), 'fix it')
})

test('a Codex session is read from its events and its logs', () => {
  const line = (type, payload) => JSON.stringify({ type, payload })
  const stdout = [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Fixed __FN__1.' } },
    {
      type: 'turn.completed',
      usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 9 },
    },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n')
  const log = [
    line('session_meta', { session_id: 't1', base_instructions: { text: 'You are OwnPrompt' } }),
    line('response_item', { type: 'message', role: 'user', content: [{ text: 'fix it' }] }),
    line('response_item', {
      type: 'custom_tool_call',
      name: 'exec',
      call_id: 'c',
      input: 'myCall',
    }),
    line('response_item', {
      type: 'custom_tool_call_output',
      call_id: 'c',
      output: [{ type: 'input_text', text: 'class SecretService' }],
    }),
    line('event_msg', {
      type: 'token_count',
      info: {},
      rate_limits: { primary: { used_percent: 3 } },
    }),
  ].join('\n')
  assert.equal(codexThread(stdout), 't1')
  const s = codexSession({ run: { status: 0 }, stdout, logs: [log] })
  assert.equal(s.subtype, 'success')
  assert.equal(s.turns, 1)
  assert.equal(s.planUsed, 3)
  assert.equal(s.inputTokens, 20)
  assert.equal(s.cacheReadTokens, 80)
  assert.deepEqual(s.toolCalls, { exec: 1 })
  assert.match(s.sent, /SecretService/)
  assert.doesNotMatch(s.sent, /myCall|OwnPrompt/)
  assert.match(s.agentPrompt, /OwnPrompt/)
  assert.equal(s.finalHasPlaceholders, true)
  assert.equal(codexSession({ run: { status: 1 }, stdout: '', logs: [] }).subtype, 'no-result')
})
