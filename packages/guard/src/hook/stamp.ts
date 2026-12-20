// What a saved project index is tied to (spec 069 R2): the engine and guard
// builds, and the content hash. Shared by every adapter and by `guard install`,
// which builds the index the hook programs then take over - so all of them
// must stamp it the same way.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

export const hash = (text: string): string => createHash('sha256').update(text).digest('base64')

const versionAt = (path: string): string => {
  try {
    return String((JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version)
  } catch {
    return 'unknown'
  }
}

/** The engine and guard builds: an index saved by another is not used. */
export const STAMP: string = (() => {
  const guard = versionAt(new URL('../../package.json', import.meta.url).pathname)
  let engine = 'unknown'
  try {
    const main = createRequire(import.meta.url).resolve('@veilio-inc/engine')
    engine = versionAt(join(dirname(main), '..', 'package.json'))
  } catch {
    // unknown: an index is still tied to it
  }
  return `engine ${engine} / guard ${guard}`
})()
