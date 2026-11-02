#!/usr/bin/env node
// Copies the guard core into the Claude Code guard plugin.
//
// A mod may only import files inside its own plugin directory, so
// plugins/veilio-guard/vendor/guard holds a byte-for-byte copy of the core
// files in packages/guard/src that the plugin loads. Only engine.ts differs:
// the copy points at the vendored engine (../engine, see
// sync-guard-engine.mjs) instead of the npm package. The copy is committed,
// so installing the plugin from git needs no build. `--check` exits 1 when
// the copy differs, so CI catches a plugin running a guard nobody tested.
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
  'fields.ts',
  'frontmatter.ts',
  'guard.ts',
  'host.ts',
  'index.ts',
  'listings.ts',
  'mapfile.ts',
  'paths.ts',
  'policy.ts',
  'rules.ts',
  'scrub.ts',
  'ui.ts',
]
const ENGINE = Buffer.from(
  "// The vendored copy of packages/guard/src/engine.ts: the plugin can only\n// import inside its own directory, so it uses the vendored engine.\nexport * from '../engine/index.js'\n"
)
const check = process.argv.includes('--check')

const missing = CORE.filter((name) => !existsSync(join(SRC, name)))
if (missing.length) {
  console.error(`sync-guard-core: ${SRC} is missing ${missing.join(', ')}`)
  process.exit(2)
}
const wanted = new Map(CORE.map((name) => [name, readFileSync(join(SRC, name))]))
wanted.set('engine.ts', ENGINE)

if (check) {
  const copied = existsSync(DEST) ? readdirSync(DEST) : []
  const differs = [...wanted]
    .filter(
      ([name, bytes]) =>
        !existsSync(join(DEST, name)) || !readFileSync(join(DEST, name)).equals(bytes)
    )
    .map(([name]) => name)
  for (const name of copied) if (!wanted.has(name)) differs.push(name)
  if (differs.length) {
    console.error(`sync-guard-core: ${DEST} differs from ${SRC}: ${differs.join(', ')}`)
    console.error('Run node scripts/sync-guard-core.mjs and commit the result.')
    process.exit(1)
  }
  console.log(`sync-guard-core: ${DEST} matches ${SRC} (${wanted.size} files)`)
  process.exit(0)
}

rmSync(DEST, { recursive: true, force: true })
mkdirSync(DEST, { recursive: true })
for (const [name, bytes] of wanted) writeFileSync(join(DEST, name), bytes)
console.log(`sync-guard-core: copied ${wanted.size} files to ${DEST}`)
