// Has the guard got slower? Times the Claude Code guard plugin's load and full
// project index on a bench repository, with no model and no Claude Code: the
// work the session start and the first prompt wait on. With --before, an
// earlier plugin (a checkout of an older release) is timed on the same copy
// and map, and the run fails when this one is more than 25% slower, so the
// figure needs no machine of record. Release bench of 2026-12-20: guard-warm
// sessions went from 31 s to 75 s; this check showed the guard's own index
// unchanged (12.5 s both), so the time was spent in Claude Code.
//
//   node plugins/veilio-guard/tests/bench/time-index.mjs --repo <path>
//     [--map <dir>]      a .veilio folder holding the warm map to copy in;
//                        without it, `veilio scrub` builds one, as the bench does
//     [--plugin <dir>]   the plugin to time (default: this one)
//     [--before <dir>]   an earlier plugin to time against
//     [--reps <n>]       timings per plugin, the median taken (default: 3)
//
// Needs packages/cli built when --map is not given.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = resolve(HERE, '../..')
const CLI = resolve(PLUGIN, '../../packages/cli/dist/index.js')
const SOURCE = /\.(py|java|rb|ts|tsx|js|jsx|go|rs|cs|kt|php)$/
const LIMIT = 0.25

const { values: opt } = parseArgs({
  options: {
    repo: { type: 'string' },
    map: { type: 'string' },
    plugin: { type: 'string', default: PLUGIN },
    before: { type: 'string' },
    reps: { type: 'string', default: '3' },
  },
})
if (!opt.repo) throw new Error('--repo <path> is required')

const temp = mkdtempSync(join(tmpdir(), 'veilio-time-index-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true }))
const git = (args, cwd) =>
  execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })

// The warm map, built once in a copy with a signed-out HOME of its own.
let map = opt.map
if (!map) {
  const repo = join(temp, 'map-repo')
  const home = join(temp, 'map-home')
  mkdirSync(home)
  git(['clone', '-q', '--local', resolve(opt.repo), repo])
  for (const f of git(['ls-files', '-z'], repo)
    .split('\0')
    .filter((f) => SOURCE.test(f)))
    execFileSync('node', [CLI, 'scrub', '-q', f], {
      cwd: repo,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: 'ignore',
    })
  map = join(repo, '.veilio')
}

const io = {
  read: async (p) => readFileSync(p, 'utf8'),
  write: async (p, t) => {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, t)
  },
  exists: async (p) => existsSync(p),
  realPath: async (p) => (existsSync(p) ? realpathSync(p) : undefined),
  isLink: async (p) => existsSync(p) && lstatSync(p).isSymbolicLink(),
  isFile: async (p) => existsSync(p) && statSync(p).isFile(),
  fileSize: async (p) => (existsSync(p) ? statSync(p).size : undefined),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  chmod: async (p) => chmodSync(p, 0o600),
  mode: async (p) => statSync(p).mode & 0o777,
  remove: async (p) => rmSync(p, { force: true }),
  windows: async () => false,
  list: async (root) => git(['ls-files', '-z'], root).split('\0').filter(Boolean),
  listVeilio: async (root) =>
    git(['ls-files', '-z', '--', ':(icase).veilio'], root).split('\0').filter(Boolean),
}

/** Milliseconds from a fresh guard to a complete index, in a fresh copy. */
async function timeOnce(plugin, n) {
  const repo = join(temp, `repo-${n}`)
  const home = join(temp, `home-${n}`)
  mkdirSync(home)
  git(['clone', '-q', '--local', resolve(opt.repo), repo])
  cpSync(map, join(repo, '.veilio'), { recursive: true })
  const { Guard } = await import(
    `${pathToFileURL(join(plugin, 'vendor/guard/guard.ts')).href}?n=${n}`
  )
  const began = performance.now()
  const g = new Guard(io, { rawOnly: [], mcpRestore: [] })
  await g.load(repo, home)
  for (let round = 0; g.index && ['new', 'indexing'].includes(g.index.state); round++) {
    if (round > 50) throw new Error(`the index never completed (${g.index.state})`)
    await g.indexProject(Date.now() + 60_000)
  }
  if (g.index && g.index.state !== 'complete')
    throw new Error(`the index ended ${g.index.state}: ${g.index.reason ?? ''}`)
  return performance.now() - began
}

let runs = 0
async function median(plugin) {
  const times = []
  for (let i = 0; i < Number(opt.reps); i++) times.push(await timeOnce(plugin, runs++))
  times.sort((a, b) => a - b)
  return times[times.length >> 1]
}

const now = await median(resolve(opt.plugin))
console.log(`load and full index: ${(now / 1000).toFixed(1)} s (${opt.plugin})`)
if (opt.before) {
  const before = await median(resolve(opt.before))
  const grew = now / before - 1
  console.log(
    `before: ${(before / 1000).toFixed(1)} s (${opt.before}), ${grew >= 0 ? '+' : ''}${(grew * 100).toFixed(0)}%`
  )
  if (grew > LIMIT) {
    console.error(`time-index: the guard got slower than ${LIMIT * 100}% over the earlier plugin`)
    process.exit(1)
  }
}
