/** Points HOME and USERPROFILE at `dir` for a test that runs the guard, which
 *  keeps files under the home folder. The function returned puts back what
 *  they were: a variable that was unset is deleted, not set to the text
 *  "undefined" (069 T022z7). */
export function useHome(dir: string): () => void {
  const names = ['HOME', 'USERPROFILE'] as const
  const saved = names.map((name) => process.env[name])
  for (const name of names) process.env[name] = dir
  return () => {
    for (const [i, name] of names.entries())
      if (saved[i] === undefined) delete process.env[name]
      else process.env[name] = saved[i]
  }
}
