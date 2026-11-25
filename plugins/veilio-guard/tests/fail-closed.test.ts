// Spec 033 US2: when the guard cannot do its job, nothing unscrubbed reaches
// the model, and the developer is told why. A timeout takes the same .catch
// path as a throw (next.error.kind is 'timeout'); the kit cannot force one
// without a ten-second busy loop, so COVERAGE.md states it without a test.
import { expect, test } from 'claude-code/testing'
import { PROMPT_FAILED } from '../vendor/guard/guard.ts'
import { CANARY, eventOf, mapFile, project, recorded, ROOT, STRIPE, res } from './helpers.ts'
import { COLD_FILES, DECLARED, GREP, TEST_RUN } from './fixtures/cold.ts'

test('a scrub that throws after the tool ran withholds the result', async ($, on) => {
  // Saving the new names fails after the Read ran: the hook throws past next.
  const read = recorded('Read')
  project(on, {}, { failWrite: (p) => p.endsWith('map.json') })
  on('tool.call', () => read.r)
  const out = await $.tool.call(eventOf(read))
  expect(out.deny).toContain('Veilio withheld this result: the guard failed')
  expect(JSON.stringify(out)).not.toContain(CANARY)
})

test('a guard that cannot load refuses the call before it runs', async ($, on) => {
  const read = recorded('Read')
  project(
    on,
    { [`${ROOT}/.veilio/map.json`]: mapFile({}) },
    { failRead: (p) => p.endsWith('map.json') }
  )
  let ran = false
  on('tool.call', () => {
    ran = true
    return read.r
  })
  const out = await $.tool.call(eventOf(read))
  expect(ran).toBe(false)
  expect(out.deny).toContain('Veilio withheld')
})

test('a prompt the guard cannot check is not sent', async ($, on) => {
  project(
    on,
    { [`${ROOT}/.veilio/map.json`]: mapFile({}) },
    { failRead: (p) => p.endsWith('map.json') }
  )
  let sent = false
  on('prompt.submit', (_, e) => {
    sent = true
    return { text: e.text }
  })
  const out = await $.prompt.submit({
    text: `about ${CANARY}`,
    wait: false,
    origin: { kind: 'user' },
  })
  expect(sent).toBe(false)
  expect(out.drop).toContain('not sent')
})

// Code review of d705b14 (6): a context element that is not text cannot be
// checked, so the prompt is not sent.
test('a prompt whose context holds something other than text is not sent', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({}) })
  let sent = false
  on('prompt.submit', (_, e) => {
    sent = true
    return { text: e.text }
  })
  const out = await $.prompt.submit({
    text: 'hello',
    context: ['fine', 42 as unknown as string],
    wait: false,
    origin: { kind: 'user' },
  })
  expect(sent).toBe(false)
  expect(out.drop).toBe(PROMPT_FAILED)
})

test('a reminder the guard cannot check is left out', async ($, on) => {
  project(
    on,
    { [`${ROOT}/.veilio/map.json`]: mapFile({}) },
    { failRead: (p) => p.endsWith('map.json') }
  )
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const out = await $.prompt.attachment({ type: 'edited_text_file', text: CANARY })
  expect(out.text).toBe(null)
})

test('an unreadable map stops the guard: every call refused, prompts dropped, until it is fixed', async ($, on) => {
  const read = recorded('Read')
  project(on, { [`${ROOT}/.veilio/map.json`]: '{ not json' })
  let ran = false
  on('tool.call', () => {
    ran = true
    return read.r
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  const out = await $.tool.call(eventOf(read))
  expect(ran).toBe(false)
  expect(out.deny).toContain('map at .veilio/map.json could not be read')
  const dropped = await $.prompt.submit({
    text: 'hello',
    wait: false,
    origin: { kind: 'user' },
  })
  expect(dropped.drop).toContain('stopped')
})

test('a map of an unknown version stops the guard rather than being read as empty', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: JSON.stringify({ version: 2, map: {} }) })
  on('tool.call', () => ({ result: 'x' }))
  const out = await $.tool.call({ tool: 'Bash', command: 'ls', description: 'x' })
  expect(out.deny).toContain('version')
})

test('a missing map is created on the first new name', async ($, on) => {
  const read = recorded('Read')
  const p = project(on)
  on('tool.call', () => read.r)
  await $.tool.call(eventOf(read))
  expect(p.files[`${ROOT}/.veilio/map.json`]).toContain(CANARY)
})

test('fields a tool list does not name are scrubbed too: a Bash edit diff', async ($, on) => {
  const bash = recorded('Bash')
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ __CLS__1: CANARY }) })
  on('tool.call', () => ({
    ...bash.r,
    result: { ...bash.r.result, bashEditDiff: `- class ${CANARY} {` },
  }))
  const out = await $.tool.call(eventOf(bash))
  expect(res(out).bashEditDiff).toBe('- class __CLS__1 {')
})

test('a secret left where the guard does not rewrite (an enum field) is caught by the last scan', async ($, on) => {
  const bash = recorded('Bash')
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({}) })
  on('tool.call', () => ({ ...bash.r, result: { ...bash.r.result, gitOperation: STRIPE } }))
  const out = await $.tool.call(eventOf(bash))
  expect(out.deny).toContain('a secret remained after masking')
  expect(JSON.stringify(out)).not.toContain(STRIPE)
})

test('another writer giving our placeholder a different name: masked again, never two names', async ($, on) => {
  const read = recorded('Read')
  const mapPath = `${ROOT}/.veilio/map.json`
  // Between the guard loading (no map yet) and saving, another program writes
  // a map whose __CLS__1 is a different class.
  const p = project(
    on,
    {},
    {
      inject: { path: mapPath, beforeExistsCall: 2, text: mapFile({ __CLS__1: 'OtherClass' }) },
    }
  )
  on('tool.call', () => read.r)
  const out = await $.tool.call(eventOf(read))
  const saved = JSON.parse(p.files[mapPath]).map
  expect(saved.__CLS__1).toBe('OtherClass')
  const mine = Object.keys(saved).find((k) => saved[k] === CANARY)!
  expect(mine).toBe('__CLS__2')
  expect(res(out).file.content).toContain('__CLS__2')
  expect(res(out).file.content).not.toContain('__CLS__1')
})

test("a skill's text is not sent while the guard is stopped", async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: '{ not json' })
  on('skill.prompt', (_, e) => ({ text: e.text }))
  const out = await $.skill.prompt({ skill: 'review', text: `Review ${CANARY}.` })
  expect(out.text).not.toContain(CANARY)
  expect(out.text).toContain('stopped')
})

test('another writer dropping our entries: the next save puts them back', async ($, on) => {
  const read = recorded('Read')
  const mapPath = `${ROOT}/.veilio/map.json`
  // The guard loads a map holding settledTotal; before it saves the Read's new
  // names, another program overwrites the file with a map that lacks it.
  const p = project(
    on,
    { [mapPath]: mapFile({ __VAR__1: 'settledTotal' }) },
    { inject: { path: mapPath, beforeExistsCall: 2, text: mapFile({ __FN__9: 'elsewhere' }) } }
  )
  on('tool.call', () => read.r)
  await $.tool.call(eventOf(read))
  const saved = JSON.parse(p.files[mapPath]).map
  expect(saved.__VAR__1).toBe('settledTotal')
  expect(saved.__FN__9).toBe('elsewhere')
  expect(Object.values(saved)).toContain(CANARY)
})

// Spec 050: on a project with no map, a result is masked by what it contains.
// A source file it names that cannot be indexed means the result is withheld:
// "no map yet" never means "pass through".
test('a result naming a source file the guard cannot index is withheld', async ($, on) => {
  project(on, { ...COLD_FILES }, { failRead: (p) => p.endsWith('/src/secrets.ts') })
  on('tool.call', () => TEST_RUN.r)
  const out = await $.tool.call(eventOf(TEST_RUN))
  expect(out.deny).toContain('Veilio withheld this result')
  expect(out.deny).toContain('could not read to check')
  // The reason reaches the model: it names no path, which can hold a project name.
  expect(out.deny).not.toContain('secrets')
  for (const name of DECLARED) expect(JSON.stringify(out)).not.toContain(name)
})

test('a search whose file cannot be indexed is withheld, not sent as found', async ($, on) => {
  project(on, { ...COLD_FILES }, { failRead: (p) => p.endsWith('/src/batch.ts') })
  on('tool.call', () => GREP.r)
  const out = await $.tool.call(eventOf(GREP))
  expect(out.deny).toContain('Veilio withheld this result')
  expect(JSON.stringify(out)).not.toContain('reconcileBatch')
})

// Spec 078 US6 (A#10, research R6): the host's $.fs.write takes no mode
// (T020), so a file the guard creates is written with no names in it first,
// made 0600 with chmod, checked, and only then given its content.
test('a new map and .gitignore are created without names, made 0600, then written', async ($, on) => {
  const read = recorded('Read')
  const p = project(on, {})
  on('tool.call', () => read.r)
  const out = await $.tool.call(eventOf(read))
  expect(JSON.stringify(out)).not.toContain(CANARY)
  const map = `${ROOT}/.veilio/map.json`
  const ignore = `${ROOT}/.veilio/.gitignore`
  expect(p.modes[map]).toBe(0o600)
  expect(p.modes[ignore]).toBe(0o600)
  const ops = p.ops.filter((o) => o.includes(map))
  expect(ops[0]).toBe(`write ${map} ${mapFile({})}`)
  expect(ops[1]).toBe(`chmod ${map}`)
  expect(ops.slice(2).some((o) => o.includes(CANARY))).toBe(true)
  // No name is ever written to a file that is not 0600.
  const ignoreOps = p.ops.filter((o) => o.includes(ignore))
  expect(ignoreOps.slice(0, 2)).toEqual([`write ${ignore} `, `chmod ${ignore}`])
})

test('a created map that stays readable by others after chmod stops the guard, and no name is written', async ($, on) => {
  const read = recorded('Read')
  const p = project(on, {}, { chmodIgnored: true })
  on('tool.call', () => read.r)
  const out = await $.tool.call(eventOf(read))
  expect(JSON.stringify(out)).not.toContain(CANARY)
  expect(p.writes.some((w) => w.text.includes(CANARY))).toBe(false)
  const band = await $.command.run({ command: 'veilio', args: '' })
  expect(band.text).toContain(
    'Veilio guard stopped: the map at .veilio/map.json is readable by other users, so Veilio will not write the real names there. Fix it, then start a new session. Every tool call is refused.'
  )
})

// Review round 1 item (c): a map that is already there, readable by others
// (an older guard's, or one copied in), is made 0600 when the guard loads.
test('an existing map readable by others is made 0600 when the guard loads', async ($, on) => {
  const read = recorded('Read')
  const map = `${ROOT}/.veilio/map.json`
  const p = project(on, { [map]: mapFile({ __CLS__1: CANARY }) })
  expect(p.modes[map]).toBeUndefined() // the stub's stat answers 644
  on('tool.call', () => read.r)
  const out = await $.tool.call(eventOf(read))
  expect(out.deny).toBeUndefined()
  expect(p.ops).toContain(`chmod ${map}`)
  expect(p.modes[map]).toBe(0o600)
})

test('an existing map that stays readable by others after chmod stops the guard', async ($, on) => {
  const read = recorded('Read')
  const map = `${ROOT}/.veilio/map.json`
  project(on, { [map]: mapFile({ __CLS__1: CANARY }) }, { chmodIgnored: true })
  let ran = false
  on('tool.call', () => {
    ran = true
    return read.r
  })
  const out = await $.tool.call(eventOf(read))
  expect(ran).toBe(false)
  expect(out.deny).toContain('is readable by other users')
  const band = await $.command.run({ command: 'veilio', args: '' })
  expect(band.text).toContain(
    'Veilio guard stopped: the map at .veilio/map.json is readable by other users, so Veilio will not write the real names there. Fix it, then start a new session. Every tool call is refused.'
  )
})

// Review round 2 #7: a map with no names in it is no reason to stop; the
// guard stops before it would write a name there instead.
const EMPTY_READABLE =
  'Veilio: .veilio/map.json is readable by other users and could not be made owner-only. It holds no names yet; Veilio will stop before it writes one there.'
test('an existing map with no names that cannot be made 0600 logs one line, and the guard stays on until a name would be written', async ($, on) => {
  const read = recorded('Read')
  const map = `${ROOT}/.veilio/map.json`
  const p = project(on, { [map]: mapFile({}) }, { chmodIgnored: true })
  let calls = 0
  on('tool.call', (_, e) =>
    e.tool === 'Read' ? read.r : (calls++, { result: { stdout: 'ok\n', stderr: '' } })
  )
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls', description: 'x' })
  expect(bash.deny).toBeUndefined()
  expect(p.logs.filter((l) => l === EMPTY_READABLE)).toHaveLength(1)
  const band = await $.command.run({ command: 'veilio', args: '' })
  expect(band.text).not.toContain('Veilio guard stopped')
  const out = await $.tool.call(eventOf(read))
  expect(JSON.stringify(out)).not.toContain(CANARY)
  expect(p.writes.some((w) => w.text.includes(CANARY))).toBe(false)
  const after = await $.command.run({ command: 'veilio', args: '' })
  expect(after.text).toContain('is readable by other users')
  expect(calls).toBe(1)
})

test('on Windows no chmod is run, and the map is written as before', async ($, on) => {
  const read = recorded('Read')
  const p = project(on, {}, { windows: true })
  on('tool.call', () => read.r)
  await $.tool.call(eventOf(read))
  expect(p.ops.some((o) => o.startsWith('chmod'))).toBe(false)
  expect(p.files[`${ROOT}/.veilio/map.json`]).toContain(CANARY)
})
