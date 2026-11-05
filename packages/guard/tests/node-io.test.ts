import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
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
