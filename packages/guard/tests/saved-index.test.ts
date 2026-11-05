import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectIndex, type IndexIO } from '../src/index.ts'
import { decodeSavedIndex, encodeSavedIndex } from '../src/saved-index.ts'
import { Guard, type GuardIO } from '../src/guard.ts'

// Spec 069 T014a (research R2, decided 2026-11-04): a hook program starts anew
// for every event, and a full index of a real project took 99 s. So the index
// is saved to disk and loaded per event. It is a claim about the map - "this
// file's names are saved there" - so it is tied to the map's identifiers,
// never trusted for its state, and refused when someone committed it.

const hash = (text: string) => createHash('sha256').update(text).digest('base64')

const FILES: Record<string, string> = {
  'package.json': '{ "name": "acme-app" }',
  'src/ledger.ts': "import { describe } from 'vitest'\nexport class LedgerQuayBook {}\n",
  'src/router.ts': "import { expect } from 'vitest'\nexport function routeQuayFees() {}\n",
  'app/models.py': 'import numpy\nclass InvoiceRouterHub:\n    pass\n',
}

function project(files: Record<string, string> = FILES) {
  const state = { files: { ...files }, reads: [] as string[], scrubbed: [] as string[] }
  const io: IndexIO = {
    list: async () => Object.keys(state.files),
    read: async (rel) => {
      state.reads.push(rel)
      if (!(rel in state.files)) throw new Error(`ENOENT: ${rel}`)
      return state.files[rel]!
    },
    now: () => 0,
    hash,
  }
  const onFile = async (rel: string) => {
    state.scrubbed.push(rel)
  }
  return { state, index: () => new ProjectIndex(io, onFile) }
}

async function built(files?: Record<string, string>) {
  const p = project(files)
  const first = p.index()
  await first.start()
  await first.run(Infinity)
  p.state.scrubbed.length = 0
  return { p, snapshot: first.snapshot()!, first }
}

describe('ProjectIndex: snapshot and adopt', () => {
  it('an adopted index knows what the built one knew, without scrubbing a file again', async () => {
    const { p, snapshot, first } = await built()
    const again = p.index()
    await again.start()
    await again.adopt(snapshot)
    expect(p.state.scrubbed).toEqual([])
    expect(again.state).toBe('complete')
    expect([...again.declared].sort()).toEqual([...first.declared].sort())
    expect([...again.languages].sort()).toEqual([...first.languages].sort())
    expect([...again.externalFor('typescript')].sort()).toEqual(
      [...first.externalFor('typescript')].sort()
    )
  })

  it('a changed file and a new one are indexed again; the unchanged ones are not', async () => {
    const { p, snapshot } = await built()
    p.state.files['src/router.ts'] = 'export function routeQuayFeesV2() {}\n'
    p.state.files['src/new.ts'] = 'export class FreshQuayThing {}\n'
    const again = p.index()
    await again.start()
    await again.adopt(snapshot)
    await again.run(Infinity)
    expect(p.state.scrubbed.sort()).toEqual(['src/new.ts', 'src/router.ts'])
    expect(again.declared.has('routeQuayFeesV2')).toBe(true)
  })

  it('a removed file is forgotten, but what it declared stays (that only masks more)', async () => {
    const { p, snapshot } = await built()
    delete p.state.files['src/router.ts']
    const again = p.index()
    await again.start()
    await again.adopt(snapshot)
    expect(again.indexed.has('src/router.ts')).toBe(false)
    expect(again.declared.has('routeQuayFees')).toBe(true)
  })

  it('state and exemptible come from the live listing, never from the snapshot', async () => {
    const { p, snapshot } = await built()
    // A file the snapshot never saw, in a language with no declaration parser:
    // nothing may be exempted until it is indexed, whatever the snapshot says.
    p.state.files['src/Thing.java'] = 'class JavaQuayThing {}\n'
    const tampered = { ...snapshot, files: { ...snapshot.files, 'src/Thing.java': 'forged' } }
    const again = p.index()
    await again.start()
    await again.adopt(tampered)
    expect(again.indexed.has('src/Thing.java')).toBe(false)
    expect(again.state).toBe('indexing')
    expect(again.exemptible).toBe(false)
  })

  it('a file that failed before is retried, not carried over as failed', async () => {
    const p = project()
    const first = p.index()
    const failing = new ProjectIndex(
      {
        list: async () => Object.keys(FILES),
        read: async (rel) =>
          rel === 'src/ledger.ts' ? Promise.reject(new Error('EIO')) : FILES[rel]!,
        now: () => 0,
        hash,
      },
      async () => {}
    )
    await failing.start()
    await failing.run(Infinity)
    expect(failing.failed.has('src/ledger.ts')).toBe(true)
    const again = p.index()
    void first
    await again.start()
    await again.adopt(failing.snapshot()!)
    await again.run(Infinity)
    expect(again.failed.size).toBe(0)
    expect(p.state.scrubbed).toContain('src/ledger.ts')
  })

  // Code review of T014a-b.
  it('R2: a changed project shape (an alias, a workspace) makes the snapshot unusable', async () => {
    const { p, snapshot } = await built()
    p.state.files['tsconfig.json'] = '{ "compilerOptions": { "paths": { "acme/*": ["src/*"] } } }'
    const again = p.index()
    await again.start()
    await again.adopt(snapshot)
    expect(again.indexed.size).toBe(0)
  })

  it('R2: a removed file takes its imports with it - imports are exemptions', async () => {
    const { p, snapshot } = await built()
    delete p.state.files['src/router.ts'] // the only file importing `expect`
    const again = p.index()
    await again.start()
    await again.adopt(snapshot)
    await again.run(Infinity)
    expect(again.externalFor('typescript').has('describe')).toBe(true)
    expect(again.externalFor('typescript').has('expect')).toBe(false)
  })

  it('R6: a file whose scrub stopped short (rules out of budget) is never saved as indexed', async () => {
    const p = project()
    const index = new ProjectIndex(
      {
        list: async () => Object.keys(FILES),
        read: async (rel) => FILES[rel]!,
        now: () => 0,
        hash,
      },
      async (rel) => (rel === 'src/ledger.ts' ? { partial: true } : undefined)
    )
    void p
    await index.start()
    await index.run(Infinity)
    expect(Object.keys(index.snapshot()!.files)).not.toContain('src/ledger.ts')
    expect(Object.keys(index.snapshot()!.files)).toContain('src/router.ts')
  })

  it('without a hash function there is no snapshot (the Claude Code plugin keeps its index in memory)', async () => {
    const index = new ProjectIndex(
      { list: async () => Object.keys(FILES), read: async (rel) => FILES[rel]!, now: () => 0 },
      async () => {}
    )
    await index.start()
    await index.run(Infinity)
    expect(index.snapshot()).toBeNull()
  })
})

describe('the saved index file', () => {
  const STAMP = 'engine 1.16.0 / guard 0.0.0'
  const RULES = 'rules-a'

  it('round-trips, and holds names and hashes only - no file text, no credential', async () => {
    const { snapshot } = await built({
      ...FILES,
      'src/keys.ts':
        'export const API_KEY = "AKIAIOSFODNN7EXAMPLE"\nexport const note = "hello literal text"\n',
    })
    const text = encodeSavedIndex(snapshot, {
      stamp: STAMP,
      rules: RULES,
      identifiers: ['LedgerQuayBook'],
    })
    expect(text).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(text).not.toContain('hello literal text')
    expect(
      decodeSavedIndex(text, { stamp: STAMP, rules: RULES }, new Set(['LedgerQuayBook']))
    ).toEqual(snapshot)
  })

  it('is absent when the map lost an identifier it recorded; kept when the map grew or renumbered', async () => {
    const { snapshot } = await built()
    const text = encodeSavedIndex(snapshot, {
      stamp: STAMP,
      rules: RULES,
      identifiers: ['LedgerQuayBook', 'routeQuayFees'],
    })
    const opts = { stamp: STAMP, rules: RULES }
    expect(decodeSavedIndex(text, opts, new Set(['LedgerQuayBook']))).toBeNull()
    expect(
      decodeSavedIndex(text, opts, new Set(['LedgerQuayBook', 'routeQuayFees', 'Extra']))
    ).not.toBeNull()
  })

  it('R5: an index that claims files but records no identifier is absent', async () => {
    const { snapshot } = await built()
    const text = encodeSavedIndex(snapshot, { stamp: STAMP, rules: RULES, identifiers: [] })
    expect(decodeSavedIndex(text, { stamp: STAMP, rules: RULES }, new Set(['Anything']))).toBeNull()
  })

  it.each([
    ['malformed', (t: string) => t.slice(0, 20)],
    [
      'another engine or guard version',
      (t: string) => t.replace(STAMP, 'engine 1.17.0 / guard 0.0.0'),
    ],
    ['other rules', (t: string) => t.replace(RULES, 'rules-b')],
    ['a future format', (t: string) => t.replace('"version":1', '"version":2')],
  ])('is absent when %s', async (_, spoil) => {
    const { snapshot } = await built()
    const text = encodeSavedIndex(snapshot, {
      stamp: STAMP,
      rules: RULES,
      identifiers: ['LedgerQuayBook'],
    })
    expect(
      decodeSavedIndex(text, { stamp: STAMP, rules: RULES }, new Set(['LedgerQuayBook']))
    ).not.toBeNull()
    expect(
      decodeSavedIndex(spoil(text), { stamp: STAMP, rules: RULES }, new Set(['LedgerQuayBook']))
    ).toBeNull()
  })
})

describe('Guard with a saved index', () => {
  let root: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'veilio-saved-index-')))
    mkdirSync(join(root, '.git'))
    for (const [rel, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true })
      writeFileSync(join(root, rel), text)
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (name === '.git' || name === '.veilio') return []
      return statSync(path).isDirectory() ? walk(path) : [relative(root, path)]
    })
  const io = (tracked: string[] = []): GuardIO => ({
    read: async (p) => readFileSync(p, 'utf8'),
    write: async (p, t) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, t)
    },
    exists: async (p) => existsSync(p),
    realPath: async (p) => (existsSync(p) ? realpathSync(p) : undefined),
    list: async () => [...walk(root), ...tracked],
  })
  const config = { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: 'test-stamp' } }
  const indexPath = () => join(root, '.veilio', 'index.json')

  async function indexedGuard(): Promise<Guard> {
    const g = new Guard(io(), config)
    await g.load(root)
    await g.indexProject(Date.now() + 60_000)
    return g
  }

  it('writes the index once the project is indexed and its names are saved, and a new guard adopts it', async () => {
    await indexedGuard()
    expect(existsSync(indexPath())).toBe(true)
    const next = new Guard(io(), config)
    await next.load(root)
    expect(next.index!.state).toBe('complete')
  })

  it('a map that lost a name makes the saved index absent: the next guard is cold', async () => {
    await indexedGuard()
    const mapPath = join(root, '.veilio', 'map.json')
    const stored = JSON.parse(readFileSync(mapPath, 'utf8'))
    const [placeholder] = Object.keys(stored.map).filter((p) => stored.map[p] === 'LedgerQuayBook')
    delete stored.map[placeholder!]
    writeFileSync(mapPath, JSON.stringify(stored))
    const next = new Guard(io(), config)
    await next.load(root)
    expect(next.index!.state).not.toBe('complete')
  })

  it('a committed .veilio/index.json stops the guard, as a committed map does', async () => {
    await indexedGuard()
    const next = new Guard(io(['.veilio/index.json']), config)
    await next.load(root)
    expect(next.stoppedReason).toMatch(/index\.json/)
  })

  it('a batch that sent a name to the quarantine writes no index: its file is not saved as indexed', async () => {
    // A name holding a credential destroyed this session is never minted into
    // the map; its file is indexed again later, so no index may claim it.
    const g = new Guard(io(), config)
    await g.load(root)
    g.destroyed.learn(['quaySecretValue42'])
    writeFileSync(join(root, 'src/leak.ts'), 'export function quaySecretValue42Handler() {}\n')
    await g.indexProject(Date.now() + 60_000)
    expect(existsSync(indexPath())).toBe(false)
  })

  it('R1: a quarantined name indexed again in the same session is never saved as indexed', async () => {
    const g = new Guard(io(), config)
    await g.load(root)
    g.destroyed.learn(['quaySecretValue42'])
    writeFileSync(join(root, 'src/leak.ts'), 'export function quaySecretValue42Handler() {}\n')
    await g.indexProject(Date.now() + 60_000)
    // A second batch scrubs the file again: its name is in the quarantine now,
    // so nothing new is added - and the file must still not be claimed.
    await g.indexFiles(['src/leak.ts', 'src/ledger.ts'], Date.now() + 60_000)
    await g.indexProject(Date.now() + 60_000)
    if (existsSync(indexPath())) {
      const saved = JSON.parse(readFileSync(indexPath(), 'utf8'))
      expect(Object.keys(saved.files)).not.toContain('src/leak.ts')
    }
  })

  it('R3: when git cannot say which .veilio files are committed, no saved index is adopted', async () => {
    await indexedGuard()
    // The committed-file check gives up (its wait ends first), while the index's
    // own listing still answers: the index must not be taken over.
    const slow: GuardIO = {
      ...io(),
      sleep: async () => {},
      list: async () => {
        await new Promise((r) => setTimeout(r, 20))
        return walk(root)
      },
    }
    const next = new Guard(slow, config)
    await next.load(root)
    expect(next.index!.state).not.toBe('complete')
  })

  it('R9: a batch that indexed nothing new does not rewrite the index', async () => {
    let writes = 0
    const counting: GuardIO = {
      ...io(),
      write: async (p, t) => {
        if (p.endsWith('index.json')) writes++
        mkdirSync(dirname(p), { recursive: true })
        writeFileSync(p, t)
      },
    }
    const g = new Guard(counting, config)
    await g.load(root)
    await g.indexProject(Date.now() + 60_000)
    const after = writes
    expect(after).toBeGreaterThan(0)
    await g.indexFiles(['src/ledger.ts'], Date.now() + 60_000)
    await g.indexProject(Date.now() + 60_000)
    expect(writes).toBe(after)
  })

  it('without the saved-index setting nothing is written or read (the Claude Code plugin)', async () => {
    const g = new Guard(io(), { rawOnly: [], mcpRestore: [] })
    await g.load(root)
    await g.indexProject(Date.now() + 60_000)
    expect(existsSync(indexPath())).toBe(false)
  })

  it('a credential in a file indexed in an earlier session is still redacted from a result in this one', async () => {
    writeFileSync(join(root, 'src/keys.ts'), 'export const API_KEY = "AKIAIOSFODNN7EXAMPLE"\n')
    await indexedGuard()
    const next = new Guard(io(), config)
    await next.load(root)
    const path = join(root, 'src/keys.ts')
    const content = readFileSync(path, 'utf8')
    const out = await next.afterTool(
      'Read',
      { tool: 'Read', file_path: path },
      {
        result: {
          type: 'text',
          file: { filePath: path, content, numLines: 1, startLine: 1, totalLines: 1 },
        },
      },
      Date.now() + 60_000
    )
    expect(JSON.stringify(out)).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })
})
