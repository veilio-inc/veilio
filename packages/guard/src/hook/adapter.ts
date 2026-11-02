// What an agent adapter is (spec 069, contracts/adapters.md). One module per
// agent, loaded by URL into the hook program:
// - `moment` and `format` run in the main thread, so a safe answer can still
//   be written when the worker is stopped;
// - `run` does the guard's work in the worker.
import type { Answer, Moment } from './failclosed.ts'

export interface Adapter {
  /** When the agent asked, read from its payload. Throws on a payload it does not know. */
  moment(payload: unknown): Moment
  /** The answer in the agent's own output format (printed as JSON). */
  format(answer: Answer, payload: unknown): unknown
  /** The guard's answer for this payload. */
  run(payload: unknown): Promise<Answer>
}
