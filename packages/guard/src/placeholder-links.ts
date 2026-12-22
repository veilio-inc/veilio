// Placeholder-named links (spec 069 research R13).
//
// On Copilot the guard cannot put a real name into a tool's arguments: they
// are written back into the conversation history (R11). A file whose name is
// masked could not be opened, run or edited. So, once every other check has
// passed, each masked segment of a path the tool names gets a link under its
// placeholder name, in the folder that path leads through, pointing at the
// real entry beside it; the tool works on the placeholder path and the real
// name never enters its arguments. The links made are recorded outside the
// project (under ~/.veilio/stash), one file each, so that parallel hooks never
// lose one; they are kept out of git while they exist (a marked block in
// .git/info/exclude) and are removed only while still links to their target.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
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
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

import { PLACEHOLDER } from './scrub.ts'
import { withLock } from './session-state.ts'
import { NOT_A_PATH, leadingCd, shellRefusal, shellWords, splitChain } from './shell.ts'
export { PLACEHOLDER }

// T022s: one shell allow-list, the core's (shell.ts), for both agents.
export { shellRefusal, splitChain }

/** Whether a patch deletes or renames a file by its placeholder name. */
export function patchMovesPlaceholder(patch: string): boolean {
  const headers = patch
    .split('\n')
    .filter((l) => /^\s*\*\*\* (Add|Update|Delete) File:|^\s*\*\*\* Move to:/.test(l))
  const moves = headers.some((h) => /Delete File:|Move to:/.test(h))
  return moves && headers.some((h) => PLACEHOLDER.test(h))
}

/** One link: where it is, the name it points at (beside it), who made it. */
export type Link = { owner: number; link: string; target: string }
/** A link to make: where, and the real name beside it. */
export type Plan = { link: string; target: string }

/** The real path of `path`; of a file not there yet, by its folder's. */
export const realOf = (path: string): Promise<string> =>
  realpath(path).catch(() =>
    realpath(dirname(path)).then(
      (d) => join(d, basename(path)),
      () => path
    )
  )

/** Whether `path` lies inside `realRoot` by its real path (an entry that does
 *  not exist yet is judged by its folder's). */
export async function insideProject(realRoot: string, path: string): Promise<boolean> {
  const real = await realOf(path)
  const r = relative(realRoot, real)
  return r !== '' && !r.startsWith('..') && !isAbsolute(r)
}

/**
 * Follows `word` (a path as the tool names it) from `cwd`, segment by
 * segment. A placeholder segment's real name comes from `restore` (null for
 * one the map does not know) and must exist in the folder reached so far; the
 * walk then goes on through the real entry. Returns the real path and the
 * links it needs - none is made here.
 */
export async function resolvePlaceholders(
  word: string,
  cwd: string,
  restore: (segment: string) => string | null,
  root?: string
): Promise<{ real: string; plan: Plan[] } | { deny: string }> {
  // T022R1: placeholders only in the project's own path are the root, which
  // the model is now shown as written; no link outside the project can stand
  // for it, so the refusal names it.
  const masked = root === undefined ? null : maskedRoot(word, root, restore)
  if (masked !== null) return { deny: maskedRootText(masked, root!) }
  let at = isAbsolute(word) ? '/' : cwd
  const plan: Plan[] = []
  for (const seg of word.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      at = dirname(at)
      continue
    }
    if (!PLACEHOLDER.test(seg)) {
      at = join(at, seg)
      continue
    }
    const real = restore(seg)
    if (real === null || real === seg || real.includes('/'))
      return { deny: `${seg} is not a name Veilio can put back` }
    if (!(await lstat(join(at, real)).catch(() => null)))
      return {
        // T022R3: a word with no folder, or a pattern, was not meant as a path.
        deny:
          !word.includes('/') || /[*?[]/.test(word)
            ? `${word} ${NOT_A_PATH}`
            : `nothing named ${seg} is in that folder`,
      }
    plan.push({ link: join(at, seg), target: real })
    at = join(at, real)
  }
  return { real: at, plan }
}

/** The leading part of an absolute `word` that is the project root (as
 *  written, or with or without macOS's /private) with a placeholder in place
 *  of some of its segments; null otherwise. */
function maskedRoot(
  word: string,
  root: string,
  restore: (segment: string) => string | null
): string | null {
  if (!isAbsolute(word) || !PLACEHOLDER.test(word)) return null
  const segs = word.split('/')
  for (const form of [root, root.replace(/^\/private(?=\/)/, ''), `/private${root}`]) {
    const want = form.split('/')
    if (segs.length < want.length) continue
    const head = segs.slice(0, want.length)
    if (!head.some((seg) => PLACEHOLDER.test(seg))) continue
    if (
      head.every((seg, i) => seg === want[i] || (PLACEHOLDER.test(seg) && restore(seg) === want[i]))
    )
      return head.join('/')
  }
  return null
}

/** T022R1, strings-draft #R1 (pending approval). */
export const maskedRootText = (masked: string, root: string) =>
  `${masked} is this project's own folder, which is ${root}. Name the file under ${root}, or by its path from there`

/** The folder, from the session's, that the shell reads `word` of `command`
 *  from (T022R2): a leading `cd D`'s, then a test runner's `--root D`,
 *  `--dir D` or `-C D` in the same command. The cd's own target is read from
 *  the session's folder. Where a link may go is still judged on the real path. */
export function wordDir(command: string, word: string): string {
  if (isAbsolute(word)) return ''
  const lead = leadingCd(command)
  if (lead && lead.dir === word) return ''
  const base = lead ? lead.dir : ''
  for (const part of splitChain(lead ? lead.rest : command) ?? []) {
    const words = shellWords(part) ?? []
    if (!words.some((w) => w.split(/[=:,]/).includes(word))) continue
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!
      const value = RUNNER_DIRS.has(w)
        ? words[i + 1]
        : /^--(root|dir)=/.test(w)
          ? w.slice(w.indexOf('=') + 1)
          : undefined
      if (value !== undefined) return join(base, value)
    }
    return base
  }
  return base
}
const RUNNER_DIRS = new Set(['--root', '--dir', '-C'])

const entryFile = (dir: string, link: string) =>
  join(dir, `${createHash('sha256').update(link).digest('hex').slice(0, 24)}.json`)

async function record(dir: string, entry: Link): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`)
  await writeFile(temp, JSON.stringify(entry), { mode: 0o600, flag: 'wx' })
  await rename(temp, entryFile(dir, entry.link))
}

/** The links recorded in `dir`; [] when there are none. */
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

const isOurLink = async (link: string, target: string) =>
  (await lstat(link).catch(() => null))?.isSymbolicLink() === true &&
  (await readlink(link).catch(() => null)) === target

/**
 * Makes the links of `plans`. Every one is checked first (a target inside the
 * project, nothing else under the placeholder name), so a refusal makes none.
 * A link already there to the same target is reused; one another hook made in
 * the same moment (EEXIST) too.
 */
export async function makeLinks(
  plans: readonly Plan[],
  o: { root: string; dir: string; owner?: number }
): Promise<{ made: Plan[] } | { deny: string }> {
  const realRoot = await realpath(o.root).catch(() => o.root)
  const todo: Plan[] = []
  for (const p of new Map(plans.map((p) => [p.link, p])).values()) {
    const name = basename(p.link)
    // A line break would end its line in .git/info/exclude (code review).
    if (/[\r\n]/.test(p.link)) return { deny: `${name} could not be linked` }
    if (!(await insideProject(realRoot, join(dirname(p.link), p.target))))
      return { deny: `${name} leads outside the project` }
    const there = await lstat(p.link).catch(() => null)
    if (!there) todo.push(p)
    else if (!(await isOurLink(p.link, p.target)))
      return { deny: `something already exists under the name ${name}, so it is not linked` }
  }
  const made: Plan[] = []
  for (const p of todo) {
    // Recorded first: a link made is never one nobody knows of.
    await record(o.dir, { owner: o.owner ?? process.ppid, link: p.link, target: p.target })
    try {
      await symlink(p.target, p.link)
      made.push(p)
    } catch (err) {
      if ((err as { code?: string }).code === 'EEXIST' && (await isOurLink(p.link, p.target)))
        continue
      await unmakeLinks(made, o)
      await rm(entryFile(o.dir, p.link), { force: true })
      return { deny: `${basename(p.link)} could not be linked` }
    }
  }
  if (made.length) await syncExclude(o.root, o.dir, await readLinks(o.dir))
  return { made }
}

/** Removes links this call made, for a call refused after they were made. */
export async function unmakeLinks(
  made: readonly Plan[],
  o: { root: string; dir: string }
): Promise<void> {
  for (const p of made) {
    if (await isOurLink(p.link, p.target)) await rm(p.link)
    await rm(entryFile(o.dir, p.link), { force: true })
  }
  if (made.length) await syncExclude(o.root, o.dir, await readLinks(o.dir))
}

/**
 * The session's links, written into .git/info/exclude inside a block of its
 * own, so `git status` lists none and `git add` refuses them; only that block
 * is ever touched, and it goes when the session has no link left.
 */
async function syncExclude(root: string, dir: string, links: readonly Link[]): Promise<void> {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel', '--git-path', 'info/exclude'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (git.status !== 0) return
  const [top, path] = git.stdout.trim().split('\n')
  if (!top || !path) return
  const file = isAbsolute(path) ? path : join(root, path)
  // Read, changed and written by the hooks of every session: under a lock.
  await withLock(file, async () => writeExclude(file, dir, links, top))
}

function writeExclude(file: string, dir: string, links: readonly Link[], top: string): void {
  const begin = `# veilio-guard links (session ${basename(dir)})`
  const end = `# end veilio-guard links (session ${basename(dir)})`
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    // No exclude file yet.
  }
  const start = text.indexOf(`${begin}\n`)
  if (start !== -1) {
    const stop = text.indexOf(`${end}\n`, start)
    if (stop === -1) return // a block someone edited: left as it is
    text = text.slice(0, start) + text.slice(stop + end.length + 1)
  }
  if (links.length) {
    // Each a gitignore pattern: its glob characters, a backslash and a
    // trailing space are escaped, so it names only this path.
    const lines = links.map(
      (l) =>
        `/${relative(top, l.link)
          .split('\\')
          .join('/')
          .replace(/[*?[\\]/g, '\\$&')
          .replace(/ $/, '\\ ')}`
    )
    text += `${text === '' || text.endsWith('\n') ? '' : '\n'}${begin}\n${lines.join('\n')}\n${end}\n`
  }
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(temp, text)
  renameSync(temp, file)
}

/** A link a tool replaced with a file of its own (it wrote a new file and
 *  renamed it over the link): that file's text goes onto the real file only
 *  through `check` (the strict restore), and the link comes back. Refused, the
 *  text is not written: the real file keeps what it held, and the restore
 *  after the tool puts it back. */
export async function relinkReplaced(
  links: readonly Link[],
  check: (link: string, text: string) => Promise<{ text: string } | { deny: string }>
): Promise<{ path: string; reason: string }[]> {
  const refused: { path: string; reason: string }[] = []
  for (const e of links) {
    const st = await lstat(e.link).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile()) continue
    const r = await check(e.link, await readFile(e.link, 'utf8'))
    if ('deny' in r) refused.push({ path: e.link, reason: r.deny })
    else await writeFile(join(dirname(e.link), e.target), r.text)
    await rm(e.link)
    await symlink(e.target, e.link)
  }
  return refused
}

/** Removes the links of `dir` whose owner `owns` accepts, each only while it
 *  is still a link to its recorded target; anything else there is left. */
export async function removeLinks(
  dir: string,
  owns: (owner: number) => boolean,
  root: string
): Promise<void> {
  const links = await readLinks(dir)
  if (!links.length) return
  for (const e of links) {
    if (!owns(e.owner)) continue
    if (await isOurLink(e.link, e.target)) await rm(e.link)
    await rm(entryFile(dir, e.link), { force: true })
  }
  await syncExclude(root, dir, await readLinks(dir))
  await rmdir(dir).catch(() => undefined) // only when empty
}

/** The links, as link path → real path. */
export const linkMap = (links: readonly Link[]): Map<string, string> =>
  new Map(links.map((e) => [e.link, join(dirname(e.link), e.target)]))
