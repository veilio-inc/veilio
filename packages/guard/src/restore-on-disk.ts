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
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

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

/** Per file: its bytes before the tool (base64; null when it did not exist),
 *  and the text on disk when the tool ran - the masked text, when it was masked. */
export type Stash = Map<string, { original: string | null; baseline: string | null }>
/** Where a stash is kept, and the process that owns it: the agent's own
 *  process, the parent of each hook program (process.ppid by default). */
type Where = { dir: string; key: string; owner?: number }
/** Masks a file's text for the tool, or says why it may not be edited. */
export type Mask = (path: string, text: string) => Promise<{ text: string } | { deny: string }>

const stashFile = (where: Where) => join(where.dir, `${where.key}.json`)
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Writes whole or not at all: a hook killed mid-write leaves the old file,
 *  never a truncated one (code review). The file keeps its mode. */
async function writeWhole(path: string, data: string | Buffer): Promise<void> {
  const mode = await stat(path)
    .then((st) => st.mode & 0o7777)
    .catch(() => null)
  const temp = join(dirname(path), `.${randomBytes(6).toString('hex')}.veilio-tmp`)
  await writeFile(temp, data, { flag: 'wx', mode: mode ?? 0o644 })
  if (mode !== null) await chmod(temp, mode)
  await rename(temp, path)
}

/** Keeps what each file holds before the tool. A file that is not valid UTF-8
 *  is refused (its bytes would not survive a restore). With `mask`, each
 *  existing file is written masked for the tool, and that is its baseline.
 *  With `where`, the stash is kept for the event after the tool (a separate
 *  process): written whole, mode 0600, before any file is masked. */
export async function stashBefore(
  paths: readonly string[],
  where?: Where,
  mask?: Mask
): Promise<Stash> {
  const stash: Stash = new Map()
  const texts = new Map<string, string>()
  for (const path of paths) {
    const bytes = await readFile(path).catch(() => null)
    if (bytes === null) {
      stash.set(path, { original: null, baseline: null })
      continue
    }
    let text: string
    try {
      text = utf8.decode(bytes)
    } catch {
      throw new Error(`${path} is not UTF-8 text, so an edit to it cannot be restored safely`)
    }
    texts.set(path, text)
    stash.set(path, { original: bytes.toString('base64'), baseline: text })
  }
  if (mask)
    for (const [path, text] of texts) {
      const masked = await mask(path, text)
      if ('deny' in masked) throw new Error(masked.deny)
      stash.get(path)!.baseline = masked.text
    }
  if (where) {
    await mkdir(where.dir, { recursive: true, mode: 0o700 })
    const temp = join(where.dir, `.${where.key}.${randomBytes(6).toString('hex')}.tmp`)
    await writeFile(
      temp,
      JSON.stringify({ owner: where.owner ?? process.ppid, entries: [...stash] }),
      {
        mode: 0o600,
        flag: 'wx',
      }
    )
    await rename(temp, stashFile(where))
  }
  // Only once the originals are kept: the files the tool will edit, masked.
  if (mask)
    for (const [path, text] of texts) {
      const baseline = stash.get(path)!.baseline!
      if (baseline !== text) await writeWhole(path, baseline)
    }
  return stash
}

/** The stash kept before the tool. It stays until dropped, so a restore cut
 *  short (a throw, the deadline) can be finished at the turn's end. */
export async function readStash(where: Where): Promise<Stash | null> {
  let text: string
  try {
    text = await readFile(stashFile(where), 'utf8')
  } catch {
    return null
  }
  try {
    const entries = (JSON.parse(text) as { entries?: unknown } | null)?.entries
    const ok = (v: unknown) => typeof v === 'string' || v === null
    if (
      !Array.isArray(entries) ||
      !entries.every(
        (e) =>
          Array.isArray(e) &&
          typeof e[0] === 'string' &&
          e[1] !== null &&
          typeof e[1] === 'object' &&
          ok((e[1] as Record<string, unknown>).original) &&
          ok((e[1] as Record<string, unknown>).baseline)
      )
    )
      return null
    return new Map(entries as [string, { original: string | null; baseline: string | null }][])
  } catch {
    return null
  }
}

/** The process that made a stash; null when it cannot be read. */
export async function stashOwner(where: Where): Promise<number | null> {
  try {
    const owner = (JSON.parse(await readFile(stashFile(where), 'utf8')) as { owner?: unknown })
      .owner
    return typeof owner === 'number' && Number.isInteger(owner) && owner > 0 ? owner : null
  } catch {
    return null
  }
}

/** Whether a process is still running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string }).code === 'EPERM'
  }
}

/** Removes a stash once its files are restored. */
export async function dropStash(where: Where): Promise<void> {
  await rm(stashFile(where), { force: true })
}

/** The keys of the stashes kept in `dir`: tools whose files were masked and
 *  not restored yet. */
export async function stashKeys(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  return names.filter((n) => n.endsWith('.json') && !n.startsWith('.')).map((n) => n.slice(0, -5))
}

/** The strict restore of a written file's text: the restored text, or why
 *  not. `baseline` is what was on disk when the tool ran. */
export type Check = (
  path: string,
  text: string,
  baseline: string
) => Promise<{ text: string } | { deny: string }>

/** Restores the files of one tool call, all or nothing. A file the tool wrote
 *  is restored; a masked file it left alone gets its original bytes back; a
 *  file it removed stays removed. If any restore refuses, every file is put
 *  back to its bytes from before the tool - a rename's source too - and a
 *  file it created is removed. */
export async function restoreOnDisk(
  before: Stash,
  check: Check,
  // false, for a sweep after the fact: a file that changed and cannot be
  // restored is left as it is - it may hold the user's own edits since - and
  // nothing is reverted or removed (code review).
  { revert = true }: { revert?: boolean } = {}
): Promise<{ restored: string[]; putBack: { path: string; reason: string }[] }> {
  const writes: [string, string][] = []
  const refused: { path: string; reason: string }[] = []
  for (const [path, { original, baseline }] of before) {
    const now = await readFile(path, 'utf8').catch(() => null)
    if (now === null) continue
    const originalText = original === null ? null : Buffer.from(original, 'base64').toString('utf8')
    if (now === baseline) {
      // Untouched by the tool: what it held before, unmasked.
      if (baseline !== originalText && original !== null) writes.push([path, originalText!])
      continue
    }
    const r = await check(path, now, baseline ?? '')
    if ('deny' in r) refused.push({ path, reason: r.deny })
    else if (r.text !== now) writes.push([path, r.text])
  }
  if (refused.length && revert) {
    for (const [path, { original }] of before) {
      if (original === null) await rm(path, { force: true })
      else {
        const bytes = Buffer.from(original, 'base64')
        const now = await readFile(path).catch(() => null)
        if (now === null || !now.equals(bytes)) await writeWhole(path, bytes)
      }
    }
    return { restored: [], putBack: refused }
  }
  for (const [path, text] of writes) await writeWhole(path, text)
  return { restored: writes.map(([path]) => path), putBack: refused }
}

/** Restores the stashes in `dir` whose owner `owns` accepts, never reverting
 *  (see restoreOnDisk). A stash is dropped once all its files are done, or
 *  when it names a file outside the project; one with files left is kept, so
 *  their originals stay. `temps`: leftovers of a stash write that was cut
 *  short, removed when no tool of the owner can be running. */
export async function sweepStashes(
  dir: string,
  check: Check,
  owns: (owner: number | null) => boolean,
  inProject: (before: Stash) => boolean,
  { temps = false }: { temps?: boolean } = {}
): Promise<{ left: string[] }> {
  const left: string[] = []
  for (const key of await stashKeys(dir)) {
    const where = { dir, key }
    if (!owns(await stashOwner(where))) continue
    const before = await readStash(where)
    if (!before) continue
    if (!inProject(before)) {
      await dropStash(where)
      continue
    }
    const r = await restoreOnDisk(before, check, { revert: false })
    if (r.putBack.length === 0) await dropStash(where)
    else left.push(...r.putBack.map((x) => x.path))
  }
  if (temps)
    for (const name of await readdir(dir).catch(() => [] as string[]))
      if (name.startsWith('.') && name.endsWith('.tmp')) await rm(join(dir, name), { force: true })
  await rmdir(dir).catch(() => undefined) // only when empty
  return { left }
}
