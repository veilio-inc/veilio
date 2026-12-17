// A `copilot` on PATH for the Copilot adapter's version check at session start
// (spec 069 FR-019, T022w): a shell script whose body the test chooses, in a
// folder put first on PATH. The setup file gives every test one that prints
// the verified version, so no test depends on the Copilot of the machine.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tmpdir } from 'node:os'

export function useCopilot(body: string): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'veilio-fake-copilot-'))
  const file = join(dir, 'copilot')
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  const saved = process.env.PATH
  process.env.PATH = `${dir}${delimiter}${saved ?? ''}`
  return () => {
    process.env.PATH = saved
  }
}
