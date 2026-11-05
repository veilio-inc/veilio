// What @veilio-inc/guard offers the CLI (spec 069 T019): which agent versions
// each adapter was verified on, where its hook program is, and the project
// index the hook programs take over, built once at install.
import { fileURLToPath } from 'node:url'
import { Guard } from './guard.ts'
import { nodeIO } from './hook/node-io.ts'
import { STAMP, hash } from './hook/stamp.ts'

/** The agent versions each adapter's recorded payloads came from (research R7). */
export const VERIFIED = { copilot: '1.0.105' } as const
/** Each agent's hook program answers within this; the install's own time limit is set well above it. */
export { DEADLINE_MS } from './hook/failclosed.ts'
export type GuardAgent = keyof typeof VERIFIED

const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'

/** The hook program an agent's hook configuration runs: `node <this> <agent>`. */
export function hookProgram(): string {
  return fileURLToPath(new URL(`./hook/main${EXT}`, import.meta.url))
}

/** Indexes the whole project into its map and saves the index the per-event
 *  hook programs take over (the 99 s they cannot spend per event, R2). */
export async function buildProjectIndex(
  cwd: string,
  home?: string
): Promise<{
  root: string
  state: string
  files: number
  stopped: string | null
  /** The index was saved for the hooks (a failed save only makes them slower). */
  saved: boolean
}> {
  const g = new Guard(nodeIO, { rawOnly: [], mcpRestore: [], savedIndex: { hash, stamp: STAMP } })
  await g.load(cwd, home)
  if (g.state === 'stopped')
    return { root: g.root, state: 'stopped', files: 0, stopped: g.stoppedReason, saved: false }
  if (g.state === 'off')
    return {
      root: g.root,
      state: 'off',
      files: 0,
      stopped: "the guard is turned off in this project's Veilio settings",
      saved: false,
    }
  await g.indexProject(Number.POSITIVE_INFINITY)
  return {
    root: g.root,
    state: g.index?.state ?? 'unavailable',
    files: g.index?.indexed.size ?? 0,
    stopped: g.index?.state === 'complete' ? null : 'the project could not be indexed',
    saved: g.index !== null && g.index !== undefined && !g.index.dirty,
  }
}
