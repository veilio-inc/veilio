import { afterEach, expect, it } from 'vitest'
import { useHome } from './fixtures/temp-home.ts'

// 069 T022z7: a test's temporary home must leave the environment as it was.
// `process.env.HOME = undefined` sets the text "undefined", a folder name.
const saved = [process.env.HOME, process.env.USERPROFILE]
afterEach(() => {
  for (const [i, name] of (['HOME', 'USERPROFILE'] as const).entries())
    if (saved[i] === undefined) delete process.env[name]
    else process.env[name] = saved[i]
})

it('points HOME and USERPROFILE at the folder, and puts back what they were', () => {
  process.env.HOME = '/launch/home'
  delete process.env.USERPROFILE
  const restore = useHome('/tmp/x')
  expect([process.env.HOME, process.env.USERPROFILE]).toEqual(['/tmp/x', '/tmp/x'])
  restore()
  expect(process.env.HOME).toBe('/launch/home')
  expect('USERPROFILE' in process.env).toBe(false)
})
