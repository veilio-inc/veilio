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
import { constants } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  link,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { REDACTION_TOKENS } from './engine.ts'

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
 *  the text on disk when the tool ran - the masked text, when it was masked -
 *  and its mode, for a file the tool deleted (absent in an older stash). */
export type Stash = Map<string, { original: string | null; baseline: string | null; mode?: number }>
/** Where a stash is kept, and the process that owns it: the agent's own
 *  process, the parent of each hook program (process.ppid by default). */
type Where = { dir: string; key: string; owner?: number; session?: string }
/** Masks a file's text for the tool, or says why it may not be edited. */
export type Mask = (path: string, text: string) => Promise<{ text: string } | { deny: string }>

const stashFile = (where: Where) => join(where.dir, `${where.key}.json`)
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Writes whole or not at all: a hook killed mid-write leaves the old file,
 *  never a truncated one (code review). The file keeps its mode; a missing
 *  one gets `missingMode` when it is known. */
async function writeWhole(
  path: string,
  data: string | Buffer,
  missingMode?: number
): Promise<void> {
  // A symlink stays a symlink: its target is what is written.
  const target = await realpath(path).catch(() => path)
  const st = await lstat(target).catch(() => null)
  // A file with other hard links is written in place, or they would part.
  if (st && st.nlink > 1) return writeFile(target, data)
  const mode = st ? st.mode & 0o7777 : (missingMode ?? null)
  const temp = join(dirname(target), `.veilio-tmp-${randomBytes(6).toString('hex')}`)
  try {
    await writeFile(temp, data, { flag: 'wx', mode: mode ?? 0o644 })
    if (mode !== null) await chmod(temp, mode)
    await rename(temp, target)
  } catch (err) {
    await rm(temp, { force: true })
    throw err
  }
}

/** A stash file, written whole. `fresh`: only when none is there, so of two
 *  identical calls at once only one keeps a stash (code review of T022u). */
async function writeStashFile(
  where: Where,
  meta: { owner: number; session: string | null },
  stash: Stash,
  fresh = false
): Promise<void> {
  await mkdir(where.dir, { recursive: true, mode: 0o700 })
  const temp = join(where.dir, `.${where.key}.${randomBytes(6).toString('hex')}.tmp`)
  await writeFile(temp, JSON.stringify({ ...meta, entries: [...stash] }), {
    mode: 0o600,
    flag: 'wx',
  })
  if (!fresh) return rename(temp, stashFile(where))
  // A link, not 'wx' on the stash itself: the stash appears whole or not at all.
  try {
    await link(temp, stashFile(where))
  } catch (err) {
    if ((err as { code?: string }).code === 'EEXIST') throw new Error(PENDING, { cause: err })
    throw err
  } finally {
    await rm(temp, { force: true })
  }
}

const PENDING = 'the same edit is still pending; try again once it is done'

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
  // A stash under this key is a call still pending: an identical one waits.
  if (
    where &&
    (await readFile(stashFile(where)).then(
      () => true,
      () => false
    ))
  )
    throw new Error(PENDING)
  const stash: Stash = new Map()
  const texts = new Map<string, string>()
  for (const path of paths) {
    // Only a missing file is one to create: any other read error refuses the
    // call, as a refused restore removes a file recorded as missing.
    const bytes = await readFile(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw new Error(`${path} cannot be read (${e.code ?? e.message}), so it is not edited`)
    })
    if (bytes === null) {
      stash.set(path, { original: null, baseline: null })
      continue
    }
    // A file made read-only is not one to write placeholders into.
    if (
      !(await access(path, constants.W_OK).then(
        () => true,
        () => false
      ))
    )
      throw new Error(`${path} is read-only, so it is not edited`)
    let text: string
    try {
      text = utf8.decode(bytes)
    } catch {
      throw new Error(`${path} is not UTF-8 text, so an edit to it cannot be restored safely`)
    }
    texts.set(path, text)
    const mode = (await stat(path)).mode & 0o777
    stash.set(path, { original: bytes.toString('base64'), baseline: text, mode })
  }
  if (mask)
    for (const [path, text] of texts) {
      const masked = await mask(path, text)
      if ('deny' in masked) throw new Error(masked.deny)
      stash.get(path)!.baseline = masked.text
    }
  if (where)
    await writeStashFile(
      where,
      { owner: where.owner ?? process.ppid, session: where.session ?? null },
      stash,
      true
    )
  // Only once the originals are kept: the files the tool will edit, masked.
  // Cut short, this call undoes exactly what it did, and nothing else.
  const done: string[] = []
  try {
    if (mask)
      for (const [path, text] of texts) {
        const baseline = stash.get(path)!.baseline!
        if (baseline !== text) await writeWhole(path, baseline)
        done.push(path)
      }
  } catch (err) {
    for (const path of done) await writeWhole(path, texts.get(path)!).catch(() => undefined)
    if (where) await rm(stashFile(where), { force: true })
    throw err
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
    // Permission bits only: a stash never makes a file setuid.
    const modeOk = (v: unknown) =>
      v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0o777)
    if (
      !Array.isArray(entries) ||
      !entries.every(
        (e) =>
          Array.isArray(e) &&
          typeof e[0] === 'string' &&
          e[1] !== null &&
          typeof e[1] === 'object' &&
          ok((e[1] as Record<string, unknown>).original) &&
          ok((e[1] as Record<string, unknown>).baseline) &&
          modeOk((e[1] as Record<string, unknown>).mode)
      )
    )
      return null
    return new Map(entries as [string, { original: string | null; baseline: string | null }][])
  } catch {
    return null
  }
}

/** The process that made a stash, and the session it was made in; null
 *  when they cannot be read. */
export async function stashMeta(
  where: Where
): Promise<{ owner: number; session: string | null } | null> {
  try {
    const { owner, session } = JSON.parse(await readFile(stashFile(where), 'utf8')) as {
      owner?: unknown
      session?: unknown
    }
    if (typeof owner !== 'number' || !Number.isInteger(owner) || owner <= 0) return null
    return { owner, session: typeof session === 'string' ? session : null }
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
 *  not. `original` is the file's text from before the guard masked it for
 *  the tool ('' for a file the tool created): placeholder-like or redaction
 *  text already in it is the file's own. */
export type Check = (
  path: string,
  text: string,
  original: string
) => Promise<{ text: string } | { deny: string }>

// Whether a line holds a redaction token, of every form the engine and the
// guard write (__REDACTED_CREDENTIAL_1__, __REDACTED_IBAN__): one source.
const HOLDS_TOKEN = new RegExp(REDACTION_TOKENS.source)

/**
 * A file's own redactions put back, line by line, never by guessing what a
 * token stood for (phase-end review). Masking for the edit changes only what
 * is inside lines, so `original` and `baseline` (the masked text the tool
 * started from) line up; each line of `now` that holds a redaction token must
 * equal masked lines that all came from one original line, which it becomes.
 * A line the model edited, one that cannot be told apart from another, or a
 * file whose masking changed its line count refuses. Lines with no token are
 * left for the placeholder restore.
 */
export function restoreRedactionLines(
  now: string,
  original: string,
  baseline: string
): { text: string } | { deny: string } {
  const lines = now.split('\n')
  if (!lines.some((l) => HOLDS_TOKEN.test(l))) return { text: now }
  const o = original.split('\n')
  const b = baseline.split('\n')
  if (o.length !== b.length)
    return {
      deny: 'masking it changed its line count, so a line holding a credential cannot be restored; ask the user',
    }
  const from = new Map<string, Set<string>>()
  b.forEach((line, i) => {
    if (!from.has(line)) from.set(line, new Set())
    from.get(line)!.add(o[i]!)
  })
  for (let i = 0; i < lines.length; i++) {
    if (!HOLDS_TOKEN.test(lines[i]!)) continue
    const originals = from.get(lines[i]!)
    if (!originals)
      return { deny: 'an edit to a line holding a credential cannot be restored; ask the user' }
    if (originals.size > 1)
      return {
        deny: 'a line holding a credential cannot be told apart from another; ask the user',
      }
    lines[i] = [...originals][0]!
  }
  return { text: lines.join('\n') }
}

/** What a file the tool wrote holds, restored: its own redactions line by
 *  line, then the placeholders through `check`. */
export async function restoreText(
  path: string,
  now: string,
  entry: { original: string | null; baseline: string | null },
  check: Check
): Promise<{ text: string } | { deny: string }> {
  const originalText =
    entry.original === null ? '' : Buffer.from(entry.original, 'base64').toString('utf8')
  const lines = restoreRedactionLines(now, originalText, entry.baseline ?? '')
  if ('deny' in lines) return lines
  return check(path, lines.text, originalText)
}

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
    const r = await restoreText(path, now, { original, baseline }, check)
    if ('deny' in r) refused.push({ path, reason: r.deny })
    else if (r.text !== now) writes.push([path, r.text])
  }
  if (refused.length && revert) {
    // Each file on its own: one that cannot be put back does not stop the
    // rest, and the call then fails, so the caller keeps the stash.
    let failed = false
    for (const [path, { original, mode }] of before) {
      try {
        if (original === null) await rm(path, { force: true })
        else {
          const bytes = Buffer.from(original, 'base64')
          const now = await readFile(path).catch(() => null)
          if (now === null || !now.equals(bytes)) await writeWhole(path, bytes, mode)
        }
      } catch {
        failed = true
      }
    }
    if (failed) throw new Error('a file could not be put back as it was')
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
  // The check for a stash made in `session` (that session's own state).
  checkFor: (session: string | null) => Check,
  owns: (owner: number | null) => boolean,
  inProject: (before: Stash) => Promise<boolean>,
  { temps = false }: { temps?: boolean } = {}
): Promise<{ left: string[] }> {
  const left: string[] = []
  for (const key of await stashKeys(dir)) {
    const where = { dir, key }
    const meta = await stashMeta(where)
    if (!meta || !owns(meta.owner)) continue
    const before = await readStash(where)
    if (!before) continue
    if (!(await inProject(before))) {
      await dropStash(where)
      continue
    }
    const r = await restoreOnDisk(before, checkFor(meta.session), { revert: false })
    if (r.putBack.length === 0) {
      await dropStash(where)
      continue
    }
    // Only the files left stay in the stash: one restored now is never
    // checked again, whatever the user writes into it later (code review).
    const refused = new Set(r.putBack.map((x) => x.path))
    await writeStashFile(where, meta, new Map([...before].filter(([path]) => refused.has(path))))
    left.push(...refused)
  }
  if (temps)
    for (const name of await readdir(dir).catch(() => [] as string[]))
      if (name.startsWith('.') && name.endsWith('.tmp')) await rm(join(dir, name), { force: true })
  await rmdir(dir).catch(() => undefined) // only when empty
  return { left }
}
