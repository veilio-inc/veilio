// Real names restored on disk, after the tool (spec 069 research R11).
//
// On an agent that writes rewritten arguments back into its conversation
// history (Copilot: live/copilot.md row 6), the guard never restores names
// through the arguments - the model would read them in its next request. The
// tool writes with placeholders; before it runs, the guard keeps what each
// file it will write held; after it, each written file is restored with the
// strict restore an edit has, and put back as it was when that refuses.
// Between the write and the restore the file holds placeholders on disk for
// one hook call; the coverage statement says so.
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

const HEADER = /^\s*\*\*\* (?:Add File|Update File|Delete File|Move to): *(\S.*?)\s*$/
// A line that mentions a header keyword at all: each one must parse as a header.
const HEADER_LIKE = /^\s*\*{3}\s*(?:Add|Update|Delete)\s*File\b|^\s*\*{3}\s*Move\s*to\b/i
// Tools that read only: nothing to restore after them.
const READ_ONLY = new Set(['view', 'rg', 'glob', 'grep'])

/** The files a tool call writes, absolute; [] for a tool that writes none;
 *  null when they cannot be named (a shell command, an unknown tool, a call
 *  whose arguments are not of the expected shape). */
export function writtenPaths(tool: string, args: unknown, cwd: string): string[] | null {
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(cwd, p))
  if (READ_ONLY.has(tool)) return []
  if (tool === 'apply_patch') {
    if (typeof args !== 'string') return null
    // A header the patch tool may read that this does not would be a write
    // nobody restores: any header-like line that does not parse - the paths
    // are unknown, and the call is refused (security review).
    const paths = new Set<string>()
    for (const line of args.split('\n')) {
      if (!HEADER_LIKE.test(line)) continue
      const m = HEADER.exec(line)
      if (!m) return null
      paths.add(abs(m[1]!))
    }
    return [...paths]
  }
  if (tool === 'edit' || tool === 'create') {
    const path = (args as { path?: unknown } | null)?.path
    return typeof path === 'string' && path !== '' ? [abs(path)] : null
  }
  return null
}

/** What each file held before the tool: its text, or null when it did not exist. */
export type Stash = Map<string, string | null>
type Where = { dir: string; key: string }

const stashFile = (where: Where) => join(where.dir, `${where.key}.json`)

/** Reads what the files hold now. With `where`, keeps it for the event after
 *  the tool (a separate process): written whole, mode 0600. */
export async function stashBefore(paths: readonly string[], where?: Where): Promise<Stash> {
  const before: Stash = new Map()
  for (const path of paths) before.set(path, await readFile(path, 'utf8').catch(() => null))
  if (where) {
    await mkdir(where.dir, { recursive: true, mode: 0o700 })
    const temp = join(where.dir, `.${where.key}.${randomBytes(6).toString('hex')}.tmp`)
    await writeFile(temp, JSON.stringify([...before]), { mode: 0o600, flag: 'wx' })
    await rename(temp, stashFile(where))
  }
  return before
}

/** The stash kept before the tool, once: it is removed as it is read. */
export async function takeStash(where: Where): Promise<Stash | null> {
  let text: string
  try {
    text = await readFile(stashFile(where), 'utf8')
  } catch {
    return null
  }
  await rm(stashFile(where), { force: true })
  try {
    const entries = JSON.parse(text) as unknown
    if (
      !Array.isArray(entries) ||
      !entries.every(
        (e) =>
          Array.isArray(e) &&
          typeof e[0] === 'string' &&
          (typeof e[1] === 'string' || e[1] === null)
      )
    )
      return null
    return new Map(entries as [string, string | null][])
  } catch {
    return null
  }
}

/** The strict restore of a written file's text: the restored text, or why not. */
export type Check = (path: string, text: string) => Promise<{ text: string } | { deny: string }>

/** Restores each file the tool changed. A file whose restore refuses is put
 *  back as it was (removed, if the tool created it). A file the tool did not
 *  change, or removed, is left as it is. */
export async function restoreOnDisk(
  before: Stash,
  check: Check
): Promise<{ restored: string[]; putBack: { path: string; reason: string }[] }> {
  const restored: string[] = []
  const putBack: { path: string; reason: string }[] = []
  for (const [path, was] of before) {
    const now = await readFile(path, 'utf8').catch(() => null)
    if (now === null || now === was) continue
    const r = await check(path, now)
    if ('deny' in r) {
      if (was === null) await rm(path, { force: true })
      else await writeFile(path, was)
      putBack.push({ path, reason: r.deny })
    } else if (r.text !== now) {
      await writeFile(path, r.text)
      restored.push(path)
    }
  }
  return { restored, putBack }
}
