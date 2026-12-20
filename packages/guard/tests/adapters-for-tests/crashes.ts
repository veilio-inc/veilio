export { format, moment } from './base.ts'

// The worker dies outright.
export async function run(): Promise<never> {
  process.exit(7)
}
