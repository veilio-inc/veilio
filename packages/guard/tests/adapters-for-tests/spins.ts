export { format, moment } from './base.ts'
import type { Answer } from '../../src/hook/failclosed.ts'

// Synchronous work no timer in this thread can preempt (security review of 52fcb9c).
export async function run(): Promise<Answer> {
  for (;;) {
    /* spin */
  }
}
