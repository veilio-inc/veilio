// The project's tracked source files, indexed so that a result is masked by
// what it contains (spec 050 R1). Before this, a result was masked only
// against names already in the map, and the map grew only through Read: a
// session that ran the tests and searched sent every name as written.
//
// Each file is read once. Its imports and declarations are collected (what the
// project takes from outside, and what is its own), then the guard scrubs it
// into the map through `onFile`. The guard hands every call a deadline: a file
// it cannot read, or cannot reach in time, comes back so the result that named
// it can be withheld rather than sent.
import { externalNames, parseDeclarations, parseShellDeclarations } from './engine.ts'
import type { Language, ProjectShape } from './engine.ts'
import { isSourcePath, languageOf } from './policy.ts'

export type IndexIO = {
  /** The project's tracked files, relative to its root; null when it cannot list them. */
  list: () => Promise<string[] | null>
  read: (rel: string) => Promise<string>
  now: () => number
  /** Resolves after `ms`; bounds a read that hangs. Absent: nothing is bounded,
   *  which only a test with no deadline may rely on. */
  wait?: (ms: number) => Promise<void>
  /** A content fingerprint (spec 069 R2). Absent - the Claude Code plugin, which
   *  keeps its index in memory - there is no snapshot to save. */
  hash?: (text: string) => string
}

/** What a saved index carries (spec 069 R2): the files indexed, by content
 *  fingerprint, and what they declare and import. Never a state: that is
 *  worked out from the live listing every time it is adopted. */
export type IndexSnapshot = {
  files: Record<string, string>
  /** What each indexed file imports, per language: taken over only with its
   *  file, because an import is an exemption (review of T014a-b). */
  importedBy: Record<string, Record<string, string[]>>
  declared: string[]
  languages: string[]
  /** The project shape the imports were read under; another one, and nothing is taken over. */
  shape: string
}

/** What `bounded` answers when the deadline came first. */
export const LATE = Symbol('late')

/** `work`, or LATE once `deadline` passes: a hook must answer inside Claude
 *  Code's budget even when a read or `git` hangs (review of ef1a533). */
export function bounded<T>(
  work: Promise<T>,
  deadline: number,
  io: Pick<IndexIO, 'now' | 'wait'>
): Promise<T | typeof LATE> {
  const left = deadline - io.now()
  if (!Number.isFinite(left) || !io.wait) return work
  if (left <= 0) return Promise.resolve(LATE)
  const late: Promise<typeof LATE> = io.wait(left).then(() => LATE)
  return Promise.race([work, late])
}

/** Scrubs a file into the map. `partial`: some of it was not checked (the
 *  custom rules ran out of budget), so it is never saved as indexed. */
export type FileIndexed = (
  rel: string,
  text: string,
  language: Language | 'auto'
) => Promise<void | { partial: true }>

export type IndexState = 'new' | 'indexing' | 'complete' | 'unavailable'

// The languages engine/imports.ts reads imports and declarations for.
const PARSED = new Set<string>(['typescript', 'python', 'go'])
// Shell scripts do not turn the exemption off: what they declare is read with
// parseShellDeclarations and counts as the project's. Every other unread
// language does (a Java class, a Vue component).
const SHELL = /\.(sh|bash|zsh|ps1)$/i

// A parsed JSON file, read field by field with optional chaining.
type Json = { [key: string]: Json } | undefined

// Read at most this many package.json files for workspace names.
const MAX_MANIFESTS = 200

export class ProjectIndex {
  state: IndexState = 'new'
  reason = ''
  pending: string[] = []
  total = 0
  readonly indexed = new Set<string>()
  readonly failed = new Map<string, string>()
  readonly languages = new Set<Language>()
  readonly declared = new Set<string>()
  /** Names imported from outside, per language: a Python import says nothing
   *  about a word in a Java file (review of 9355866). */
  private readonly imported = new Map<Language, Set<string>>()
  /** A source file in a language with no declaration parser: what it declares
   *  is unknown, so no name may be exempted in this project. */
  private unparsed = false
  private shape: ProjectShape = {}
  private tracked: string[] = []
  private starting: Promise<void> | null = null
  /** Content fingerprint of each indexed file, when there is a hash function. */
  private readonly hashes = new Map<string, string>()
  /** What each indexed file imports, per language (for the saved index). */
  private readonly importedBy = new Map<string, Record<string, string[]>>()
  /** The snapshot changed since it was last saved or taken over. */
  dirty = false

  // Plain fields, not parameter properties: see guard.ts.
  private readonly io: IndexIO
  private readonly onFile: FileIndexed
  private readonly skip: (rel: string) => boolean

  constructor(io: IndexIO, onFile: FileIndexed, skip: (rel: string) => boolean = () => false) {
    this.io = io
    this.onFile = onFile
    this.skip = skip
  }

  /** Whether any name may be exempted yet: every file indexed, none failed,
   *  and every language the project uses has a declaration parser. Until
   *  then a name imported here may be declared in a file not read, and
   *  nothing is exempt (security reviews of 9355866 and 506324c). */
  get exemptible(): boolean {
    return this.state === 'complete' && this.failed.size === 0 && !this.unparsed
  }

  /** What the project takes from outside for text of `language`, less every
   *  name it declares anywhere (spec 050 data-model, Exemptions rule 1). For
   *  text of unknown language, only what every language it uses imports. */
  externalFor(language: Language | 'unknown'): Set<string> {
    if (!this.exemptible) return new Set()
    const sets =
      language === 'unknown'
        ? [...this.languages].map((l) => this.imported.get(l) ?? new Set<string>())
        : [this.imported.get(language) ?? new Set<string>()]
    if (sets.length === 0) return new Set()
    const [first, ...rest] = sets
    return new Set(
      [...first!].filter((name) => !this.declared.has(name) && rest.every((s) => s.has(name)))
    )
  }

  /** Lists the project once; later calls wait for the first. */
  start(): Promise<void> {
    this.starting ??= this.list()
    return this.starting
  }

  private async list(): Promise<void> {
    let files: string[] | null
    try {
      files = await this.io.list()
    } catch (err) {
      files = null
      this.reason = String(err instanceof Error ? err.message : err)
    }
    if (!files) {
      this.state = 'unavailable'
      this.reason ||= 'the project could not be listed'
      return
    }
    this.tracked = files
    this.shape = await this.readShape(files)
    this.pending = files.filter((f) => isSourcePath(f) && !this.skip(f))
    this.unparsed = this.pending.some((f) => !PARSED.has(languageOf(f)) && !SHELL.test(f))
    this.total = this.pending.length
    this.state = this.pending.length ? 'indexing' : 'complete'
  }

  private async readShape(files: string[]): Promise<ProjectShape> {
    const tops = new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/')[0]!))
    // Every directory on the way to a Python file, and every module's own name:
    // `backend/app/models.py` makes `app` and `models` the project's.
    const pythonModules = new Set(tops)
    for (const f of files.filter((f) => f.endsWith('.py'))) {
      for (const part of f.replace(/\.py$/, '').split('/')) pythonModules.add(part)
    }
    const baseDirs = new Set(tops)
    const workspaces: string[] = []
    for (const manifest of files
      .filter((f) => /(^|\/)package\.json$/.test(f))
      .slice(0, MAX_MANIFESTS)) {
      const name = await this.readJson(manifest, (j) => j?.name)
      if (typeof name === 'string') workspaces.push(name)
    }
    const pathAliases: string[] = []
    for (const config of files.filter((f) => /^tsconfig[^/]*\.json$/.test(f))) {
      // `baseUrl`: `import 'models/invoice'` is the project's when models/ is there.
      const baseUrl = await this.readJson(config, (j) => j?.compilerOptions?.baseUrl)
      if (typeof baseUrl === 'string') {
        const base = baseUrl.replace(/^\.\/?/, '').replace(/\/$/, '')
        for (const f of files) {
          const rest = base ? (f.startsWith(`${base}/`) ? f.slice(base.length + 1) : null) : f
          if (rest?.includes('/')) baseDirs.add(rest.split('/')[0]!)
        }
      }
      const paths = await this.readJson(config, (j) => j?.compilerOptions?.paths)
      if (paths && typeof paths === 'object')
        for (const key of Object.keys(paths)) {
          const prefix = key.replace(/\*.*$/, '')
          if (prefix) pathAliases.push(prefix)
        }
    }
    let goModule: string | undefined
    if (files.includes('go.mod')) {
      const text = await this.io.read('go.mod').catch(() => '')
      goModule = /^module\s+(\S+)/m.exec(text)?.[1]
    }
    return {
      baseDirs: [...baseDirs],
      pythonModules: [...pythonModules],
      workspaces,
      pathAliases,
      goModule,
    }
  }

  // tsconfig allows comments and trailing commas; this reads the common case
  // and gives up quietly on the rest, which only leaves more names masked.
  private async readJson(rel: string, pick: (j: Json) => unknown): Promise<unknown> {
    try {
      const text = (await this.io.read(rel))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,(\s*[}\]])/g, '$1')
      return pick(JSON.parse(text))
    } catch {
      return undefined
    }
  }

  /** Indexes `paths` (relative to the root) that are not indexed yet, until
   *  `deadline`. Returns the ones it could not index: unreadable, or not
   *  reached in time. */
  async index(paths: readonly string[], deadline: number): Promise<string[]> {
    const missed: string[] = []
    for (const rel of new Set(paths)) {
      if (this.indexed.has(rel)) continue
      if (this.io.now() >= deadline) {
        missed.push(rel)
        continue
      }
      if (!(await this.indexOne(rel, deadline))) missed.push(rel)
    }
    this.settle()
    return missed
  }

  /** Continues through the files not indexed yet, until `deadline`. */
  async run(deadline: number): Promise<void> {
    if ((await bounded(this.start(), deadline, this.io)) === LATE) return
    while (this.pending.length && this.io.now() < deadline) {
      const rel = this.pending[0]!
      if (!this.indexed.has(rel) && !(await this.indexOne(rel, deadline)) && !this.failed.has(rel))
        break // out of time: the file stays pending
      this.pending.shift()
    }
    this.settle()
  }

  /** Marks `rel` as not indexed, so it is indexed again: its map entries were
   *  not saved. What it declared and imported is kept; that only masks more. */
  forget(rel: string): void {
    if (this.hashes.delete(rel)) this.dirty = true
    this.importedBy.delete(rel)
    if (this.indexed.delete(rel) && !this.pending.includes(rel)) this.pending.unshift(rel)
    if (this.state === 'complete') this.state = 'indexing'
  }

  /** A path as the project lists it. Output printed from a subdirectory
   *  (`cd packages/engine && npx vitest`) names `tests/a.test.ts`; when exactly
   *  one tracked file ends that way, that is the one. */
  resolve(path: string): string | null {
    if (this.tracked.length === 0 || this.tracked.includes(path)) return path
    const matches = this.tracked.filter((f) => f.endsWith(`/${path}`))
    // Ambiguous or unknown: the caller checks the disk, then finishes the index.
    return matches.length === 1 ? matches[0]! : null
  }

  private async indexOne(rel: string, deadline: number): Promise<boolean> {
    let text: string
    try {
      const read = await bounded(this.io.read(rel), deadline, this.io)
      if (read === LATE) return false
      text = read
    } catch (err) {
      this.failed.set(rel, String(err instanceof Error ? err.message : err))
      return false
    }
    const language = languageOf(rel)
    // A shell script is read for what it declares, nothing else.
    if (SHELL.test(rel)) for (const name of parseShellDeclarations(text)) this.declared.add(name)
    let external: string[] = []
    if (language !== 'auto') {
      this.languages.add(language)
      for (const name of parseDeclarations(text, language)) this.declared.add(name)
      external = [...externalNames(text, language, this.shape)]
      const into = this.imported.get(language) ?? new Set<string>()
      for (const name of external) into.add(name)
      this.imported.set(language, into)
    }
    const scrubbed = await this.onFile(rel, text, language)
    this.indexed.add(rel)
    this.failed.delete(rel)
    // A file only partly checked is indexed for this process, never saved as such.
    if (this.io.hash && !scrubbed?.partial) {
      this.hashes.set(rel, this.io.hash(text))
      this.importedBy.set(rel, language === 'auto' ? {} : { [language]: external })
      this.dirty = true
    }
    return true
  }

  /** The indexed files and what they taught, to be saved; null without a hash function. */
  snapshot(): IndexSnapshot | null {
    if (!this.io.hash) return null
    const files: Record<string, string> = {}
    for (const rel of this.indexed) {
      const h = this.hashes.get(rel)
      if (h !== undefined) files[rel] = h
    }
    return {
      files,
      importedBy: Object.fromEntries(
        Object.keys(files).map((rel) => [rel, this.importedBy.get(rel) ?? {}])
      ),
      declared: [...this.declared],
      languages: [...this.languages],
      shape: JSON.stringify(this.shape),
    }
  }

  /** Takes over a saved index after `start()`: a file the project still lists,
   *  whose content hashes as it did, counts as indexed without being scrubbed
   *  again, and brings its imports. Everything else stays pending. Under
   *  another project shape nothing is taken over: the imports were read under
   *  the old one, and an import is an exemption. Declarations are kept whole,
   *  as `forget` keeps them: more declared only masks more. */
  async adopt(saved: IndexSnapshot): Promise<void> {
    const hash = this.io.hash
    if (!hash || saved.shape !== JSON.stringify(this.shape)) return
    for (const name of saved.declared) this.declared.add(name)
    for (const language of saved.languages) this.languages.add(language as Language)
    const candidates = this.pending.filter(
      (rel) => saved.files[rel] !== undefined && !this.indexed.has(rel)
    )
    const texts = await Promise.all(
      candidates.map((rel) =>
        this.io.read(rel).then(
          (t) => t,
          () => null
        )
      )
    )
    let taken = 0
    candidates.forEach((rel, i) => {
      const text = texts[i]
      // Unreadable or changed: read again, and indexed, when it is reached.
      if (text === null || text === undefined || hash(text) !== saved.files[rel]) return
      this.indexed.add(rel)
      this.hashes.set(rel, saved.files[rel]!)
      const imports = saved.importedBy[rel] ?? {}
      this.importedBy.set(rel, imports)
      for (const [language, names] of Object.entries(imports)) {
        const into = this.imported.get(language as Language) ?? new Set<string>()
        for (const name of names) into.add(name)
        this.imported.set(language as Language, into)
      }
      taken++
    })
    this.dirty = taken !== Object.keys(saved.files).length
    this.settle()
  }

  private settle(): void {
    this.pending = this.pending.filter((rel) => !this.indexed.has(rel))
    if (this.state === 'indexing' && this.pending.length === 0) this.state = 'complete'
  }
}
