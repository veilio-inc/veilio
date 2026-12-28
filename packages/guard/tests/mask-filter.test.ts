import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  callsDir,
  codexIO,
  createKey,
  isComplete,
  loadCall,
  pipedInto,
  removedFileFor,
  saveCall,
} from '../src/adapters/codex-session.ts'
import { Guard } from '../src/guard.ts'
import { maskOutput, readyLength, runMask } from '../src/hook/mask.ts'
import { nodeIO } from '../src/hook/node-io.ts'
import { STAMP, hash } from '../src/hook/stamp.ts'
import { startSession } from '../src/session-state.ts'
import { useHome } from './fixtures/temp-home.ts'

// Spec 069 T029 (research R14): the filter a Codex command is piped into.
// What it prints is what the model reads, so a name or a credential in its
// output is a leak, whatever failed.
const CANARY = 'ZorblaxQuintLedger'
const KEY = 'AKIAIOSFODNN7EXAMPLE'
const SESSION = 'c1'
const PROGRAM = resolve(import.meta.dirname, '..', 'src', 'hook', 'main.ts')
const asRoot = process.getuid?.() === 0

let root: string
let home: string
let restoreHome: () => void

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-mask-project-')))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-mask-home-')))
  restoreHome = useHome(home)
  execFileSync('git', ['init', '-q'], { cwd: root })
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'ledger.ts'), `export class ${CANARY} {}\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
  // As the hook does at the session's start, outside the sandbox.
  const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
  await g.load(root, home)
  await g.indexProject(Date.now() + 10_000)
  expect(startSession(root, 'codex', SESSION, Date.now()).ok).toBe(true)
  createKey(root, SESSION)
})
afterEach(() => {
  chmodSync(join(root, '.veilio'), 0o700)
  chmodSync(join(root, '.veilio', 'sessions'), 0o700)
  restoreHome()
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

const call = (command = 'npm test') => ({ session: SESSION, root, cwd: root, command })

function filter(id: string, times?: Parameters<typeof runMask>[3]) {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ''
  output.on('data', (c: Buffer) => (text += c.toString()))
  const done = runMask(id, input, output, times)
  return { input, done, text: () => text }
}
/** Blocks at once, instead of after 5 s. */
const SOON = { wholeMs: 1, everyMs: 1, maxChars: 2_000_000 }

async function until(ok: () => boolean) {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 25))
  expect(ok()).toBe(true)
}

describe('the filter', () => {
  it('masks a short output whole: names and credentials gone, the rest as it was', async () => {
    const f = filter(saveCall(call()))
    f.input.end(`ok 1 ${CANARY} settles\nAWS_ACCESS_KEY_ID=${KEY}\nlast line`)
    await f.done
    expect(f.text()).toMatch(/^ok 1 __\w+__\d* settles\n/)
    expect(f.text()).not.toContain(CANARY)
    expect(f.text()).not.toContain(KEY)
    expect(f.text()).toMatch(/last line$/)
  })

  it('in several files’ output a sort key is code, a password beside it is not', async () => {
    const f = filter(saveCall(call('cat a.py && cat b.py')))
    const sort = 'rows.sort(key=lambda c: (-c.size, c.bay))\n'
    f.input.end(`${sort}${sort}connect(key=lambda c: c.id, password="hunter2wq9")\n`)
    await f.done
    expect(f.text().startsWith(sort + sort)).toBe(true)
    expect(f.text()).not.toContain('hunter2wq9')
  })

  it('a name and a character split across two reads are put together first', async () => {
    const f = filter(saveCall(call()), SOON)
    const bytes = Buffer.from(`zażółć ${CANARY} done\n`)
    const cut = bytes.indexOf('Quint')
    f.input.write(bytes.subarray(0, 3))
    f.input.write(bytes.subarray(3, cut))
    await new Promise((r) => setTimeout(r, 60))
    expect(f.text()).toBe('')
    f.input.end(bytes.subarray(cut))
    await f.done
    expect(f.text()).toMatch(/^zażółć __\w+__\d* done\n$/)
  })

  it('a command that runs on is masked block by block, before it ends', async () => {
    const f = filter(saveCall(call('sh slow.sh')), SOON)
    f.input.write(`part 1 ${CANARY}\n`)
    await until(() => f.text().includes('part 1'))
    f.input.write(`part 2 ${CANARY}\n`)
    await until(() => f.text().includes('part 2'))
    f.input.end()
    await f.done
    expect(f.text()).not.toContain(CANARY)
  })

  it('a key block split across two blocks never comes out in part', async () => {
    const body = Array.from({ length: 6 }, () => randomBytes(48).toString('base64'))
    const f = filter(saveCall(call('sh slow.sh')), SOON)
    f.input.write(`first\n-----BEGIN RSA ${'PRIVATE'} KEY-----\n${body.slice(0, 3).join('\n')}\n`)
    await until(() => f.text().includes('first'))
    await new Promise((r) => setTimeout(r, 60))
    f.input.end(`${body.slice(3).join('\n')}\n-----END RSA ${'PRIVATE'} KEY-----\nafter\n`)
    await f.done
    expect(f.text()).toContain('after')
    for (const line of body) expect(f.text()).not.toContain(line.slice(0, 24))
  })

  it('a credential removed in one block, or by another command, stays removed', async () => {
    const f = filter(saveCall(call('sh slow.sh')), SOON)
    f.input.write(`DB_PASSWORD=Tr0ub4dor-horse-9\n`)
    await until(() => f.text().includes('DB_PASSWORD'))
    f.input.end(`connected with Tr0ub4dor-horse-9 today\n`)
    await f.done
    expect(f.text()).not.toContain('Tr0ub4dor')
    expect(await maskOutput(call('cat log'), 'again Tr0ub4dor-horse-9\n')).not.toContain(
      'Tr0ub4dor'
    )
  })

  it('the patch of a file kept from the model is dropped, however it is split', async () => {
    const f = filter(saveCall(call('git log -p')), SOON)
    f.input.write('commit one two\ndiff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n')
    await until(() => f.text().includes('commit'))
    f.input.write('@@ -1,1 +1,2 @@\n PLAN=gold\n')
    await new Promise((r) => setTimeout(r, 60))
    f.input.end('+TIER=silver\n')
    await f.done
    expect(f.text()).not.toMatch(/gold|silver/)
  })

  it('a command run in another folder is judged by the files there', async () => {
    writeFileSync(join(root, '.veilio', 'guard.json'), '{"rawOnly":["src/plans.ts"]}')
    const c = call('cat plans.ts')
    expect(await maskOutput(c, 'tier gold\n', '', join(root, 'src'))).not.toContain('gold')
    expect(await maskOutput(c, 'tier gold\n')).toContain('gold')
  })

  it('more than it can check at once is withheld, and the command is read to its end', async () => {
    const f = filter(saveCall(call()), { wholeMs: 5_000, everyMs: 1, maxChars: 1_000 })
    for (let i = 0; i < 50; i++) f.input.write(`${CANARY} ${'x'.repeat(100)}\n`)
    f.input.end()
    await f.done
    expect(f.text()).toMatch(/^Veilio withheld output: there is too much/)
    expect(f.text()).not.toContain(CANARY)
  })
})

describe('what is ready to be masked', () => {
  it.each([
    ['half a li', ''],
    ['one\ntwo', 'one\n'],
    ['one\npassword:\n', 'one\n'],
    ['one\ncurl -H \\\n', 'one\n'],
    ['one\n-----BEGIN X-----\nabc\n', 'one\n'],
    ['one\ndiff --git a/.env b/.env\n+x\n', 'one\n'],
    ['diff --git a/.env b/.env\n+x\n', ''],
    ['one\r\n\u001b[1mdiff --git a/.env b/.env\u001b[m\r\n+x\r\n', 'one\r\n'],
    ['one two\n\u001b[35mconfig/.env\u001b[m\n\u001b[32m1\u001b[m:a\n--\n7:b\n', 'one two\n'],
    ['one two\nconfig/.env\n', 'one two\n'],
    ['one two\nconfig/.env\n1:a\n2:b\n', 'one two\n'],
    ['12:01 GET\n12:02 GET\n', '12:01 GET\n12:02 GET\n'],
    ['one\n-----BEGIN X-----\nabc\n-----END X', 'one\n'],
    [
      '-----BEGIN X-----\nabc\n-----END X-----\ntwo\n',
      '-----BEGIN X-----\nabc\n-----END X-----\ntwo\n',
    ],
  ])('%j', (text, ready) => {
    expect(text.slice(0, readyLength(text))).toBe(ready)
  })

  it('with a heading per file: up to the last blank line', () => {
    const text = '.env\nA\n\nsrc/a.ts\nB\n'
    expect(readyLength(text, true)).toBe('.env\nA\n\n'.length)
    expect(readyLength('.env\nA\n', true)).toBe(0)
  })
  it('a heading with a space in it, when it is a file', () => {
    const text = 'one two\nmy keys\n1:a\n'
    expect(readyLength(text, false, (l) => l === 'my keys')).toBe('one two\n'.length)
    expect(readyLength(text)).toBe(text.length)
  })

  it('is found in linear time over many open lines', () => {
    const time = (n: number) => {
      const text = 'a:\n'.repeat(n)
      const t = performance.now()
      readyLength(text)
      return performance.now() - t
    }
    time(100_000)
    expect(time(400_000)).toBeLessThan(Math.max(50, time(200_000) * 6))
  })
})

describe('when it cannot mask', () => {
  const masked = async (id: string, text = `${CANARY} ${KEY}\n`) => {
    const f = filter(id)
    f.input.end(text)
    await f.done
    expect(f.text()).toMatch(/Veilio/)
    expect(f.text()).not.toContain(CANARY)
    expect(f.text()).not.toContain(KEY)
  }
  it('an unknown call', () => masked('0'.repeat(32)))
  it('a call id that is a path', () => masked('../../x'))
  it('a call others can read', async () => {
    const id = saveCall(call())
    chmodSync(join(callsDir(), `${id}.json`), 0o644)
    await masked(id)
  })
  it('no session', () => masked(saveCall({ ...call(), session: 'other' })))
  it('no session key', async () => {
    rmSync(join(home, '.veilio', 'stash'), { recursive: true })
    await masked(saveCall(call()))
  })
  it('a map that cannot be read', async () => {
    writeFileSync(join(root, '.veilio', 'map.json'), '{')
    await masked(saveCall(call()))
  })
  it('a changed or missing file of removed credentials', async () => {
    await maskOutput(call(), `AWS_ACCESS_KEY_ID=${KEY}\n`)
    const file = removedFileFor(root, SESSION)
    const sealed = Buffer.from(readFileSync(file, 'utf8'), 'base64')
    sealed[sealed.length - 1]! ^= 1
    writeFileSync(file, sealed.toString('base64'))
    await masked(saveCall(call()))
    rmSync(file)
    await masked(saveCall(call()))
  })
})

describe('what it leaves behind', () => {
  it('a removed credential is nowhere in the project in the clear', async () => {
    await maskOutput(call(), `AWS_ACCESS_KEY_ID=${KEY}\n`)
    const dir = join(root, '.veilio')
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) =>
      f.isFile()
    )
    expect(existsSync(removedFileFor(root, SESSION))).toBe(true)
    for (const f of files)
      expect(readFileSync(join(f.parentPath, f.name), 'utf8'), f.name).not.toContain(KEY)
  })

  it('a name it saved leaves the map one Veilio wrote, without a write to the home folder', async () => {
    const before = readFileSync(join(home, '.veilio', 'written.json'), 'utf8')
    const out = await maskOutput(call(), 'class VellumBrindleGate extends Base\n')
    expect(out).not.toContain('VellumBrindleGate')
    expect(readFileSync(join(root, '.veilio', 'map.json'), 'utf8')).toContain('VellumBrindleGate')
    expect(readFileSync(join(home, '.veilio', 'written.json'), 'utf8')).toBe(before)
    const g = new Guard(codexIO(root, SESSION, true), { rawOnly: [], mcpRestore: [] })
    await g.load(root, home)
    expect(g.notices).toEqual([])
    // Changed by anyone else, it is not.
    writeFileSync(
      join(root, '.veilio', 'map.json'),
      readFileSync(join(root, '.veilio', 'map.json'), 'utf8').replace('VellumBrindle', 'Planted')
    )
    const later = new Guard(codexIO(root, SESSION, true), { rawOnly: [], mcpRestore: [] })
    await later.load(root, home)
    expect(later.notices.length).toBe(1)
  })

  it.skipIf(asRoot)(
    'a read-only project: known names pass masked, anything new is withheld',
    async () => {
      chmodSync(join(root, '.veilio', 'sessions'), 0o500)
      chmodSync(join(root, '.veilio'), 0o500)
      const known = await maskOutput(call(), `ok ${CANARY}\n`)
      expect(known).toMatch(/^ok __\w+__\d*\n$/)
      expect(await maskOutput(call(), `AWS_ACCESS_KEY_ID=${KEY}\n`)).toMatch(/could not be saved/)
      const f = filter(saveCall(call()))
      f.input.end('class VellumBrindleGate extends Base\n')
      await f.done
      expect(f.text()).toMatch(/^Veilio/)
      expect(f.text()).not.toContain('VellumBrindleGate')
    }
  )
})

describe('the form a command is run in', () => {
  const SHELLS = (['zsh', 'bash'] as const).filter((s) => !spawnSync(s, ['-c', ':']).error)
  const sh = (shell: string, command: string, cwd = root) => {
    const r = spawnSync(shell, ['-c', command], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home },
    })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const program = (id: string, verb = 'mask') => `'${process.execPath}' '${PROGRAM}' ${verb} ${id}`
  const piped = (command: string, filter: string, cwd = root, check = 'false') =>
    pipedInto(command, filter, cwd, check)

  it.each(SHELLS)('%s: masked output, and the exit code is the command’s', (shell) => {
    const command = `echo "${CANARY} out"; echo "${CANARY} err" >&2; exit 3`
    const r = sh(shell, piped(command, program(saveCall(call(command)))))
    expect(r.code).toBe(3)
    expect(r.out).toMatch(/ out\n.* err\n/)
    expect(r.out).not.toContain(CANARY)
  })

  it.each(SHELLS)('%s: exit codes as on their own', (shell) => {
    for (const c of ['false | true', 'true && (exit 5)', 'echo a # b', 'cat <<X\na\nX', 'exit 4'])
      expect(sh(shell, piped(c, 'cat')), c).toEqual(sh(shell, c))
  })

  it.each(SHELLS)('%s: a filter that does not start prints nothing of the output', (shell) => {
    const r = sh(shell, piped(`echo ${CANARY}`, '/nonexistent/filter'))
    expect(r.code).not.toBe(0)
    expect(r.out).not.toContain(CANARY)
  })

  it.each(SHELLS)(
    '%s: in another folder a command that names a file kept from the model does not start',
    (shell) => {
      mkdirSync(join(root, '.aws'))
      writeFileSync(join(root, '.aws', 'credentials'), 'tier gold\n')
      const run = (command: string, folder: string) => {
        const id = saveCall(call(command))
        return sh(
          shell,
          piped(command, program(id), root, program(id, 'check')),
          join(root, folder)
        )
      }
      const kept = run('cp credentials ../copy.txt', '.aws')
      expect(kept.code).not.toBe(0)
      expect(kept.out).toMatch(/^Veilio /)
      expect(existsSync(join(root, 'copy.txt'))).toBe(false)
      // Nor does one that names no file: it reads what is there.
      expect(run('cat * > ../all.txt', '.aws').code).not.toBe(0)
      expect(existsSync(join(root, 'all.txt'))).toBe(false)
      // In any other folder a command runs as it does in the session's.
      expect(run('cp ledger.ts copy.ts; exit 3', 'src').code).toBe(3)
      expect(existsSync(join(root, 'src', 'copy.ts'))).toBe(true)
    }
  )

  it.each(SHELLS)('%s: a check that cannot run stops the command', (shell) => {
    for (const check of ['/nonexistent/check', program('0'.repeat(32), 'check')]) {
      const r = sh(shell, piped('echo a > made', 'cat', root, check), join(root, 'src'))
      expect(r.code, check).not.toBe(0)
      expect(existsSync(join(root, 'src', 'made')), check).toBe(false)
    }
  })

  it.each(SHELLS)('%s: the folder the hook judged needs no check, whatever its name', (shell) => {
    const odd = join(root, "it's a $(x) folder")
    mkdirSync(odd)
    expect(sh(shell, piped('echo ran', 'cat', odd), odd)).toEqual({ code: 0, out: 'ran\n' })
  })

  it.each(SHELLS)('%s: a command that would close the braces is found', async (shell) => {
    for (const c of [`echo a; } ; echo ${CANARY}; {`, `}; echo ${CANARY}; {`, `echo a )`])
      expect(await isComplete(c, [shell]), c).toBe(false)
    for (const c of ['ls -la', 'cat <<X\n}\nX', 'echo "}"', 'f() { echo a; }; f'])
      expect(await isComplete(c, [shell]), c).toBe(true)
  })

  it.runIf(SHELLS.length === 2)('a command only one shell reads as complete is not', async () => {
    // zsh's short form of `for`, which bash does not have.
    const c = `for f (a b) echo ${CANARY}`
    expect(await isComplete(c, ['zsh'])).toBe(true)
    expect(await isComplete(c, ['bash'])).toBe(false)
    expect(await isComplete(c)).toBe(false)
  })

  it('without a shell to ask, no command is complete', async () => {
    const path = process.env.PATH
    process.env.PATH = '/nonexistent'
    try {
      expect(await isComplete('ls')).toBe(false)
    } finally {
      process.env.PATH = path
    }
  })

  it.each(SHELLS)('%s: an unfinished end that is let through prints nothing raw', async (shell) => {
    for (const c of [`echo ${CANARY} \\`, `cat <<X\n${CANARY}`, `echo ${CANARY} #`]) {
      const r = sh(shell, piped(c, "sed 's/.*/masked/'"))
      expect(r.out.replace(/^.*(error|near|line \d).*$/gim, ''), c).not.toContain(CANARY)
    }
  })
})

it('a call keeps its id within a session, and no other session has it', () => {
  const id = saveCall(call('ls'))
  expect(saveCall(call('ls'))).toBe(id)
  expect(saveCall({ ...call('ls'), session: 'c2' })).not.toBe(id)
  expect(loadCall(id)).toEqual(call('ls'))
})
