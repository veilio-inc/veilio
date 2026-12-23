// The rows of baseline-corpus.ts whose answer may differ from the published
// 1.19.3 (baseline-1.19.3.json), one entry per row and option set, each with
// the fix that changes it. Written row by row, never as a pattern: a
// difference nobody listed must fail the test.
import type { AnonymizeOptions } from '../../src/types.js'

export const REASONS = [
  'provider-format',
  'credential-context',
  'credential-name-language',
  'multi-line-credential',
  'login-command',
  'ordinary-word',
] as const

export interface BaselineException {
  row: string
  options: AnonymizeOptions
  reason: (typeof REASONS)[number]
  why: string
}

export const EXCEPTIONS: BaselineException[] = []

/** Tracked files of this repository that hold more redaction tokens than the
 *  published 1.19.3 left in them (baseline-1.19.3.repo.json), or fewer (a
 *  negative count), by path: how many, and the fix that changes them. Fewer,
 *  2026-12-23: text beside an ordinary word (`keyword`, `passed`)
 *  was redacted; no value that is now restorable mixes letters and digits
 *  over 7 characters, as a secret does. */
export const REPOSITORY_EXCEPTIONS: Record<
  string,
  { more: number; reason: (typeof REASONS)[number] }
> = {
  'ROADMAP.md': { more: -1, reason: 'ordinary-word' },
  'packages/engine/src/imports.ts': { more: -1, reason: 'ordinary-word' },
  'packages/engine/src/languages.ts': { more: -54, reason: 'ordinary-word' },
  'packages/engine/tests/credential-values.test.ts': { more: -8, reason: 'ordinary-word' },
  'packages/engine/tests/secrets.test.ts': { more: -1, reason: 'ordinary-word' },
  'plugins/veilio-guard/vendor/engine/imports.js': { more: -1, reason: 'ordinary-word' },
  'plugins/veilio-guard/vendor/engine/languages.js': { more: -54, reason: 'ordinary-word' },
  'src/global.css': { more: -9, reason: 'ordinary-word' },
}
