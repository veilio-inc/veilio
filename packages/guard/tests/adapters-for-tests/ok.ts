export { format, moment } from './base.ts'
import type { Answer } from '../../src/hook/failclosed.ts'

export async function run(payload: unknown): Promise<Answer> {
  return { kind: 'replace-result', text: `masked:${(payload as { n: number }).n}` }
}
