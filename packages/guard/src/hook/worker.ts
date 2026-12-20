// The worker the hook program runs an adapter in (spec 069 T013). It answers
// once, through the fail-closed wrapper; the main thread owns the hard
// deadline and terminates this thread when it passes.
import { parentPort, workerData } from 'node:worker_threads'
import type { Adapter } from './adapter.ts'
import { failClosed } from './failclosed.ts'

const { adapterUrl, payload, event, moment, deadlineMs } = workerData as {
  adapterUrl: string
  payload: unknown
  event?: string
  moment: Parameters<typeof failClosed>[0]
  deadlineMs: number
}
const adapter = (await import(adapterUrl)) as Adapter
parentPort!.postMessage(await failClosed(moment, deadlineMs, () => adapter.run(payload, event)))
