// What the guard does to each tool: spec 033, data-model tables A and B.
//
// Table A says which arguments get real names back before the tool runs. Edits
// are strict: a placeholder the map cannot resolve refuses the call, so a file
// never receives a token that means nothing. Web tools are never restored -
// real names must not leave in a request.
//
// Table B says which fields of the result the model reads, and how each is
// scrubbed. `source` runs the engine's tokenizer and adds new identifiers to
// the map; `apply` only replaces names the map already has (shell output fed
// to the tokenizer would fill the map with English). Every other string of a
// known tool's record has the map applied too, except the enum fields in
// `keep`: a changed enum makes Claude Code refuse the record. A tool with no row has
// every string of its result rewritten, so a tool added tomorrow is covered
// before anyone lists it.

import { languageOfPath } from './engine.ts'
import type { Language, LanguageOption } from './engine.ts'

export type ArgumentPolicy = {
  mode: 'strict' | 'lenient' | 'none'
  /** Argument paths restored before the tool runs (fields.ts syntax); `*` is every string. */
  restore: string[]
  /** Arguments that name a file, checked against the raw-only list. */
  paths: string[]
  /** The argument holding a shell command, whose path-like words are checked too. */
  command?: string
  /** An MCP server's tool the plugin's settings list in mcpRestore. */
  mcp?: true
}

export type FieldMode = 'source' | 'apply'
export type ResultPolicy =
  | { kind: 'fields'; fields: { path: string; mode: FieldMode }[]; keep: string[] }
  | { kind: 'text' }
  | { kind: 'deep' }
  | { kind: 'withhold'; reason: string }

const NONE: ArgumentPolicy = { mode: 'none', restore: [], paths: [] }

const ARGUMENTS: Record<string, ArgumentPolicy> = {
  Read: { mode: 'strict', restore: ['file_path'], paths: ['file_path'] },
  NotebookRead: { mode: 'strict', restore: ['notebook_path'], paths: ['notebook_path'] },
  Edit: {
    mode: 'strict',
    restore: ['file_path', 'old_string', 'new_string'],
    paths: ['file_path'],
  },
  MultiEdit: {
    mode: 'strict',
    restore: ['file_path', 'edits[].old_string', 'edits[].new_string'],
    paths: ['file_path'],
  },
  Write: { mode: 'strict', restore: ['file_path', 'content'], paths: ['file_path'] },
  NotebookEdit: {
    mode: 'strict',
    restore: ['notebook_path', 'new_source'],
    paths: ['notebook_path'],
  },
  Grep: { mode: 'lenient', restore: ['pattern', 'path', 'glob'], paths: ['path'] },
  Glob: { mode: 'lenient', restore: ['pattern', 'path'], paths: ['path'] },
  Bash: { mode: 'lenient', restore: ['command'], paths: [], command: 'command' },
  // Claude Code's shell on Windows. It reads and writes files as Bash does
  // (Get-Content, Set-Content, Out-File, >), so it gets the same checks.
  PowerShell: { mode: 'lenient', restore: ['command'], paths: [], command: 'command' },
}

/** Any tool Claude Code names `mcp__…` is an MCP server's, whatever follows
 *  (review round 1 #3: `mcp__notes___` too). */
export function isMcpTool(tool: string): boolean {
  return tool.startsWith('mcp__')
}

/** Every server an MCP tool name could belong to: each way `mcp__<server>__<tool>`
 *  splits it (spec 085 L20). One server: the name is unambiguous. */
export function mcpServersOf(tool: string): string[] {
  if (!tool.startsWith('mcp__')) return []
  const rest = tool.slice(5)
  const servers: string[] = []
  for (let i = rest.indexOf('__', 1); i > 0; i = rest.indexOf('__', i + 1))
    if (i + 2 < rest.length) servers.push(rest.slice(0, i))
  return servers
}

export function argumentPolicy(tool: string, mcpRestore: readonly string[]): ArgumentPolicy {
  const known = ARGUMENTS[tool]
  if (known) return known
  // Spec 085 L20: only a name that splits one way, into a listed server.
  const servers = mcpServersOf(tool)
  if (servers.length === 1 && mcpRestore.includes(servers[0]!))
    return { mode: 'lenient', restore: ['*'], paths: [], mcp: true }
  return NONE
}

/** strings.md #6 (spec 093, approved 2026-11-13). */
export const OWN_COMMAND_REFUSED =
  'Veilio: only the person at the keyboard can run the veilio command.'

/**
 * Whether a tool call names the guard's own command (spec 093 item 10): the
 * Skill tool's `skill`, or a slash-command line, as `veilio` in any letter
 * case, with any number of `name:` prefixes before it. /veilio is the person's switch; a tool call is the
 * model's, so one that names it is refused whatever it asks. A shell command
 * that runs the `veilio` CLI is not one.
 */
export function callsOwnCommand(e: Record<string, unknown>): boolean {
  const own = (v: unknown) =>
    typeof v === 'string' && /^\/?(?:[\w.-]+:)*veilio(?:\s|$)/i.test(v.trim())
  return own(e.skill) || (e.tool === 'SlashCommand' && own(e.command))
}

// Files the tokenizer understands. Anything else read with Read (notes,
// configuration, logs) only has the known names replaced.
const SOURCE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'scala',
  'swift',
  'rb',
  'php',
  'cs',
  'fs',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'm',
  'mm',
  'dart',
  'lua',
  'sql',
  'vue',
  'svelte',
  'ex',
  'exs',
  'erl',
  'clj',
  'groovy',
  'r',
  'pl',
  'sh',
  'bash',
  'zsh',
  'ps1',
])

// The engine's languages, by extension (engine/imports.ts, shared with the
// CLI). A Read with offset and limit hands the engine a fragment, and
// detection on a fragment can be wrong (TypeScript full of query builders reads
// as SQL): the extension decides where it can.

export function languageOf(path: string): LanguageOption {
  return languageOfPath(path) ?? 'auto'
}

/** The language of one line of a Grep result (`path:12:text`, `path-12-text`
 *  for a context line, or a bare path), from its file's extension (spec 050 R2). */
export function languageOfGrepLine(line: string): Language | 'unknown' {
  const path = /^(.+?):\d+:/.exec(line)?.[1] ?? /^(.+?)-\d+-/.exec(line)?.[1] ?? line.trim()
  const language = languageOf(path)
  return language === 'auto' ? 'unknown' : language
}

/** Whether a result shows a file of a known language: its path's, or for a
 *  command the one source file it prints (`cat src/a.py`). */
export function isCode(path: string, args?: Record<string, unknown>): boolean {
  if (path) return languageOf(path) !== 'auto'
  return typeof args?.command === 'string' && languageOfCommand(args.command) !== 'unknown'
}

// Commands whose output is the text of the one file they are given, and the
// filters that may follow them in a pipeline without changing what it is.
const READERS = new Set([
  'cat',
  'head',
  'tail',
  'sed',
  'nl',
  'less',
  'more',
  'bat',
  'get-content',
  'gc',
  'type',
])
const FILTERS = new Set([
  'head',
  'tail',
  'grep',
  'sed',
  'nl',
  'cut',
  'sort',
  'uniq',
  'less',
  'more',
])

/** The language of a command's output, when the command prints source files
 *  of one language (`cat src/a.ts | head -50`, `cat a.py b.py`); otherwise
 *  unknown (spec 050 R2). */
export function languageOfCommand(command: string): Language | 'unknown' {
  // `cd dir && cat file` is the one compound form worth reading: Claude writes it often.
  const body = command.replace(/^\s*cd\s+\S+\s*&&\s*/, '')
  if (/[;&]|\|\||`|\$\(/.test(body)) return 'unknown'
  const [first, ...rest] = body.split('|').map((s) => s.trim().split(/\s+/))
  if (!first?.[0] || !READERS.has(first[0].toLowerCase())) return 'unknown'
  if (rest.some((words) => !FILTERS.has((words[0] ?? '').toLowerCase()))) return 'unknown'
  let args = first.slice(1).filter((w) => !w.startsWith('-') && !/^\d+$/.test(w))
  // sed's first operand is its script unless -e gave one.
  if (first[0] === 'sed' && !first.includes('-e')) args = args.slice(1)
  // Several files of one language print that language (`cat a.py b.py`).
  if (args.length === 0 || args.some((f) => /[*?[\]]/.test(f))) return 'unknown'
  const languages = new Set(args.map((f) => languageOf(f.replace(/^['"]|['"]$/g, ''))))
  const [language] = languages
  return languages.size !== 1 || language === undefined || language === 'auto'
    ? 'unknown'
    : language
}

export function isSourcePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 && SOURCE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

const apply = (path: string) => ({ path, mode: 'apply' as const })
const PATCH = 'structuredPatch[].lines[]'

export function resultPolicy(tool: string, result: unknown, filePath: string): ResultPolicy {
  if (typeof result === 'string') return { kind: 'text' }
  const record = (result ?? {}) as Record<string, unknown>
  switch (tool) {
    case 'Read': {
      if (record.type === 'text') {
        return {
          kind: 'fields',
          fields: [
            { path: 'file.content', mode: isSourcePath(filePath) ? 'source' : 'apply' },
            apply('file.filePath'),
          ],
          keep: ['type'],
        }
      }
      if (record.type === 'image' || record.type === 'pdf') {
        return {
          kind: 'withhold',
          reason: `images and PDFs are not scrubbed yet (${String(record.type)})`,
        }
      }
      return { kind: 'deep' }
    }
    case 'Grep':
      return { kind: 'fields', fields: [apply('content'), apply('filenames[]')], keep: ['mode'] }
    case 'Glob':
      return { kind: 'fields', fields: [apply('filenames[]')], keep: [] }
    case 'Bash':
      return { kind: 'fields', fields: [apply('stdout'), apply('stderr')], keep: ['gitOperation'] }
    case 'Edit':
      return {
        kind: 'fields',
        fields: ['filePath', 'oldString', 'newString', 'originalFile', PATCH].map(apply),
        keep: [],
      }
    case 'MultiEdit':
      return {
        kind: 'fields',
        fields: ['filePath', 'edits[].old_string', 'edits[].new_string', 'originalFile', PATCH].map(
          apply
        ),
        keep: [],
      }
    case 'Write':
      return {
        kind: 'fields',
        fields: ['filePath', 'content', 'originalFile', PATCH].map(apply),
        keep: ['type'],
      }
  }
  if (isMcpTool(tool)) {
    const blocks = Array.isArray(result)
      ? result
      : Array.isArray(record.content)
        ? record.content
        : null
    if (blocks === null) return { kind: 'deep' }
    const other = blocks.find(
      (b) => !b || typeof b !== 'object' || (b as { type?: unknown }).type !== 'text'
    )
    if (other !== undefined) {
      return {
        kind: 'withhold',
        reason: `MCP results other than text are not scrubbed yet (${tool})`,
      }
    }
    // Spec 085 R2-10: no key kept by name - a content block's `type` is kept
    // by its path (MCP_BLOCK_TYPE), and a root `type` is masked like any field.
    return {
      kind: 'fields',
      fields: [apply(Array.isArray(result) ? '[].text' : 'content[].text')],
      keep: [],
    }
  }
  return { kind: 'deep' }
}
