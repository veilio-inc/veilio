// What an agent adapter is (spec 069, contracts/adapters.md). One module per
// agent, loaded by URL into the hook program:
// - `moment` and `format` run in the main thread, so a safe answer can still
//   be written when the worker is stopped;
// - `run` does the guard's work in the worker.
import type { Answer, Moment } from './failclosed.ts'

export interface Adapter {
  /** The answers this agent can be given, per moment it is asked at. A moment
   *  missing here is never handled; every one present expresses its
   *  fail-closed answer (contracts/adapters.md, T015). */
  expresses: Partial<Record<Moment, readonly Answer['kind'][]>>
  /** When the agent asked: by `event`, the event's name as the installed hook
   *  passes it on its command line, or read from the payload when the hook
   *  passes none. Throws on an event or a payload it does not know. */
  moment(payload: unknown, event?: string): Moment
  /** The answer in the agent's own output format (printed as JSON). Throws on
   *  an answer it cannot express, rather than writing something else. */
  format(answer: Answer, payload: unknown, event?: string): unknown
  /** The guard's answer for this payload. */
  run(payload: unknown, event?: string): Promise<Answer>
}
