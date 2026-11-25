import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { nodeIO } from '../src/hook/node-io.ts'

// Spec 069 R2 and the review of T014a-b: the hook programs run in parallel
// (Copilot runs one turn's tools at once), so a file the guard writes is
// replaced whole - never read half-written - and is the user's alone.
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'veilio-node-io-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('writes by temp file and rename, mode 0600, leaving no temp file behind', async () => {
  const path = join(dir, '.veilio', 'index.json')
  await nodeIO.write(path, 'first')
  await nodeIO.write(path, 'second')
  expect(readFileSync(path, 'utf8')).toBe('second')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(readdirSync(join(dir, '.veilio'))).toEqual(['index.json'])
})

// Spec 069 T022j: what the core's search pass asks of the disk (spec 074), as
// the Claude Code plugin answers it: links followed, a missing path is no file.
it('isFile and fileSize: a file, a link to it, a folder, a missing path', async () => {
  mkdirSync(join(dir, 'secrets'))
  writeFileSync(join(dir, 'secrets', 'db_password'), 'xq9mk2plzrvnw7\n')
  symlinkSync(join(dir, 'secrets', 'db_password'), join(dir, 'link'))
  expect(await nodeIO.isFile!(join(dir, 'secrets', 'db_password'))).toBe(true)
  expect(await nodeIO.isFile!(join(dir, 'link'))).toBe(true)
  expect(await nodeIO.isFile!(join(dir, 'secrets'))).toBe(false)
  expect(await nodeIO.isFile!(join(dir, 'missing'))).toBe(false)
  expect(await nodeIO.fileSize!(join(dir, 'link'))).toBe(15)
  expect(await nodeIO.fileSize!(join(dir, 'missing'))).toBeUndefined()
})
