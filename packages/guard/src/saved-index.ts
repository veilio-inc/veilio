// The project index, saved to .veilio/index.json for the hook programs that
// start anew per event (spec 069 R2, decided 2026-11-04). Not one of the files
// the Claude Code plugin loads: it keeps its index in memory.
//
// The file is a claim about the map: "these files' names are saved there". So
// it records every identifier the map held when it was written, and is used
// only while the map still holds each one, under any placeholder. It never
// carries a state - complete, pending, exemptible are worked out from the live
// listing on every load - and never any file text: content fingerprints and
// names only, the names .veilio/map.json already holds on the same machine.
import type { IndexSnapshot } from './index.ts'

const VERSION = 1

type Stamps = { stamp: string; rules: string }

export function encodeSavedIndex(
  snapshot: IndexSnapshot,
  opts: Stamps & { identifiers: readonly string[] }
): string {
  return JSON.stringify({
    version: VERSION,
    stamp: opts.stamp,
    rules: opts.rules,
    identifiers: [...new Set(opts.identifiers)].sort(),
    files: snapshot.files,
    declared: snapshot.declared,
    imported: snapshot.imported,
    languages: snapshot.languages,
  })
}

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

const isStringRecord = (v: unknown, values: (x: unknown) => boolean): boolean =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.values(v as Record<string, unknown>).every(values)

/** The saved index, or null when it is not one this build may use: malformed,
 *  another format, engine or guard build, other rules, or a map that no longer
 *  holds a name it recorded. Null is always safe: the index is cold. */
export function decodeSavedIndex(
  text: string,
  expected: Stamps,
  mapIdentifiers: ReadonlySet<string>
): IndexSnapshot | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (r.version !== VERSION || r.stamp !== expected.stamp || r.rules !== expected.rules) return null
  if (
    !isStrings(r.identifiers) ||
    !isStringRecord(r.files, (x) => typeof x === 'string') ||
    !isStrings(r.declared) ||
    !isStringRecord(r.imported, isStrings) ||
    !isStrings(r.languages)
  )
    return null
  for (const name of r.identifiers) if (!mapIdentifiers.has(name)) return null
  return {
    files: { ...(r.files as Record<string, string>) },
    declared: [...r.declared],
    imported: Object.fromEntries(
      Object.entries(r.imported as Record<string, string[]>).map(([l, n]) => [l, [...n]])
    ),
    languages: [...r.languages],
  }
}
