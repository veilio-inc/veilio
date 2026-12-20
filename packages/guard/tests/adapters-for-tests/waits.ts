export { format, moment } from './base.ts'
import type { Answer } from '../../src/hook/failclosed.ts'

// Work that waits (a file, a lock) past the deadline: the worker's own timer
// answers for it, before the main thread's.
export async function run(): Promise<Answer> {
  await new Promise((resolve) => setTimeout(resolve, 60_000))
  return { kind: 'allow' }
}
