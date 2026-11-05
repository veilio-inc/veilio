// Placeholder-named links (spec 069 research R13).
//
// On Copilot the guard cannot put a real name into a tool's arguments: they
// are written back into the conversation history (R11). A file whose name is
// masked could not be opened, run or edited. So, before the tool runs, each
// masked segment of a path gets a link under its placeholder name, beside the
// real file or folder, pointing at it; the tool works on the placeholder path
// and the real name never enters its arguments. The links made are recorded
// outside the project (under ~/.veilio/stash), one file each, so that parallel
// hooks never lose one, and are removed only while still links to their
// recorded target.
import { randomBytes, createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const PLACEHOLDER = /__[A-Z][A-Z0-9_]*__\d+/

/** One link: where it is, and the name it points at (beside it). */
export type Link = { owner: number; link: string; target: string }

const entryFile = (dir: string, link: string) =>
  join(dir, `${createHash('sha256').update(link).digest('hex').slice(0, 24)}.json`)

async function record(dir: string, entry: Link): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`)
  await writeFile(temp, JSON.stringify(entry), { mode: 0o600, flag: 'wx' })
  await rename(temp, entryFile(dir, entry.link))
}

/** The links recorded in `dir`. */
export async function readLinks(dir: string): Promise<Link[]> {
  const out: Link[] = []
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue
    try {
      const e = JSON.parse(await readFile(join(dir, name), 'utf8')) as Partial<Link>
      if (
        typeof e.owner === 'number' &&
        typeof e.link === 'string' &&
        typeof e.target === 'string' &&
        !e.target.includes('/')
      )
        out.push(e as Link)
    } catch {
      // An entry that cannot be read names no link to remove.
    }
  }
  return out
}

/**
 * Links every placeholder segment of `words` (paths, as a tool's arguments
 * hold them) beside each project entry with that segment's real name. A
 * segment's real name comes from `restore`, which returns null for one the
 * map does not know. Refused: an unknown placeholder, a name no tracked file
 * or folder has, a target outside the project, anything already under the
 * placeholder name that is not this same link.
 */
export async function linkPlaceholders(
  words: readonly string[],
  o: {
    root: string
    files: readonly string[]
    restore: (segment: string) => string | null
    dir: string
    owner?: number
  }
): Promise<{ ok: true } | { deny: string }> {
  const realRoot = await realpath(o.root).catch(() => o.root)
  const segments = new Map<string, string>()
  for (const word of words)
    for (const seg of word.split('/'))
      if (PLACEHOLDER.test(seg) && !segments.has(seg)) {
        const real = o.restore(seg)
        if (real === null || real === seg || real.includes('/'))
          return { deny: `${seg} is not a name Veilio can put back` }
        segments.set(seg, real)
      }
  for (const [seg, real] of segments) {
    // Every folder that holds an entry under the real name.
    const dirs = new Set<string>()
    for (const file of o.files) {
      const parts = file.split('/')
      parts.forEach((part, i) => part === real && dirs.add(parts.slice(0, i).join('/')))
    }
    if (dirs.size === 0) return { deny: `no file or folder in the project is named ${seg}` }
    // shortcut: a name held by many entries is refused, not linked everywhere; raise if real projects hit it.
    if (dirs.size > 50) return { deny: `too many files in the project are named ${seg}` }
    for (const d of dirs) {
      const link = join(o.root, d, seg)
      const target = join(o.root, d, real)
      const r = relative(realRoot, await realpath(target).catch(() => '/'))
      if (r === '' || r.startsWith('..') || isAbsolute(r))
        return { deny: `${seg} leads outside the project` }
      const there = await lstat(link).catch(() => null)
      if (there) {
        if (there.isSymbolicLink() && (await readlink(link)) === real) continue
        return { deny: `something already exists under the name ${seg}, so it is not linked` }
      }
      // Recorded first: a link made is never one nobody knows of.
      await record(o.dir, { owner: o.owner ?? process.ppid, link, target: real })
      await symlink(real, link)
    }
  }
  return { ok: true }
}

/** A link a tool replaced with a file of its own (it wrote a new file and
 *  renamed it over the link): its content goes onto the real file, and the
 *  link comes back, so the restore after the tool acts on the real file. */
export async function relinkReplaced(dir: string): Promise<void> {
  for (const e of await readLinks(dir)) {
    const st = await lstat(e.link).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile()) continue
    const target = join(dirname(e.link), e.target)
    await writeFile(target, await readFile(e.link))
    await rm(e.link)
    await symlink(e.target, e.link)
  }
}

/** Removes the links of `dir` whose owner `owns` accepts, each only while it
 *  is still a link to its recorded target; anything else there is left. */
export async function removeLinks(dir: string, owns: (owner: number) => boolean): Promise<void> {
  for (const e of await readLinks(dir)) {
    if (!owns(e.owner)) continue
    const st = await lstat(e.link).catch(() => null)
    if (st?.isSymbolicLink() && (await readlink(e.link)) === e.target) await rm(e.link)
    await rm(entryFile(dir, e.link), { force: true })
  }
  await rmdir(dir).catch(() => undefined) // only when empty
}

/** The links of `dir`, as absolute link path → absolute real path. */
export async function linkMap(dir: string): Promise<Map<string, string>> {
  return new Map(
    (await readLinks(dir)).map((e) => [resolve(e.link), join(dirname(e.link), e.target)])
  )
}
