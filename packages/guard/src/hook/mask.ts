// `veilio-guard mask <call>`: the filter a Codex command's output is piped
// into (spec 069 R14). It prints that output masked, and nothing else of it:
// whatever goes wrong, a reason is printed instead.
//
// A command that ends soon is masked whole, as the other agents' results are.
// One that runs on is masked in blocks of whole lines, each held back where a
// credential could go on in the next line.
import { realpathSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import type { Readable, Writable } from 'node:stream'
import { loadCall, openSession, type Call } from '../adapters/codex-session.ts'

/** After this long the output so far is printed, then every `EVERY_MS`. */
const WHOLE_MS = 5_000
const EVERY_MS = 1_000
/** Output held at once. shortcut: more is withheld, not masked in parts;
 *  raise it if commands worth reading print more. */
const MAX_CHARS = 2_000_000
/** What of the last block is read again with the next one. */
const CONTEXT_CHARS = 4_000

const FAILED = 'Veilio could not mask this output, so it was not passed on.'
const TOO_LARGE =
  'Veilio withheld output: there is too much to check at once. Print less of it, for example with head or grep.'
const NOT_KEPT =
  'Veilio withheld this output: it holds something that must stay removed, and that could not be saved.'

/** How much of `text` can be masked now: whole lines, and not from a line on
 *  that says what the next ones are - a key block still open, a file's patch
 *  or the lines under its heading (whose file may be one kept from the model;
 *  security review, 2026-12-27), a line that ends open. `headed`: the command
 *  asked for a heading per file. */
export function readyLength(text: string, headed = false): number {
  let end = text.lastIndexOf('\n') + 1
  const begin = text.lastIndexOf('-----BEGIN ', end)
  if (begin !== -1 && text.indexOf('-----END ', begin) === -1)
    end = Math.min(end, text.lastIndexOf('\n', begin) + 1)
  else if (begin !== -1 && text.indexOf('-----END ', begin) >= end)
    end = text.lastIndexOf('\n', begin) + 1
  if (text.startsWith('diff ')) return 0
  const patch = text.lastIndexOf('\ndiff ', end)
  if (patch !== -1) end = Math.min(end, patch + 1)
  if (headed) end = Math.min(end, text.lastIndexOf('\n\n', end) + 2)
  if (end < 2) return 0
  const lineAt = (at: number) => text.lastIndexOf('\n', at - 2) + 1
  let run = end
  while (run > 0 && /^\d+[:=-]/.test(text.slice(lineAt(run), lineAt(run) + 20))) run = lineAt(run)
  // A path alone on its line heads the numbered lines under it.
  if (run > 0 && /^[^\s]*[/.\\][^\s]*\s*$/.test(text.slice(lineAt(run), run))) end = lineAt(run)
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 2) + 1
    if (!/[:=,([{\\|>"'`]\s*$/.test(text.slice(start, end))) break
    end = start
  }
  return end
}

/** `text`, printed by `call`'s command, masked as its result is. `before`:
 *  what it printed just before, already sent. `ranIn`: the folder it ran in,
 *  which Codex does not tell the hook. Each call opens the session anew, so
 *  what another command removed since is removed here too. */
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
    // The hook judged the command's paths from the session's folder.
    g.atHost(ranIn)
    const checked = await g.beforeTool({ tool: 'Bash', command: call.command })
    if ('deny' in checked) return `${checked.deny}\n`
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
    const text = all ? pending : pending.slice(0, readyLength(pending, headed))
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
