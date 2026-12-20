import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Guard, type ToolEvent } from '../src/guard.ts'
import type { Adapter } from '../src/hook/adapter.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { STAMP, hash } from '../src/hook/stamp.ts'
import { useHome } from './fixtures/temp-home.ts'

// Spec 069 T022j (the start of T036): one guard, whatever the agent. The same
// tool result, given to the core as Claude Code gives it and to the Copilot
// adapter as Copilot gives it, comes back as the same masked text and leaves
// the same map. The Claude side is written by hand here, not through the
// adapter's own mapping, or the two could only agree.

const FIXTURES = join(import.meta.dirname, 'fixtures', 'copilot', '1.0.105')
const CANARY = 'ZorblaxQuintLedger'
const SOURCE = `export class ${CANARY} {\n  settle() { return "ok" }\n}\n`

let root: string
let home: string
let restoreHome: () => void
let copilot: Adapter

function freshHome() {
  if (home) rmSync(home, { recursive: true, force: true })
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-parity-home-')))
  process.env.HOME = process.env.USERPROFILE = home
  rmSync(join(root, '.veilio'), { recursive: true, force: true })
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-parity-project-')))
  // freshHome points both at each test's own folder.
  restoreHome = useHome(process.env.HOME ?? tmpdir())
  execFileSync('git', ['init', '-q'], { cwd: root })
  for (const dir of ['src', 'deploy', 'secrets']) mkdirSync(join(root, dir))
  writeFileSync(join(root, 'src', 'ledger.ts'), SOURCE)
  writeFileSync(join(root, 'deploy', 'k8s.yaml'), 'x\n')
  writeFileSync(join(root, 'secrets', 'db_password'), 'xq9mk2plzrvnw7\n')
  execFileSync('git', ['add', '-A'], { cwd: root })
  copilot = (await import('../src/adapters/copilot.ts')) as Adapter
})
afterEach(() => {
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

/** The map on disk; null when nothing was minted (a result with only a credential). */
const map = () => {
  const path = join(root, '.veilio', 'map.json')
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as unknown) : null
}

/** The result as Claude Code's tool gives it to the core, in a fresh session. */
async function throughClaude(tool: string, args: ToolEvent, result: unknown) {
  freshHome()
  const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
  await g.load(root, home)
  // The plugin's session start indexes the project, as Copilot's does (T022t).
  await g.indexProject(Date.now() + 60_000)
  const out = await g.afterTool(tool, args, { result })
  if ('deny' in out) throw new Error(`withheld: ${out.deny}`)
  return { result: out.result, map: map() }
}

/** The same result as Copilot's hook event, in a fresh session. */
async function throughCopilot(name: string, toolArgs: unknown, text: string, toolName?: string) {
  freshHome()
  const recorded = (file: string) => ({
    ...(JSON.parse(
      readFileSync(join(FIXTURES, `${file}.json`), 'utf8').replaceAll('<project>', root)
    ) as Record<string, unknown>),
    sessionId: 's1',
  })
  await copilot.run(recorded('sessionStart'))
  const a = await copilot.run({
    ...recorded(name),
    ...(toolName ? { toolName } : {}),
    toolArgs,
    toolResult: { resultType: 'success', textResultForLlm: text },
  })
  if (a.kind !== 'replace-result') throw new Error(`not a result: ${JSON.stringify(a)}`)
  return { text: a.text, map: map() }
}

it('view: the same masked text and the same map', async () => {
  const path = join(root, 'src', 'ledger.ts')
  const claude = await throughClaude(
    'Read',
    { tool: 'Read', file_path: path },
    {
      type: 'text',
      file: { filePath: path, content: SOURCE, numLines: 4, startLine: 1, totalLines: 4 },
    }
  )
  const viaCopilot = await throughCopilot('postToolUse-view', { path }, SOURCE)
  const text = (claude.result as { file: { content: string } }).file.content
  expect(text).not.toContain(CANARY)
  expect(viaCopilot.text).toBe(text)
  expect(viaCopilot.map).toEqual(claude.map)
})

// Each row leans on the search pass (spec 074): a value under its key on the
// line before, a secret file named for its key, a search of one file (no path
// on its lines), a search without line numbers.
const SEARCHES: [string, string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    'a key on one line, its value on the next',
    `deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb\nsrc/ledger.ts:1:export class ${CANARY} {`,
    { '-n': true, '-A': 1 },
    {},
  ],
  [
    'a secret file named for its key',
    `secrets/db_password:1:xq9mk2plzrvnw7\nsrc/ledger.ts:1:export class ${CANARY} {`,
    { '-n': true },
    {},
  ],
  ['one file searched', '1:xq9mk2plzrvnw7', { '-n': true }, { path: 'secrets/db_password' }],
  [
    'without line numbers',
    `deploy/k8s.yaml:  - name: DB_PASSWORD\ndeploy/k8s.yaml-    value: qx7mkplzrvnwtyb`,
    { '-n': false, '-B': 0, '-C': 1 },
    {},
  ],
]
// `grep` is what Copilot gives a Claude model in place of `rg` (live run of
// 2026-11-25). Its payload is built, not recorded: the arguments are taken to
// be rg's, with the searched path under `path` or `paths`.
const search =
  (toolName: string, key: 'path' | 'paths') =>
  async (...[, content, format, where]: (typeof SEARCHES)[number]) => {
    const args = { pattern: 'x', output_mode: 'content', ...format }
    const one = typeof where.path === 'string' ? join(root, where.path) : root
    const claude = await throughClaude(
      'Grep',
      { tool: 'Grep', ...args, path: one },
      { mode: 'content', numFiles: 1, filenames: [], content, numLines: content.split('\n').length }
    )
    const viaCopilot = await throughCopilot(
      'postToolUse-rg',
      { ...args, [key]: key === 'paths' ? [one] : one },
      content,
      toolName
    )
    const text = (claude.result as { content: string }).content
    expect(text).not.toMatch(/qx7mkplzrvnwtyb|xq9mk2plzrvnw7/)
    expect(text).not.toContain(CANARY)
    expect(viaCopilot.text).toBe(text)
    expect(viaCopilot.map).toEqual(claude.map)
  }
it.each(SEARCHES)('rg, %s: the same masked text and the same map', search('rg', 'paths'))

// Audit of 2026-11-25, I2 (T022y5): Copilot's rg numbers its lines only when
// asked to, Claude Code's Grep unless told not to. The same unnumbered text,
// each call in its own agent's words.
it.each(['rg', 'grep'])('%s without -n is read as Grep with -n false', async (toolName) => {
  const content = `deploy/k8s.yaml:  - name: DB_PASSWORD\ndeploy/k8s.yaml-    value: qx7mkplzrvnwtyb`
  const args = { pattern: 'x', output_mode: 'content', '-A': 1 }
  const claude = await throughClaude(
    'Grep',
    { tool: 'Grep', ...args, '-n': false, path: root },
    { mode: 'content', numFiles: 1, filenames: [], content, numLines: 2 }
  )
  const viaCopilot = await throughCopilot(
    'postToolUse-rg',
    { ...args, paths: [root] },
    content,
    toolName
  )
  const text = (claude.result as { content: string }).content
  expect(text).not.toContain('qx7mkplzrvnwtyb')
  expect(viaCopilot.text).toBe(text)
})
it.each(SEARCHES)('grep, %s: the same masked text and the same map', search('grep', 'path'))

// The shell's output: one plain `grep` or `rg` is read as its files' text
// too (research R5); any other command's lines are masked one by one. Each
// result ends with the line Copilot's shell adds.
const DONE = '<shellId: 0 completed with exit code 0>'
it.each<[string, string, string]>([
  [
    'a key on one line, its value on the next',
    'grep -rn -A1 DB_PASSWORD deploy',
    `deploy/k8s.yaml:2:  - name: DB_PASSWORD\ndeploy/k8s.yaml-3-    value: qx7mkplzrvnwtyb\n${DONE}`,
  ],
  ['one secret file searched', 'grep -n x secrets/db_password', `1:xq9mk2plzrvnw7\n${DONE}`],
  [
    'rg over the project',
    'rg -n x',
    `secrets/db_password:1:xq9mk2plzrvnw7\nsrc/ledger.ts:1:export class ${CANARY} {\n${DONE}`,
  ],
  ['not a search', 'cat src/ledger.ts', `${SOURCE}${DONE}`],
])('bash, %s: the same masked text and the same map', async (_, command, stdout) => {
  const claude = await throughClaude(
    'Bash',
    { tool: 'Bash', command },
    { stdout, stderr: '', interrupted: false }
  )
  const viaCopilot = await throughCopilot('postToolUse-bash', { command, description: 'x' }, stdout)
  const text = (claude.result as { stdout: string }).stdout
  expect(text).not.toMatch(/qx7mkplzrvnwtyb|xq9mk2plzrvnw7/)
  expect(text).not.toContain(CANARY)
  expect(text).toContain('completed with exit code 0>')
  expect(viaCopilot.text).toBe(text)
  expect(viaCopilot.map).toEqual(claude.map)
})

// Audit of 2026-11-25, security finding 3 (T022y7): a credential the session
// removed is caught again in another form. Claude Code holds one guard for
// the session; Copilot starts a process per event, so what was removed has to
// be there for the next one. Each row: the form, and what both agents do.
const REMOVED = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
const rot13 = (s: string) =>
  s.replace(/[A-Z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 65 + 13) % 26) + 65))
const FORMS: [string, string, 'withheld' | 'passed on'][] = [
  ['reversed', [...REMOVED].reverse().join(''), 'withheld'],
  ['base64', Buffer.from(REMOVED).toString('base64'), 'withheld'],
  ['hex', Buffer.from(REMOVED).toString('hex'), 'withheld'],
  ['spaced', [...REMOVED].join(' '), 'withheld'],
  ['punctuated', [...REMOVED].join('-'), 'withheld'],
  ['lower case', REMOVED.toLowerCase(), 'withheld'],
  ['a 16-character slice', REMOVED.slice(2, 18), 'withheld'],
  // What the core does not catch, on either agent (declared in Copilot's COVERAGE.md).
  ['a 12-character slice', REMOVED.slice(2, 14), 'passed on'],
  ['rot13', rot13(REMOVED), 'passed on'],
]
it.each(FORMS)(
  'a removed credential shown later %s: the same on both agents',
  async (_name, form, expected) => {
    const file = join(root, 'src', 'pay.ts')
    const notes = join(root, 'notes.txt')
    const source = `const k = "${REMOVED}"\n`
    writeFileSync(file, source)
    const read = (path: string, content: string) => ({
      type: 'text',
      file: { filePath: path, content, numLines: 1, startLine: 1, totalLines: 1 },
    })
    const verdict = (withheld: boolean, text: string) =>
      withheld ? 'withheld' : text.includes(form) ? 'passed on' : 'removed'

    // Claude Code: the read that removes it, then the form from the shell and from a file.
    freshHome()
    const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
    await g.load(root, home)
    const first = await g.afterTool(
      'Read',
      { tool: 'Read', file_path: file },
      { result: read(file, source) }
    )
    expect(JSON.stringify(first)).not.toContain(REMOVED)
    const viaClaude = []
    for (const [tool, args, result] of [
      ['Bash', { tool: 'Bash', command: 'cat notes.txt' }, { stdout: `${form}\n`, stderr: '' }],
      ['Read', { tool: 'Read', file_path: notes }, read(notes, `${form}\n`)],
    ] as const) {
      const out = await g.afterTool(tool, args, { result })
      viaClaude.push(verdict('deny' in out, JSON.stringify('deny' in out ? '' : out.result)))
    }

    // Copilot: each of the three is a new process.
    freshHome()
    const event = { sessionId: 's1', timestamp: 1, cwd: root }
    const after = (toolName: string, toolArgs: unknown, text: string) =>
      copilot.run({
        ...event,
        toolName,
        toolArgs,
        toolResult: { resultType: 'success', textResultForLlm: text },
      })
    await copilot.run({ ...event, source: 'new' })
    expect(JSON.stringify(await after('view', { path: file }, source))).not.toContain(REMOVED)
    const viaCopilot = []
    for (const [tool, args, text] of [
      ['bash', { command: 'cat notes.txt' }, `${form}\n${DONE}`],
      ['view', { path: notes }, `${form}\n`],
    ] as const) {
      const a = await after(tool, args, text)
      viaCopilot.push(verdict(a.kind === 'withhold', a.kind === 'replace-result' ? a.text : ''))
    }

    expect(viaClaude).toEqual([expected, expected])
    expect(viaCopilot).toEqual(viaClaude)
  }
)
