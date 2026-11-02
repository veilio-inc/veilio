// The one wrapper around every agent hook (spec 069 R5).
//
// Copilot and Codex let a tool's raw result through when a hook throws or
// runs past its time limit (live tests, 2026-11-02), so the guard cannot
// leave failure to the agent. failClosed runs the guard's work against its
// own deadline, set well inside each agent's limit, and turns anything other
// than a well-formed answer into "no": refuse before a tool, withhold after
// it, block a prompt. The answer never carries the error's message, which
// can quote the raw input it failed on.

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

export type Moment = 'before-tool' | 'after-tool' | 'prompt'

/** Inside each agent's own hook limit (Copilot 30 s by default, Codex 600 s,
 *  Antigravity 30 s), with room for the process to start and answer.
 *  Cursor's is set after its live test. */
export const DEADLINE_MS = { copilot: 5_000, codex: 25_000, antigravity: 20_000 } as const

export const FAILED =
  'Veilio could not check this safely, so it was not passed on. Nothing raw reached the model.'

const ALLOWED: Record<Moment, ReadonlySet<Answer['kind']>> = {
  'before-tool': new Set(['allow', 'allow-with-args', 'refuse']),
  'after-tool': new Set(['allow', 'replace-result', 'restore-on-disk', 'withhold']),
  prompt: new Set(['allow', 'prompt', 'block-prompt']),
}

function safe(moment: Moment): Answer {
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
    if (!answer || typeof answer !== 'object' || !ALLOWED[moment].has(answer.kind))
      return safe(moment)
    return answer
  } catch {
    return safe(moment)
  } finally {
    clearTimeout(timer)
  }
}
