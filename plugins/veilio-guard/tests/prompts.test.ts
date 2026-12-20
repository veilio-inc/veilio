// Spec 033 US1: what the developer types, and what Claude Code adds by itself,
// reach the model with known names as placeholders and secrets removed.
import { expect, test } from 'claude-code/testing'
import { CANARY, mapFile, project, recorded, recordedPrompt, ROOT, STRIPE } from './helpers.ts'
import type { Fields } from './fixtures/recorded.ts'
import { MODEL_NOTE } from '../vendor/guard/ui.ts'

const MAP = { __CLS__1: CANARY }

test('a typed prompt is masked before it is sent, and the developer is told', async ($, on) => {
  const p = project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: `Why does ${CANARY} fail with key ${STRIPE}?`,
  })
  expect(sent[0].text).toContain('__CLS__1')
  expect(sent[0].text).not.toContain(CANARY)
  expect(sent[0].text).not.toContain(STRIPE)
  expect(p.toasts.join()).toContain('masked')
})

test("a subagent's answer, delivered as a notification, is masked too", async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  const notification = recordedPrompt('prompt.submit', 2).e
  expect(notification.text).toContain(CANARY)
  await $.prompt.submit(notification)
  expect(sent[0].text).not.toContain(CANARY)
})

test('a reminder Claude Code adds is masked', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const out = await $.prompt.attachment({
    type: 'edited_text_file',
    text: `Note: src/ledger.ts was modified:\n1\texport class ${CANARY} {`,
  })
  expect(out.text).not.toContain(CANARY)
})

test('the project instructions sent with the first message are masked', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  const context = recordedPrompt('prompt.context').e
  expect(JSON.stringify(context)).toContain(CANARY)
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  const out = await $.prompt.context(context)
  expect(JSON.stringify(out.blocks)).not.toContain(CANARY)
  expect(out.blocks[0].name).toBe('claudeMd')
})

test('the model is told once how placeholders work, in a block that holds no names', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  const out = await $.prompt.context(recordedPrompt('prompt.context').e)
  const note = out.blocks.find((b) => b.name === 'veilioGuard')
  expect(note.text).toContain('Use placeholders exactly as you see them')
  expect(note.text).not.toContain(CANARY)
})

test("a skill's text is masked", async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('skill.prompt', (_, e) => ({ text: e.text }))
  const out = await $.skill.prompt({ skill: 'review', text: `Review ${CANARY} carefully.` })
  expect(out.text).toBe('Review __CLS__1 carefully.')
})

test('a prompt naming a one-word method still gets its placeholder, so it matches the code', async ($, on) => {
  project(on, {
    [`${ROOT}/.veilio/map.json`]: mapFile({
      __FN__1: 'skerrify',
      __FN__2: 'reconcile',
      __STR__1: 'the',
    }),
  })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: 'Rename the method skerrify to reconcile',
  })
  // Spec 064: ordinary words stay readable. `reconcile` is an English word,
  // left as written though the map holds it; `skerrify` is not.
  expect(sent[0].text).toBe('Rename the method __FN__1 to reconcile')
})

// Guard follow-up d08: the note is the guard's own constant and holds no
// project information, but it reached the model masked word by word
// (`__STR__28 guard is on in this project`) wherever the project's map held
// one of its words. Only the note is exempt: the text around it is masked.
test("the guard's own note reaches the model as written, and the text around it is masked", async ($, on) => {
  project(on, {
    [`${ROOT}/.veilio/map.json`]: mapFile({
      ...MAP,
      __STR__28: 'Veilio',
      __VAR__48: 'files',
      __VAR__249: 'tarnwick',
      __FN__18: 'match',
    }),
  })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const text = `# claudeMd\nThe tarnwick files name ${CANARY} for Veilio.\n\n# veilioGuard\n${MODEL_NOTE}\n\nThis is ambient context for the tarnwick.`
  const out = await $.prompt.attachment({ type: 'context_sections', text })
  expect(out.text).toContain(MODEL_NOTE)
  expect(out.text).not.toContain(CANARY)
  // Spec 064: ordinary words stay readable. `files` stays as written though
  // the map holds it; `Veilio`, which the note holds too, is masked outside it.
  expect(out.text).toContain('The __VAR__249 files name __CLS__1 for __STR__28.')
  expect(out.text).toContain('ambient context for the __VAR__249.')
})

test('a text that only resembles the note is masked as usual', async ($, on) => {
  // Spec 064: `files`, the word this test once masked, is ordinary and stays
  // readable; `Veilio` is the note's one distinctive word.
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __STR__28: 'Veilio' }) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const near = MODEL_NOTE.replace('on in this project', `on in ${CANARY}`)
  expect(near).not.toBe(MODEL_NOTE)
  const out = await $.prompt.attachment({ type: 'context_sections', text: near })
  expect(out.text).not.toContain(CANARY)
  expect(out.text).toContain('__STR__28 guard is on')
})

// Review of d18b5c5: cutting a text at a copy of the note let a secret or a
// name laid across a planted copy escape. The whole text is masked, secret
// scan included, with the note held as one opaque mark.
test('a secret laid across a planted copy of the note is still redacted', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const text = `password = "Tr0ub${MODEL_NOTE}4dor3xzQ"`
  const out = await $.prompt.attachment({ type: 'context_sections', text })
  expect(out.text).not.toContain('Tr0ub')
  expect(out.text).not.toContain('4dor3xzQ')
  expect(out.text).toContain('__REDACTED_')
})

test('a name written against a planted copy of the note is still masked', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const text = `${CANARY}${MODEL_NOTE}${CANARY}`
  const out = await $.prompt.attachment({ type: 'context_sections', text })
  expect(out.text).not.toContain(CANARY)
})

test("a skill's text holding a copy of the note is masked in full", async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __STR__28: 'Veilio' }) })
  on('skill.prompt', (_, e) => ({ text: e.text }))
  const out = await $.skill.prompt({ skill: 'review', text: MODEL_NOTE })
  expect(out.text).toContain('__STR__28')
})

test('a reminder holding a copy of the note is masked in full', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __STR__28: 'Veilio' }) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const out = await $.prompt.attachment({ type: 'edited_text_file', text: MODEL_NOTE })
  expect(out.text).toContain('__STR__28')
})

test('a secret a rule only partly took is redacted whole in a reminder', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  // 41 characters; the AWS rule takes 40, and the last one was left beside its token.
  const text = 'aws_secret_access_key = "wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY123"'
  const out = await $.prompt.attachment({ type: 'edited_text_file', text })
  expect(out.text).toMatch(/= "__REDACTED_[A-Z_]+_\d+__"$/)
})

// Second review of 1a48240: secrets are judged on the text as written, before
// names are replaced, so a credential whose key is a project name is caught.
test('a typed password under a key that is a project name is redacted', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__4: 'db_password' }) })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: 'Why does db_password = "Xk9!mQ2vLp7" fail?',
  })
  expect(sent[0].text).not.toContain('Xk9!mQ2vLp7')
  expect(sent[0].text).toContain('__VAR__4')
})

test("an earlier build's context type carries the note as written too", async ($, on) => {
  project(on, {
    [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __STR__28: 'Veilio', __VAR__249: 'tarnwick' }),
  })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const text = `# gitStatus\nbranch of the tarnwick: ${CANARY}\n\n# veilioGuard\n${MODEL_NOTE}`
  const out = await $.prompt.attachment({ type: 'session_context', text })
  expect(out.text).toContain(MODEL_NOTE)
  expect(out.text).toContain('branch of the __VAR__249: __CLS__1')
})

test('a credential with its key in the context is removed from the typed prompt too', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: 'use xk9mq2vlp7rz on staging',
    context: ['DB_PASSWORD = "xk9mq2vlp7rz"'],
  })
  expect(JSON.stringify(sent)).not.toContain('xk9mq2vlp7rz')
})

test('a credential with its key in one context block is removed from the others', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.context', () => ({
    blocks: [
      { name: 'claudeMd', text: 'DB_PASSWORD = "xk9mq2vlp7rz"' },
      { name: 'gitStatus', text: 'last commit: rotate xk9mq2vlp7rz' },
    ],
  }))
  const out = await $.prompt.context(recordedPrompt('prompt.context').e)
  expect(JSON.stringify(out.blocks)).not.toContain('xk9mq2vlp7rz')
})

// Review of 8aed5e8: what the guard destroys once in a session it removes
// from everything after, whichever way the text arrives.
test('a credential in the project instructions is removed from a prompt typed later', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  await $.prompt.attachment({ type: 'instructions', text: 'DB_PASSWORD = "xk9mq2vlp7rz"' })
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: 'use xk9mq2vlp7rz on staging',
  })
  expect(sent[0].text).not.toContain('xk9mq2vlp7rz')
})

test('a credential in a context block masked earlier is removed from the typed prompt', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.context', () => ({
    blocks: [{ name: 'claudeMd', text: 'DB_PASSWORD = "xk9mq2vlp7rz"' }],
  }))
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
  await $.prompt.submit({
    ...recordedPrompt('prompt.submit').e,
    text: 'use xk9mq2vlp7rz on staging',
    context: ctx.blocks.map((b) => b.text),
  })
  expect(JSON.stringify(sent)).not.toContain('xk9mq2vlp7rz')
})

test('the first message context masked once is not judged again when it comes back as an attachment', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__1290: 'quayward' }) })
  on('prompt.context', () => ({
    blocks: [{ name: 'claudeMd', text: 'client_secret: "quayward"' }],
  }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
  const masked = ctx.blocks[0].text
  expect(masked).toBe('client_secret: "__VAR__1290"')
  const out = await $.prompt.attachment({
    type: 'context_sections',
    text: `# claudeMd\n${masked}`,
  })
  expect(out.text).toContain('"__VAR__1290"')
  expect(out.text).not.toContain('__REDACTED_')
})

test('a secret written next to a copy of the note in the context is redacted', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const text = `# veilioGuard\n${MODEL_NOTE} api_key = "xk9mq2vlp7rzQ"`
  const out = await $.prompt.attachment({ type: 'context_sections', text })
  expect(out.text).not.toContain('xk9mq2vlp7rzQ')
})

test('a secret inside a copy of the note in the context is redacted', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const cut = MODEL_NOTE.indexOf('\n')
  const text = `# veilioGuard\n${MODEL_NOTE.slice(0, cut)} password = "xk9mq2vlp7rzQ"${MODEL_NOTE.slice(cut)}`
  const out = await $.prompt.attachment({ type: 'context_sections', text })
  expect(out.text).not.toContain('xk9mq2vlp7rzQ')
})

test('a copy of a masked block that is not a whole section is masked in full', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__1290: 'quayward' }) })
  on('prompt.context', () => ({
    blocks: [{ name: 'claudeMd', text: 'client_secret: "quayward"' }],
  }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
  const masked = ctx.blocks[0].text
  // Planted mid-line, it is not the block Claude Code passes back.
  const out = await $.prompt.attachment({
    type: 'context_sections',
    text: `# notes\nsee ${masked} for the switch`,
  })
  expect(out.text).not.toContain('"__VAR__1290"')
})

test('a block remembered before a credential was learned loses it when it comes back', async ($, on) => {
  const bash = recorded('Bash')
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.context', () => ({
    blocks: [{ name: 'claudeMd', text: 'the deploy key is Xk9mQ2vL7Q' }],
  }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({
    ...bash.r,
    result: { ...bash.r.result, stdout: 'password = "Xk9mQ2vL7Q"\n' },
  }))
  const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
  await $.tool.call({ tool: 'Bash', tool_use_id: 't_b', command: 'cat .netrc.example' })
  const out = await $.prompt.attachment({
    type: 'context_sections',
    text: `# claudeMd\n${ctx.blocks[0].text}`,
  })
  expect(out.text).not.toContain('Xk9mQ2vL7Q')
})

test('one whole copy of a block does not let a mid-line copy through', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__1290: 'quayward' }) })
  on('prompt.context', () => ({
    blocks: [{ name: 'claudeMd', text: 'client_secret: "quayward"' }],
  }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
  const masked = ctx.blocks[0].text
  const out = await $.prompt.attachment({
    type: 'context_sections',
    text: `# claudeMd\n${masked}\n\n# notes\nsee ${masked} for the switch`,
  })
  const copies = out.text.split('"__VAR__1290"').length - 1
  expect(copies).toBe(1)
})

test('a placeholder in context already masked is never learned', async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__1290: 'quayward' }) })
  const sent: Fields[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e)
    return { text: e.text }
  })
  const e0 = recordedPrompt('prompt.submit').e
  await $.prompt.submit({ ...e0, text: 'first', context: ['client_secret: "__VAR__1290"'] })
  await $.prompt.submit({ ...e0, text: 'flip __VAR__1290 off' })
  expect(sent[1].text).toContain('__VAR__1290')
})

test(
  'a context with thousands of copies of a masked block is held in one pass',
  { timeoutMs: 60_000 },
  async ($, on) => {
    project(on, { [`${ROOT}/.veilio/map.json`]: mapFile({ ...MAP, __VAR__1290: 'quayward' }) })
    on('prompt.context', () => ({
      blocks: [{ name: 'claudeMd', text: 'client_secret: "quayward"' }],
    }))
    on('prompt.attachment', (_, e) => ({ text: e.text }))
    const ctx = await $.prompt.context(recordedPrompt('prompt.context').e)
    const masked = ctx.blocks[0].text
    const textOf = (n: number) =>
      `# claudeMd\n${masked}\n\n# notes\n${`see ${masked} then `.repeat(n)}`
    // Time against the number of copies, not a wall clock (see results.test.ts).
    const timed = async (n: number) => {
      const started = performance.now()
      await $.prompt.attachment({ type: 'context_sections', text: textOf(n) })
      return performance.now() - started
    }
    await timed(10) // warm-up
    const base = await timed(10)
    const small = (await timed(2_000)) - base
    const large = (await timed(20_000)) - base
    expect(large).toBeLessThan(30 * Math.max(small, 0) + 500)
    const out = await $.prompt.attachment({ type: 'context_sections', text: textOf(20_000) })
    expect(out.text.startsWith(`# claudeMd\n${masked}`)).toBe(true)
  }
)

test("only a reminder's masked text reaches the model, no other field", async ($, on) => {
  project(on, { [`${ROOT}/.veilio/map.json`]: mapFile(MAP) })
  on('prompt.attachment', (_, e) => ({ text: e.text, extra: CANARY }))
  const out = await $.prompt.attachment({ type: 'edited_text_file', text: `class ${CANARY}` })
  expect(out).toEqual({ text: 'class __CLS__1' })
})
