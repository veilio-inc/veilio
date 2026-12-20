// Shared by the test adapters: a payload's `moment` field says when it is
// asked, and answers are written as {"answer": <the guard's answer>}.
import type { Answer, Moment } from '../../src/hook/failclosed.ts'

export const moment = (payload: unknown): Moment => (payload as { moment: Moment }).moment
export const format = (answer: Answer): unknown => ({ answer })
