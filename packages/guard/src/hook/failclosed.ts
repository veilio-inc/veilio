// The one wrapper around every agent hook (spec 069 R5).
//
// Copilot and Codex let a tool's raw result through when a hook throws or
// runs past its time limit (live tests, 2026-11-02), so the guard cannot
// leave failure to the agent. failClosed runs the guard's work against its
// own deadline, set well inside each agent's limit, and turns anything other
// than a well-formed answer into "no": refuse before a tool, withhold after
// it, block a prompt. The answer never carries the error's message, which
// can quote the raw input it failed on.
//
// The race below can only preempt work that waits (a file read, a lock).
// Masking itself is synchronous, and a slow mask holds the thread past any
// timer here, so the hook program runs the guard in a worker thread and
// terminates it at the deadline (hook/main.ts); this wrapper is the inner
// layer of that, not the only one.

/** The guard's answer, before an adapter writes it in its agent's format
 *  (data-model.md). */
export type Answer =
  | { kind: 'allow' }
  | { kind: 'allow-with-args'; args: unknown }
  | { kind: 'refuse'; reason: string }
  | { kind: 'replace-result'; text: string }
  | { kind: 'restore-on-disk'; paths: string[]; text: string }
  | { kind: 'withhold'; reason: string }
  | { kind: 'prompt'; text: string }
  | { kind: 'block-prompt'; reason: string }

/** When the agent asks. `session-start` creates the session's state file
 *  (session-state.ts); nothing passes through it, so its only answer is allow.
 *  `tool-failed`: a tool ran and failed, and the agent takes no replacement
 *  for its error, so the only answer is allow; the files masked for the call
 *  are put back there. */
export type Moment =
  'session-start' | 'before-tool' | 'after-tool' | 'prompt' | 'turn-end' | 'tool-failed'

/** Inside each agent's own hook limit (Copilot 30 s by default, Codex 600 s,
 *  Antigravity 30 s), with room for the process to start and answer.
 *  Cursor's is set after its live test. */
export const DEADLINE_MS = { copilot: 5_000, codex: 25_000, antigravity: 20_000 } as const

export const FAILED =
  'Veilio could not check this safely, so it was not passed on. Nothing raw reached the model.'

/** The answers each moment may get (data-model.md). */
export const ALLOWED: Record<Moment, ReadonlySet<Answer['kind']>> = {
  'session-start': new Set(['allow']),
  'before-tool': new Set(['allow', 'allow-with-args', 'refuse']),
  'after-tool': new Set(['allow', 'replace-result', 'restore-on-disk', 'withhold']),
  prompt: new Set(['allow', 'prompt', 'block-prompt']),
  'turn-end': new Set(['allow']),
  'tool-failed': new Set(['allow']),
}

const isText = (v: unknown) => typeof v === 'string'

/** The fields each kind must carry: an answer of the right kind with a
 *  missing or odd field is as unsafe as a wrong kind. */
function wellFormed(a: Answer): boolean {
  switch (a.kind) {
    case 'allow':
      return true
    case 'allow-with-args':
      return a.args !== null && typeof a.args === 'object'
    case 'refuse':
    case 'withhold':
    case 'block-prompt':
      return isText(a.reason) && a.reason.length > 0
    case 'replace-result':
    case 'prompt':
      return isText(a.text)
    case 'restore-on-disk':
      return isText(a.text) && Array.isArray(a.paths) && a.paths.every(isText)
    default:
      return false
  }
}

/** The answer when anything goes wrong: never the original. */
export function safe(moment: Moment): Answer {
  // Nothing reaches the model at a session start; a start that failed leaves
  // no session file, and every later event fails closed on that.
  // Nothing reaches the model at a turn's end either, and nothing the guard
  // answers to a failed tool changes what the model reads.
  if (moment === 'session-start' || moment === 'turn-end' || moment === 'tool-failed')
    return { kind: 'allow' }
  if (moment === 'before-tool') return { kind: 'refuse', reason: FAILED }
  if (moment === 'after-tool') return { kind: 'withhold', reason: FAILED }
  return { kind: 'block-prompt', reason: FAILED }
}

export async function failClosed(
  moment: Moment,
  deadlineMs: number,
  work: () => Promise<Answer>
): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), deadlineMs)
  })
  try {
    const answer = await Promise.race([work(), late])
    // 'late', nothing, an unknown kind, or a kind this moment cannot answer with
    if (
      !answer ||
      typeof answer !== 'object' ||
      !ALLOWED[moment].has(answer.kind) ||
      !wellFormed(answer)
    )
      return safe(moment)
    return answer
  } catch {
    return safe(moment)
  } finally {
    clearTimeout(timer)
  }
}
