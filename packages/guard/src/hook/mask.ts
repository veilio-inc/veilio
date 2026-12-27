// `veilio-guard mask <call>`: the filter a Codex command's output is piped
// into (spec 069 R14). It prints that output masked, and nothing else of it:
// whatever goes wrong, a reason is printed instead.
//
// A command that ends soon is masked whole, as the other agents' results are.
// One that runs on is masked in blocks of whole lines, each held back where a
// credential could go on in the next line.
import { homedir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import type { Readable, Writable } from 'node:stream'
import {
  codexIO,
  loadCall,
  removedFileFor,
  sessionBox,
  type Call,
} from '../adapters/codex-session.ts'
import { Guard } from '../guard.ts'
import {
  hasDestroyed,
  isQuarantined,
  loadRemoved,
  loadSession,
  updateSession,
} from '../session-state.ts'
import { STAMP, hash } from './stamp.ts'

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
 *  whose value may follow (a key block still open, a line that ends open). */
export function readyLength(text: string): number {
  let end = text.lastIndexOf('\n') + 1
  const begin = text.lastIndexOf('-----BEGIN ', end)
  if (begin !== -1 && text.indexOf('-----END ', begin) === -1)
    end = Math.min(end, text.lastIndexOf('\n', begin) + 1)
  else if (begin !== -1 && text.indexOf('-----END ', begin) >= end)
    end = text.lastIndexOf('\n', begin) + 1
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 2) + 1
    if (!/[:=,([{\\|>"'`]\s*$/.test(text.slice(start, end))) break
    end = start
  }
  return end
}

/** `text`, printed by `call`'s command, masked as its result is. `before`:
 *  what it printed just before, already sent. Each call loads the session
 *  anew, so what another command removed since is removed here too. */
export async function maskOutput(call: Call, text: string, before = ''): Promise<string> {
  const { root, session } = call
  const removedFile = removedFileFor(root, session)
  const box = sessionBox(root, session, 'removed')
  const loaded = loadSession(root, 'codex', session)
  if (!loaded.ok) return `Veilio withheld this output: ${loaded.reason}. Start a new Codex session.`
  const state = loaded.state
  if (state.stopped !== undefined) return `Veilio guard stopped: ${state.stopped}.`
  const g = new Guard(codexIO(root, session), {
    rawOnly: [],
    mcpRestore: [],
    savedIndex: { hash, stamp: STAMP },
  })
  await g.load(call.cwd, homedir())
  // The session's files and the map must be the same project's.
  if (g.root !== root) return FAILED
  if (g.state === 'stopped') return `Veilio guard stopped: ${g.stoppedReason}.`
  const removed = loadRemoved(removedFile, state, box)
  if (!removed.ok)
    return `Veilio withheld this output: ${removed.reason}. Start a new Codex session.`
  g.destroyed.learn(removed.values)
  g.restoreQuarantine(removed.quarantined)
  g.rememberShown(state.shown ?? {})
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
  const kept = updateSession(
    root,
    'codex',
    session,
    (s, mark, quarantine) => {
      for (const value of g.destroyed.learned) mark(value)
      for (const [own, name] of g.quarantined) quarantine(name, own)
      const held = new Set(g.quarantined.map(([, name]) => name))
      s.shown = Object.fromEntries(
        Object.entries({ ...s.shown, ...g.shownNames() }).filter(
          ([, name]) => !held.has(name) && !isQuarantined(s, name)
        )
      )
    },
    Date.now(),
    removedFile,
    box
  ).ok
  // In a read-only sandbox nothing can be kept: that matters only when this
  // output held something the session did not know.
  const news =
    g.destroyed.learned.some((v) => !hasDestroyed(state, v)) ||
    g.quarantined.some(([, name]) => !isQuarantined(state, name))
  return kept || !news ? masked : NOT_KEPT
}

export async function runMask(
  id: string,
  input: Readable,
  output: Writable,
  times: { wholeMs: number; everyMs: number; maxChars: number } = {
    wholeMs: WHOLE_MS,
    everyMs: EVERY_MS,
    maxChars: MAX_CHARS,
  }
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
    const text = pending.slice(0, all ? undefined : readyLength(pending))
    if (text === '' || stopped !== undefined) return
    pending = pending.slice(text.length)
    const masked = await maskOutput(loadCall(id), text, before)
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
