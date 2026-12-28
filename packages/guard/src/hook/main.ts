#!/usr/bin/env node
// The `veilio-guard <agent>` hook program (spec 069 T013, research R5).
//
// Each agent starts it once per hook event, as `veilio-guard <agent> <event>`,
// with the event's payload on stdin. It prints one answer in that agent's format and exits 0. The guard
// runs in a worker thread: masking is synchronous, so only a thread the main
// thread can terminate keeps the deadline. When the worker is late, throws or
// dies, the main thread writes the safe answer itself (refuse before a tool,
// withhold after it, block a prompt). Only a payload or adapter it cannot
// read at all ends with exit 2 and no answer: then no moment is known.
import { appendFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { Adapter } from './adapter.ts'
import { DEADLINE_MS, FAILED, safe, type Answer, type Moment } from './failclosed.ts'

export type HookRun = { code: number; stdout: string; stderr: string }

// Benchmarks only (spec 078, 069 T022o): when VEILIO_GUARD_TIMING names a
// file, each event appends one line there, `<label>\t<ms>`, with `\tlate`
// when a deadline gave the answer. The after-tool label is the one the
// Claude Code plugin writes, so the bench reads both with one reader. The
// time is this function's: the start of the process is not in it.
const TIMING_LABEL: Record<Moment, string> = {
  'session-start': 'start',
  'before-tool': 'before',
  'after-tool': 'after',
  prompt: 'prompt',
  'turn-end': 'end',
  'tool-failed': 'failed',
}
function recordTiming(moment: Moment, ms: number, late: boolean): void {
  const file = process.env.VEILIO_GUARD_TIMING
  if (!file) return
  try {
    appendFileSync(file, `${TIMING_LABEL[moment]}\t${ms}${late ? '\tlate' : ''}\n`)
  } catch {
    // A measurement never costs the answer.
  }
}

export async function runHook(opts: {
  adapterUrl: string
  stdin: string
  deadlineMs: number
  /** The event's name, from the hook's command line (T022z2). */
  event?: string
}): Promise<HookRun> {
  const startedAt = Date.now()
  let adapter: Adapter
  try {
    adapter = (await import(opts.adapterUrl)) as Adapter
  } catch {
    return { code: 2, stdout: '', stderr: 'veilio-guard: the agent adapter could not be loaded\n' }
  }
  let payload: unknown
  let moment: Moment
  try {
    payload = JSON.parse(opts.stdin)
    moment = adapter.moment(payload, opts.event)
  } catch {
    return {
      code: 2,
      stdout: '',
      stderr: 'veilio-guard: the hook input is not an event this adapter knows\n',
    }
  }

  // The worker gets most of the time; the rest is for terminating it and printing.
  const inner = Math.max(50, Math.floor(opts.deadlineMs * 0.8))
  let late = false
  const answer = await new Promise<Answer>((resolve) => {
    const worker = new Worker(new URL(sibling('./worker')), {
      workerData: {
        adapterUrl: opts.adapterUrl,
        payload,
        event: opts.event,
        moment,
        deadlineMs: inner,
      },
    })
    const settle = (a: Answer) => {
      clearTimeout(timer)
      resolve(a)
      void worker.terminate()
    }
    const timer = setTimeout(() => {
      late = true
      settle(safe(moment))
    }, opts.deadlineMs)
    worker.once('message', (a: Answer) => settle(a))
    worker.once('error', () => settle(safe(moment)))
    worker.once('exit', () => settle(safe(moment)))
  })

  let printed: string
  try {
    printed = JSON.stringify(adapter.format(answer, payload, opts.event))
  } catch {
    try {
      printed = JSON.stringify(adapter.format(safe(moment), payload, opts.event))
    } catch {
      return { code: 2, stdout: '', stderr: 'veilio-guard: the answer could not be written\n' }
    }
  }
  // Late: this thread's timer answered, or the worker's did (work that waits
  // ends there first, with the same answer a throw gets, so the time tells).
  const ms = Date.now() - startedAt
  const failed = 'reason' in answer && answer.reason === FAILED
  recordTiming(moment, ms, late || (failed && ms >= inner))
  return { code: 0, stdout: printed, stderr: '' }
}

// A sibling module, with this file's own extension: .ts run from the source
// tree, .js once built (spec 069 T019).
const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const sibling = (path: string) => new URL(`${path}${EXT}`, import.meta.url).href

/** The adapters this program ships, by agent name; one is added with each agent. */
const ADAPTERS: Record<string, string> = {
  copilot: sibling('../adapters/copilot'),
  codex: sibling('../adapters/codex'),
}

// import.meta.main is Node 24; without it (an older node first on PATH) the
// program would do nothing and exit 0, which Copilot reads as allow.
const isMain =
  import.meta.main ??
  (process.argv[1] !== undefined &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))

if (isMain && process.argv[2] === 'mask') {
  // Codex's masking filter (R14). It ends with 0 whatever happens: the exit
  // code the agent sees is the command's.
  const { runMask } = await import('./mask.ts')
  await runMask(process.argv[3] ?? '', process.stdin, process.stdout)
  process.exit(0)
} else if (isMain && process.argv[2] === 'index') {
  // Finishes a project's index after the hook that started it (indexing.ts).
  const { runIndexing } = await import('../adapters/indexing.ts')
  const [agent, root, cwd, session] = process.argv.slice(3)
  if ((agent === 'codex' || agent === 'copilot') && root && cwd && session)
    await runIndexing(agent, root, cwd, session)
  process.exit(0)
} else if (isMain && process.argv[2] === 'check') {
  // Whether a Codex command may start in this folder: 0 only for a yes.
  const { runCheck } = await import('./mask.ts')
  process.exit((await runCheck(process.argv[3] ?? '', process.stdout)) ? 0 : 1)
} else if (isMain) {
  const agent = process.argv[2] ?? ''
  const url = ADAPTERS[agent]
  if (!url) {
    await new Promise((done) =>
      process.stderr.write(`veilio-guard: unknown agent "${agent}"\n`, done)
    )
    process.exit(2)
  }
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  const r = await runHook({
    adapterUrl: url,
    stdin: Buffer.concat(chunks).toString('utf8'),
    deadlineMs: DEADLINE_MS[agent as keyof typeof DEADLINE_MS],
    event: process.argv[3],
  })
  // The exit waits for the answer: on a pipe a write is not finished when it
  // returns, and an exit then cuts an answer over 64 KiB (T022y1); stderr
  // likewise (T022z4).
  process.stderr.write(r.stderr, () => process.stdout.write(r.stdout, () => process.exit(r.code)))
}
