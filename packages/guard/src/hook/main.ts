#!/usr/bin/env node
// The `veilio-guard <agent>` hook program (spec 069 T013, research R5).
//
// Each agent starts it once per hook event, with the event's payload on
// stdin. It prints one answer in that agent's format and exits 0. The guard
// runs in a worker thread: masking is synchronous, so only a thread the main
// thread can terminate keeps the deadline. When the worker is late, throws or
// dies, the main thread writes the safe answer itself (refuse before a tool,
// withhold after it, block a prompt). Only a payload or adapter it cannot
// read at all ends with exit 2 and no answer: then no moment is known.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { Adapter } from './adapter.ts'
import { DEADLINE_MS, safe, type Answer, type Moment } from './failclosed.ts'

export type HookRun = { code: number; stdout: string; stderr: string }

export async function runHook(opts: {
  adapterUrl: string
  stdin: string
  deadlineMs: number
}): Promise<HookRun> {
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
    moment = adapter.moment(payload)
  } catch {
    return {
      code: 2,
      stdout: '',
      stderr: 'veilio-guard: the hook input is not an event this adapter knows\n',
    }
  }

  // The worker gets most of the time; the rest is for terminating it and printing.
  const inner = Math.max(50, Math.floor(opts.deadlineMs * 0.8))
  const answer = await new Promise<Answer>((resolve) => {
    const worker = new Worker(new URL(sibling('./worker')), {
      workerData: { adapterUrl: opts.adapterUrl, payload, moment, deadlineMs: inner },
    })
    const settle = (a: Answer) => {
      clearTimeout(timer)
      resolve(a)
      void worker.terminate()
    }
    const timer = setTimeout(() => settle(safe(moment)), opts.deadlineMs)
    worker.once('message', (a: Answer) => settle(a))
    worker.once('error', () => settle(safe(moment)))
    worker.once('exit', () => settle(safe(moment)))
  })

  let printed: string
  try {
    printed = JSON.stringify(adapter.format(answer, payload))
  } catch {
    try {
      printed = JSON.stringify(adapter.format(safe(moment), payload))
    } catch {
      return { code: 2, stdout: '', stderr: 'veilio-guard: the answer could not be written\n' }
    }
  }
  return { code: 0, stdout: printed, stderr: '' }
}

// A sibling module, with this file's own extension: .ts run from the source
// tree, .js once built (spec 069 T019).
const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const sibling = (path: string) => new URL(`${path}${EXT}`, import.meta.url).href

/** The adapters this program ships, by agent name; one is added with each agent. */
const ADAPTERS: Record<string, string> = {
  copilot: sibling('../adapters/copilot'),
}

// import.meta.main is Node 24; without it (an older node first on PATH) the
// program would do nothing and exit 0, which Copilot reads as allow.
const isMain =
  import.meta.main ??
  (process.argv[1] !== undefined &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))

if (isMain) {
  const agent = process.argv[2] ?? ''
  const url = ADAPTERS[agent]
  if (!url) {
    process.stderr.write(`veilio-guard: unknown agent "${agent}"\n`)
    process.exit(2)
  }
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  const r = await runHook({
    adapterUrl: url,
    stdin: Buffer.concat(chunks).toString('utf8'),
    deadlineMs: DEADLINE_MS[agent as keyof typeof DEADLINE_MS],
  })
  process.stdout.write(r.stdout)
  process.stderr.write(r.stderr)
  process.exit(r.code)
}
