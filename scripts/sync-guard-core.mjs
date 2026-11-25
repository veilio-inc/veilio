#!/usr/bin/env node
// Copies the guard core into the Claude Code guard plugin.
//
// A mod may only import files inside its own plugin directory, so
// plugins/veilio-guard/vendor/guard holds a copy of the core files in
// packages/guard/src that the plugin loads. Each is copied byte for byte,
// except engine.ts, whose one import of the npm package becomes the vendored
// engine (../engine, see sync-guard-engine.mjs). The copy is committed, so
// installing the plugin from git needs no build. `--check` exits 1 when the
// copy differs, so CI catches a plugin running a guard nobody tested; a core
// file importing a sibling the list leaves out stops both modes.
//
//   node scripts/sync-guard-core.mjs           copy the core in
//   node scripts/sync-guard-core.mjs --check   compare only
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = 'packages/guard/src'
const DEST = 'plugins/veilio-guard/vendor/guard'
// The files the Claude Code plugin loads. Adapters, the hook program and the
// session state serve the other agents and stay out of the plugin.
const CORE = [
  'engine.ts',
  'fields.ts',
  'frontmatter.ts',
  'guard.ts',
  'host.ts',
  'index.ts',
  'listings.ts',
  'mapfile.ts',
  'paths.ts',
  'policy.ts',
  'prompt-fields.ts',
  'reading.ts',
  'rules.ts',
  // Spec 069 R2: guard.ts imports it; the plugin never sets savedIndex, so it is never used there.
  'saved-index.ts',
  'scrub.ts',
  'search.ts',
  'shell.ts',
  'ui.ts',
]
const PACKAGE = "'@veilio-inc/engine'"
const VENDORED = "'../engine/index.js'"
const check = process.argv.includes('--check')
const fail = (code, message) => {
  console.error(`sync-guard-core: ${message}`)
  process.exit(code)
}

const missing = CORE.filter((name) => !existsSync(join(SRC, name)))
if (missing.length) fail(2, `${SRC} is missing ${missing.join(', ')}`)

const wanted = new Map()
for (const name of CORE) {
  let text = readFileSync(join(SRC, name), 'utf8')
  if (name === 'engine.ts') {
    if (text.split(PACKAGE).length !== 2)
      fail(2, `${SRC}/engine.ts must import ${PACKAGE} exactly once`)
    text = text.replace(PACKAGE, VENDORED)
  }
  wanted.set(name, Buffer.from(text))
}

const dangling = []
for (const [name, bytes] of wanted)
  for (const [, dep] of bytes.toString('utf8').matchAll(/from '\.\/([^']+)'/g))
    if (!wanted.has(dep)) dangling.push(`${name} -> ./${dep}`)
if (dangling.length) fail(2, `core files import files not in the list: ${dangling.join(', ')}`)

if (check) {
  // Dotfiles (a Finder .DS_Store) are not part of the copy.
  const copied = existsSync(DEST) ? readdirSync(DEST).filter((n) => !n.startsWith('.')) : []
  const differs = [...wanted]
    .filter(
      ([name, bytes]) =>
        !existsSync(join(DEST, name)) || !readFileSync(join(DEST, name)).equals(bytes)
    )
    .map(([name]) => name)
  for (const name of copied) if (!wanted.has(name)) differs.push(name)
  if (differs.length) {
    console.error(`sync-guard-core: ${DEST} differs from ${SRC}: ${differs.join(', ')}`)
    fail(1, 'Run node scripts/sync-guard-core.mjs and commit the result.')
  }
  console.log(`sync-guard-core: ${DEST} matches ${SRC} (${wanted.size} files)`)
  process.exit(0)
}

rmSync(DEST, { recursive: true, force: true })
mkdirSync(DEST, { recursive: true })
for (const [name, bytes] of wanted) writeFileSync(join(DEST, name), bytes)
console.log(`sync-guard-core: copied ${wanted.size} files to ${DEST}`)
