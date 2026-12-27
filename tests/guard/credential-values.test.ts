import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { Guard, type GuardIO } from '../../packages/guard/src/guard.ts'
import { applyMap, scrubSource, survivingSecrets } from '../../packages/guard/src/scrub.ts'
import type { FileKind } from '../../packages/guard/src/engine.ts'

// Security audit (spec 064 regression): a dictionary-word password is an
// ordinary word, which 064 shows as written - but as the value of a
// credential-named key it is a password, and it never reaches the model.
const FILES: [string, string, string, FileKind?][] = [
  ['auto', 'spring:\n  datasource:\n    password: sunshine\n', 'sunshine', 'yaml'],
  ['auto', 'password: sunshine\n', 'sunshine'],
  ['typescript', 'export const db = { user: "ledger", password: "dragon" }\n', 'dragon'],
  ['python', 'DATABASES = {"default": {"PASSWORD": "monkey"}}\n', 'monkey'],
  ['python', 'SECRET_KEY = "phoenix"\n', 'phoenix'],
  ['auto', 'DB_PASSWORD=sunshine\n', 'sunshine'],
  ['auto', 'DB_PASSWORD=sunshine\n', 'sunshine', 'dotenv'],
  ['auto', 'DB_PASSWORD: sunshine\n', 'sunshine', 'yaml'],
  ['auto', 'export DB_PASSWORD=sunshine\n', 'sunshine', 'shell'],
]

describe('scrubSource: a file Claude reads', () => {
  it.each(FILES)('%s %j does not show %s', (language, text, word, fileKind) => {
    const r = scrubSource(text, {}, language as 'auto', new Set(), fileKind)
    expect(r.text).not.toMatch(new RegExp(`\\b${word}\\b`))
    expect(survivingSecrets(r.text, r.additions)).toEqual([])
  })

  // Round 3: a string is a value - its ordinary words are masked; a name stays.
  it('the control: an ordinary word stays readable as a name, not in a string', () => {
    const r = scrubSource('const sunshine = "sunshine is a word"\n', {}, 'typescript')
    expect(r.text).toMatch(/^const sunshine = "__[A-Z]+__\d+ is a __[A-Z]+__\d+"\n$/)
    const hint = scrubSource('const password_hint = "sunshine is a word"\n', {}, 'typescript')
    expect(hint.text).toContain('"__REDACTED_CREDENTIAL_')
  })
})

describe('applyMap: command output, with the word in the map', () => {
  const MAP = { __VAR__1: 'sunshine', __VAR__2: 'monkey' }
  it.each([
    ['DB_PASSWORD=sunshine', 'sunshine'],
    ['password: sunshine', 'sunshine'],
    ['DATABASES = {"default": {"PASSWORD": "monkey"}}', 'monkey'],
  ])('%j does not show %s', (text, word) => {
    expect(applyMap(text, MAP)).not.toContain(word)
  })

  // Round 3: in prose it stays readable; in a quoted value it is written over.
  it('the control: the same word in prose stays readable, in a value it does not', () => {
    expect(applyMap('a sunshine day; mood = "sunshine is a word"', MAP)).toBe(
      'a sunshine day; mood = "__VAR__1 is a word"'
    )
    expect(applyMap('a sunshine day; MOOD=sunshine', MAP)).toBe('a sunshine day; MOOD=__VAR__1')
  })
})

// Security review of round 1: with an empty map, nothing could be written over
// a credential value in command output - the rule must not depend on the map.
const OUTPUT = [
  ['DB_PASSWORD=sunshine', 'sunshine'],
  ['{"password": "dragon"}', 'dragon'],
  ['SECRET_KEY = "phoenix"', 'phoenix'],
] as const

describe('applyMap: command output, with an empty map', () => {
  it.each(OUTPUT)('%j does not show %s', (text, word) => {
    const out = applyMap(text, {})
    expect(out).not.toMatch(new RegExp(`\\b${word}\\b`))
    expect(out).toContain('__REDACTED_CREDENTIAL_')
  })

  it('the controls: prose and a `$NAME` or `${NAME}` reference stay as written', () => {
    for (const text of [
      'a sunshine day',
      'export DB_PASSWORD=$DB_PASSWORD',
      'export DB_PASSWORD=${DB_PASSWORD}',
    ])
      expect(applyMap(text, {})).toBe(text)
  })

  // Round 3: the key CONTAINS a credential word, the value is whole up to its
  // delimiter, and only `$NAME`/`${NAME}` is a reference.
  it.each([
    ['password_hint = "sunshine is a word"', 'sunshine is a word'],
    ['DB_PASSWORD=ADMIN_PASSWORD', 'ADMIN_PASSWORD'],
    ['DB_PASSWORD_PROD="sunshine"', 'sunshine'],
    ['DB_PASSWORD=sunshine ./run', 'sunshine'],
    ['conn = "Server=x;Password=sunshine;"', 'sunshine'],
    ['const DB_PASS = "Summer2024!"', 'Summer2024'],
    ['<add key="DbPassword" value="sunshine"/>', 'sunshine'],
    ['<property name="password" value="sunshine"/>', 'sunshine'],
    ['password:\n  sunshine', 'sunshine'],
    ['dsn: password=sunshine dbname=y', 'sunshine'],
  ])('%j does not show %s', (text, value) => {
    const out = applyMap(text, {})
    expect(out).not.toContain(value)
    expect(out).toContain('__REDACTED_CREDENTIAL_')
  })
})

describe("the guard's command output, with no map", () => {
  let root: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-guard-cv-')))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const io: GuardIO = {
    read: async (p) => readFileSync(p, 'utf8'),
    write: async (p, t) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, t)
    },
    exists: async (p) => existsSync(p),
    realPath: async (p) => (existsSync(p) ? realpathSync(p) : undefined),
  }
  const stdout = OUTPUT.map(([t]) => t).join('\n')

  it('a command result shows none of the values', async () => {
    const guard = new Guard(io, { rawOnly: [], mcpRestore: [] })
    await guard.load(root)
    const out = JSON.stringify(
      await guard.afterTool(
        'Bash',
        { tool: 'Bash', command: 'cat config' },
        { result: { stdout, stderr: '', interrupted: false, isImage: false } }
      )
    )
    for (const [, word] of OUTPUT) expect(out).not.toMatch(new RegExp(`\\b${word}\\b`))
  })

  it('a failed command (masked as a message) shows none of them either', async () => {
    const guard = new Guard(io, { rawOnly: [], mcpRestore: [] })
    await guard.load(root)
    const out = JSON.stringify(
      await guard.afterTool(
        'Bash',
        { tool: 'Bash', command: 'cat config' },
        { result: `Error: Exit code 1\n${stdout}`, text: `Exit code 1\n${stdout}`, isError: true }
      )
    )
    for (const [, word] of OUTPUT) expect(out).not.toMatch(new RegExp(`\\b${word}\\b`))
  })
})

// Security review of round 1: syntaxes the first rule missed, in a file the
// guard reads and in command output with an empty map.
const MORE: [string, string, string, FileKind?][] = [
  ['python', 'app.config["SECRET_KEY"] = "phoenix"\n', 'phoenix'],
  ['python', 'os.environ["PGPASSWORD"] = "sunshine"\n', 'sunshine'],
  ['ruby', "config[:password] = 'sunshine'\n", 'sunshine'],
  ['php', "<?php\n$password = 'sunshine';\n", 'sunshine'],
  ['auto', 'PASSWORD=SUNSHINE\n', 'SUNSHINE'],
  ['auto', 'password: `sunshine`\n', 'sunshine'],
  ['typescript', 'const password = `sunshine`;\n', 'sunshine'],
  ['auto', '<password>sunshine</password>\n', 'sunshine'],
  ['java', '<entry key="password">sunshine</entry>\n', 'sunshine'],
  ['auto', 'env:\n  - name: DB_PASSWORD\n    value: sunshine\n', 'sunshine', 'yaml'],
  ['auto', 'ENV PASSWORD sunshine\n', 'sunshine', 'shell'],
  ['php', "<?php\ndefine('DB_PASSWORD','sunshine');\n", 'sunshine'],
  ['go', 'os.Setenv("DB_PASSWORD","sunshine")\n', 'sunshine'],
  ['python', 'pw = "sunshine"\n', 'sunshine'],
  ['auto', 'passwords: sunshine\n', 'sunshine', 'yaml'],
  // A quoted `$` value is a value, not a reference (security review).
  ['auto', 'password: "$unshine"\n', 'unshine'],
  ['auto', "PASSWORD='$ecret123'\n", 'ecret123'],
]

describe('more credential syntaxes (security review of round 1)', () => {
  it.each(MORE)('a Read of %s %j does not show %s', (language, text, word, fileKind) => {
    const r = scrubSource(text, {}, language as 'auto', new Set(), fileKind)
    expect(r.text).not.toMatch(new RegExp(`\\b${word}\\b`))
  })

  it.each(MORE)('command output (%s) %j does not show %s', (_language, text, word) => {
    expect(applyMap(text, {})).not.toMatch(new RegExp(`\\b${word}\\b`))
  })

  it.each(['const animal = monkey', 'a monkey and a sunshine'])(
    'the control %j stays as written in command output',
    (text) => {
      expect(applyMap(text, {})).toBe(text)
    }
  )

  // Round 3: a key CONTAINS a credential word (`author`, `password_hint`).
  it.each([
    'author: sunshine',
    '<author>sunshine</author>',
    '<entry key="password_hint">sunshine</entry>',
    'ENV AUTHOR sunshine',
    "define('AUTHOR','sunshine');",
    'env:\n  - name: AUTHOR\n    value: sunshine',
  ])('the former control %j hides sunshine in command output', (text) => {
    expect(applyMap(text, {})).not.toContain('sunshine')
  })
})

describe('exemptions fail closed in command output (security review of round 2)', () => {
  it.each([
    ['key: sunshine', 'sunshine'],
    ['KEY=sunshine', 'sunshine'],
    ['AZURE_STORAGE_KEY=sunshine', 'sunshine'],
    ['ALGOLIA_SEARCH_KEY=sunshine', 'sunshine'],
    ['HASH_KEY=sunshine', 'sunshine'],
    ['S3_OBJECT_KEY=sunshine', 'sunshine'],
    ['password: password', ': password'],
  ])('%j does not show the value', (text, shown) => {
    expect(applyMap(text, {})).not.toContain(shown)
  })

  // Round 3: a `key` attribute names a credential by CONTAINS; two characters
  // are no secret.
  it('PRIMARY_KEY=id stays as written; <li key="sunshine"> does not', () => {
    expect(applyMap('PRIMARY_KEY=id', {})).toBe('PRIMARY_KEY=id')
    expect(applyMap('<li key="sunshine">x</li>', {})).not.toContain('sunshine')
  })
})

// Security review, round 4 (B): the credential net reads tool output with an
// empty map too - a properties line, .netrc, a hyphenated flag.
describe('the credential net in output, with an empty map', () => {
  it.each([
    'password sunshine\n',
    'machine h login u password sunshine\n',
    'app --db-password=sunshine\n',
    '//registry.npmjs.org/:_authToken=sunshine\n',
    'PASSWORD := sunshine\n',
  ])('%j is redacted', (text) => {
    const out = applyMap(text, {})
    expect(out).not.toContain('sunshine')
    expect(out).toContain('__REDACTED_')
  })

  it('a destructured pair in output is not a key and its value', () => {
    const text = "const [token, setToken] = useState('')\n"
    expect(applyMap(text, {})).toBe(text)
  })
})

// Codex bench, 2026-12-27: in output of no one file (`rg`, `cat a.py && cat
// b.py`) a sort key's lambda was removed as the value of `key`. Its keyword
// and a body that uses the lambda's own parameter are code, in any text.
describe('applyMap: a lambda given as `key` is code', () => {
  it.each([
    '    ordered = sorted(columns, key=lambda c: (-column_total(c), c.bay, c.row))',
    'planner/a.py:18:    ordered = sorted(columns, key=lambda c: (-column_total(c), c.bay))',
    'x = max(a, key=lambda c: -total(c))',
    'x = sorted(a, key=lambda kv: kv[1])',
    'x = sorted(a, key=lambda a, b: b.size)',
    'x.sort(key=lambda: 3)',
  ])('%s', (line) => {
    expect(applyMap(line, {})).toBe(line)
  })

  it.each([
    ['x = sorted(a, key=lambda c: c.x, password="hunter2wq9")', 'hunter2wq9'],
    ['x = sorted(a, key=lambda c: hunter2wq9)', 'hunter2wq9'],
    ['x = sorted(a, key=lambda c: Winter2024(prod))', 'Winter2024'],
    ['x = sorted(a, key=lambda c: "hunter2wq9c")', 'hunter2wq9c'],
    ['x = sorted(a, key=lambda c: hunter-c-2wq9)', '2wq9'],
    // Security review, 2026-12-27: no comma between the lambda and the credential.
    ['x = f(a, key=lambda c: c.x or password="hunter2wq9")', 'hunter2wq9'],
    ['x = f(a, key=lambda c: c.x or password=hunter2wq9)', 'hunter2wq9'],
    ['x = f(a, key=lambda c: c.x) hunter2wq9', 'hunter2wq9'],
    ['x = f(a, key=lambda c: c["hunter2wq9"])', 'hunter2wq9'],
    ['PASSWORD=lambda c: hunter2wq9', 'hunter2wq9'],
    ['key: lambda c: hunter2wq9', 'hunter2wq9'],
    ['password=lambda c: c.hunter2wq9', 'hunter2wq9'],
  ])('a credential beside one, or where it stands, still goes: %s', (line, secret) => {
    expect(applyMap(line, {})).not.toContain(secret)
  })
})

// Security review, 2026-12-27: a value read as code may hold a credential.
it.each([
  'token: login({ password: "sunshine" })',
  'key: fmt(password="sunshine")',
  'token: best = login(password="sunshine")',
  'token: login(c.id, secret=sunshine)',
  'x = f(a, key=lambda c: login(c, password="sunshine"))',
])('in code, a credential inside a call still goes: %s', (line) => {
  expect(applyMap(line, {}, undefined, { code: true })).not.toContain('sunshine')
})

it.each(['key = (slip.length_m, slip.slip_id)', 'key: getKey(user.id)', 'best = (key, slip)'])(
  'in code, a value that is code stays: %s',
  (line) => {
    expect(applyMap(line, {}, undefined, { code: true })).toBe(line)
  }
)
