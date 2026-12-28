// `veilio-guard mask <call>`: the filter a Codex command's output is piped
// into (spec 069 R14). It prints that output masked, and nothing else of it:
// whatever goes wrong, a reason is printed instead.
//
// A command that ends soon is masked whole, as the other agents' results are.
// One that runs on is masked in blocks of whole lines, each held back where a
// credential could go on in the next line.
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Readable, Writable } from 'node:stream'
import { loadCall, openSession, type Call } from '../adapters/codex-session.ts'
import type { Guard } from '../guard.ts'

/** After this long the output so far is printed, then every `EVERY_MS`. */
const WHOLE_MS = 5_000
const EVERY_MS = 1_000
/** Output held at once. shortcut: more is withheld, not masked in parts;
 *  raise it if commands worth reading print more. */
const MAX_CHARS = 2_000_000
// eslint-disable-next-line no-control-regex
const CSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
/** What of the last block is read again with the next one. */
const CONTEXT_CHARS = 4_000

const FAILED = 'Veilio could not mask this output, so it was not passed on.'
const NOT_CHECKED =
  'Veilio refused this command: it could not check the files it names in the folder it runs in.'
const TOO_LARGE =
  'Veilio withheld output: there is too much to check at once. Print less of it, for example with head or grep.'
const NOT_KEPT =
  'Veilio withheld this output: it holds something that must stay removed, and that could not be saved.'

/** How much of `text` can be masked now: whole lines, and not from a line on
 *  that says what the next ones are - a key block still open, a file's patch
 *  or the lines under its heading (whose file may be one kept from the model;
 *  security review, 2026-12-27), a line that ends open. `headed`: the command
 *  asked for a heading per file. `isPath`: a line that is a file's path.
 *  Lines are read as Guard.dropRawOnlyText reads them. Linear: each line is
 *  read at most twice, from the last one back. */
export function readyLength(
  text: string,
  headed = false,
  isPath: (line: string) => boolean = () => false
): number {
  let end = text.lastIndexOf('\n') + 1
  const begin = text.lastIndexOf('-----BEGIN ', end)
  if (begin !== -1) {
    const close = text.indexOf('-----END ', begin)
    if (close === -1 || close >= end) end = text.lastIndexOf('\n', begin) + 1
  }
  // The line that ends at `at`: where it starts, and its text without colours.
  const line = (at: number) => {
    const start = at < 2 ? 0 : text.lastIndexOf('\n', at - 2) + 1
    return {
      start,
      bare: text
        .slice(start, at)
        .replace(/\r?\n$/, '')
        .replace(CSI, ''),
    }
  }
  // The last patch may go on; so may what follows the last blank line, where
  // each file has a heading.
  let patch = end
  let blank = headed ? 0 : end
  for (let at = end; at > 0;) {
    const { start, bare } = line(at)
    if (bare === '' && blank === 0) blank = at
    if (bare.startsWith('diff ')) {
      patch = start
      break
    }
    at = start
  }
  end = Math.min(patch, blank)
  let run = end
  while (run > 0 && /^(?:\d+[:=-]|--$)/.test(line(run).bare)) run = line(run).start
  // A path alone on its line heads the numbered lines under it.
  if (run > 0) {
    const { start, bare } = line(run)
    if (/^\S*[/.\\]\S*$/.test(bare) || (bare !== '' && isPath(bare))) end = start
  }
  while (end > 0 && /[:=,([{\\|>"'`]\s*$/.test(line(end).bare)) end = line(end).start
  return end
}

/** Why `call`'s command may not run in `ranIn`, a folder the hook did not
 *  judge it from; nothing when it may. */
async function refusedIn(g: Guard, call: Call, ranIn: string): Promise<string | undefined> {
  const kept = await g.keptFolder(ranIn)
  if (kept !== undefined) return kept
  g.atHost(ranIn)
  const checked = await g.beforeTool({ tool: 'Bash', command: call.command })
  return 'deny' in checked ? checked.deny : undefined
}

/** `veilio-guard check <call>`, run before the command in any folder but the
 *  hook's own: whether it may start. It says why not; so does the filter. */
export async function runCheck(
  id: string,
  output: Writable,
  ranIn = process.cwd()
): Promise<boolean> {
  let reason: string | undefined = NOT_CHECKED
  try {
    const call = loadCall(id)
    const opened = await openSession(call.root, call.cwd, call.session, true)
    reason =
      'stopped' in opened ? opened.stopped : await refusedIn(opened.g, call, realpathSync(ranIn))
  } catch {
    // The error can quote what it failed on: it is not printed.
  }
  if (reason === undefined) return true
  await new Promise<void>((done) => output.write(`${reason}\n`, () => done()))
  return false
}

/** `text`, printed by `call`'s command, masked as its result is. `before`:
 *  what it printed just before, already sent. `ranIn`: the folder it ran in,
 *  should that not be the one Codex told the hook. Each call opens the session
 *  anew, so what another command removed since is removed here too. */
export async function maskOutput(
  call: Call,
  text: string,
  before = '',
  ranIn = call.cwd
): Promise<string> {
  const opened = await openSession(call.root, call.cwd, call.session, true)
  if ('stopped' in opened) return `${opened.stopped}\n`
  const { g, keep } = opened
  if (ranIn !== call.cwd) {
    // Checked before the command started; its files may have changed since.
    const refused = await refusedIn(g, call, ranIn)
    if (refused !== undefined) return `${refused}\n`
  }
  // A key in the last block with its value in this one.
  if (before) g.learnTogether([before + text])
  const out = await g.afterTool(
    'Bash',
    { tool: 'Bash', command: call.command },
    { result: { stdout: text } },
    Date.now() + 20_000,
    g.invocation()
  )
  const masked =
    'deny' in out ? `${out.deny}\n` : String((out.result as { stdout?: unknown }).stdout ?? '')
  return keep() ? masked : NOT_KEPT
}

export async function runMask(
  id: string,
  input: Readable,
  output: Writable,
  times: { wholeMs: number; everyMs: number; maxChars: number } = {
    wholeMs: WHOLE_MS,
    everyMs: EVERY_MS,
    maxChars: MAX_CHARS,
  },
  ranIn = process.cwd()
): Promise<void> {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let before = ''
  // Why no more is printed. The input is still read to its end, so the
  // command is never cut off by a closed pipe.
  let stopped: string | undefined
  input.on('data', (chunk: Buffer) => {
    if (stopped !== undefined) return
    pending += decoder.write(chunk)
    if (pending.length > times.maxChars) {
      stopped = TOO_LARGE
      pending = ''
    }
  })
  let ended = false
  const end = new Promise<void>((done) => {
    const finish = () => {
      ended = true
      done()
    }
    input.once('end', finish)
    input.once('error', finish)
    input.once('close', finish)
  })
  const print = (text: string) => new Promise<void>((done) => output.write(text, () => done()))
  const flush = async (all: boolean) => {
    if (pending === '' || stopped !== undefined) return
    const call = loadCall(id)
    const headed = /--heading|--pretty/.test(call.command)
    const isPath = (line: string) => line.length <= 4096 && existsSync(resolve(ranIn, line))
    const text = all ? pending : pending.slice(0, readyLength(pending, headed, isPath))
    if (text === '') return
    pending = pending.slice(text.length)
    const here = realpathSync(ranIn)
    const same = here === realpathSync(call.cwd)
    const masked = await maskOutput(call, text, before, same ? call.cwd : here)
    before = (before + text).slice(-CONTEXT_CHARS)
    await print(masked)
  }
  const wait = async (ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([end, new Promise<void>((done) => (timer = setTimeout(done, ms)))])
    clearTimeout(timer)
  }
  try {
    await wait(times.wholeMs)
    while (!ended) {
      await flush(false)
      await wait(times.everyMs)
    }
    pending += decoder.end()
    await flush(true)
  } catch {
    // The error can quote what it failed on: it is not printed.
    stopped = FAILED
    pending = ''
  }
  await end
  if (stopped !== undefined) await print(`${stopped}\n`)
}
