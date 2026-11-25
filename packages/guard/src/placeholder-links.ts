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
export { PLACEHOLDER }

// The commands that may name a file by its placeholder (code review): test
// runners and read-only commands, as the start of every command in a chain.
const READS_OR_TESTS = [
  /^npx vitest\b/,
  /^npm (run )?test\b/,
  /^(pnpm|yarn)( run)? test\b/,
  /^python3? -m (unittest|pytest)\b/,
  /^pytest\b/,
  /^go test\b/,
  /^cargo test\b/,
  /^mvn( -\S+)* test\b/,
  /^ruby -Itest\b/,
  /^rake test\b/,
  /^(cat|head|tail|wc|ls|grep|rg|find)\b/,
  /^git (diff|status|log|show)\b/,
  /^node --test\b/,
]
// Flags of those commands that write a file or run a program (security
// review), and shell syntax the chain split below does not see: a newline,
// a lone &, a subshell, process substitution, a heredoc.
const UNSAFE_FLAGS =
  /\s-(fprint\w*|fls)\b|\s(--pre|--pre-glob|--search-zip|-z)\b|\s--(output|ext-diff|textconv)\b|^git\s+-c\b|\s-c\s/
const CONTROL = /\n|\r|(^|[^&])&([^&]|$)|[(){}]|<</
// Anything that could write, run code or rewrite the command line.
const WRITES_OR_RUNS =
  /[>`]|\$\(|\btee\b|(^|\s)(-i|--in-place)\b|\b(sed|awk|perl)\b|\bpython3?\s+-c\b|\bnode\s+-e\b|\s-(exec|execdir|delete|ok|okdir)\b/

/** A command's words as the shell passes them: quotes and backslashes
 *  removed, so a quoted flag is judged as the program will see it (security
 *  review). */
export function shellWords(command: string): string[] | null {
  const words: string[] = []
  let word = ''
  let started = false
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i]
      else word += c
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      started = true
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i]
      started = true
    } else if (/\s/.test(c)) {
      if (started) words.push(word)
      word = ''
      started = false
    } else {
      word += c
      started = true
    }
  }
  if (quote) return null // unbalanced: not a command to judge
  if (started) words.push(word)
  return words
}

/** Whether the shell would expand anything in the command: a glob character
 *  outside quotes, or a $ (a variable, ${...}, $'...') or a backtick outside
 *  single quotes. The word split above does not model these, so a flag or a
 *  raw-only path could appear only after expansion (security reviews). */
export function shellExpands(command: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === "'") {
      if (c === "'") quote = null
      continue
    }
    if (c === '$' || c === '`') return true
    if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '\\') i++
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '\\') i++
    else if (c === '*' || c === '?' || c === '[') return true
  }
  return false
}

/** The commands of a chain (&&, ||, ;, |), split outside quotes only, so
 *  `grep "a|b" f` is one command; null when a quote does not close. */
export function splitChain(command: string): string[] | null {
  const parts: string[] = []
  let part = ''
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"') {
        part += c + (command[++i] ?? '')
        continue
      }
      part += c
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '\\') {
      part += c + (command[++i] ?? '')
      continue
    } else if ((c === '&' || c === '|') && command[i + 1] === c) {
      parts.push(part)
      part = ''
      i++
      continue
    } else if (c === ';' || c === '|') {
      parts.push(part)
      part = ''
      continue
    }
    part += c
  }
  if (quote) return null
  parts.push(part)
  return parts
}

/** A flag of an allowed command that writes a file or runs a program. */
function unsafeWord(program: string, word: string): boolean {
  if (program === 'find') return /^-(fprint\w*|fls|exec|execdir|ok|okdir|delete)$/.test(word)
  if (program === 'rg')
    return (
      /^--(pre|pre-glob|search-zip|hostname-bin|hyperlink-format)(=|$)/.test(word) ||
      /^-[A-Za-z]*z/.test(word)
    )
  if (program === 'git') return /^--(output|ext-diff|textconv)(=|$)/.test(word) || word === '-c'
  return false
}

/** Why a shell command naming a file by its placeholder may not run, or null
 *  when it only reads or tests. `2>&1` is not a write. */
export function shellRefusal(command: string): string | null {
  // `2>&1` only as itself: `>&1out` writes a file.
  const c = command.replace(/\d?>&\d(?=\s|$)/g, ' ')
  if (shellExpands(c))
    return 'a command that names a file by its placeholder may only read or test it: no variables, globs or other expansions'
  if (CONTROL.test(c))
    return 'a command that names a file by its placeholder may only read or test it: no subshell, background job, heredoc or second line'
  const chain = splitChain(c)
  if (chain === null)
    return 'a command that names a file by its placeholder may only read or test it: its quotes do not close'
  if (WRITES_OR_RUNS.test(c) || chain.some((x) => UNSAFE_FLAGS.test(x.trim())))
    return 'a command that names a file by its placeholder may only read or test it: no redirection, in-place edit or inline code'
  for (const part of chain) {
    const words = shellWords(part)
    if (words === null)
      return 'a command that names a file by its placeholder may only read or test it: its quotes do not close'
    const program = words[0] ?? ''
    if (words.slice(1).some((w) => unsafeWord(program, w)))
      return `a command that names a file by its placeholder may only read or test it, and ${program} is given an option that writes or runs`
    // node --test takes paths only: its options load or run code.
    if (
      program === 'node' &&
      (words[1] !== '--test' || words.slice(2).some((w) => w.startsWith('-')))
    )
      return 'a command that names a file by its placeholder may only read or test it: node --test takes paths only'
    const cmd = words.join(' ')
    if (cmd && !READS_OR_TESTS.some((r) => r.test(cmd)))
      return `a command that names a file by its placeholder may only read or test it, and ${cmd.split(/\s+/)[0]} is not one of those`
  }
  return null
}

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
  restore: (segment: string) => string | null
): Promise<{ real: string; plan: Plan[] } | { deny: string }> {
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
      return { deny: `nothing named ${seg} is in that folder` }
    plan.push({ link: join(at, seg), target: real })
    at = join(at, real)
  }
  return { real: at, plan }
}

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
  if (made.length) syncExclude(o.root, o.dir, await readLinks(o.dir))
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
  if (made.length) syncExclude(o.root, o.dir, await readLinks(o.dir))
}

/**
 * The session's links, written into .git/info/exclude inside a block of its
 * own, so `git status` lists none and `git add` refuses them; only that block
 * is ever touched, and it goes when the session has no link left.
 */
function syncExclude(root: string, dir: string, links: readonly Link[]): void {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel', '--git-path', 'info/exclude'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (git.status !== 0) return
  const [top, path] = git.stdout.trim().split('\n')
  if (!top || !path) return
  const file = isAbsolute(path) ? path : join(root, path)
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
    const lines = links.map((l) => `/${relative(top, l.link).split('\\').join('/')}`)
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
  syncExclude(root, dir, await readLinks(dir))
  await rmdir(dir).catch(() => undefined) // only when empty
}

/** The links, as link path → real path. */
export const linkMap = (links: readonly Link[]): Map<string, string> =>
  new Map(links.map((e) => [e.link, join(dirname(e.link), e.target)]))
