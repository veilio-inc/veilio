import { describe, expect, it } from 'vitest'

// A map grown any way but grow() throws here (review of 5347c7c).
;(globalThis as { __veilioStrictMaps?: boolean }).__veilioStrictMaps = true
import {
  ENV_NAME_WORDS,
  carriedForward,
  ownedMap,
  highSignal,
  NEVER_RESTORED,
  restoresNeverRestored,
  grow,
  Destroyed,
  destroyedValues,
  dropResidue,
  redactKnown,
  applyMap,
  NO_CONTEXT,
  restoreArgs,
  scrubSource,
  survivingSecrets,
  keyedRun,
  replaceCuts,
  encodedName,
} from '../../packages/guard/src/scrub.ts'

const SRC = `export class QuasarLedgerReconciler {
  reconcile(batchEntries: string[]): number {
    const settledTotal = batchEntries.length
    return settledTotal
  }
}
`
const STRIPE = 'sk_live_' + '51HbFakeFakeFake0123456789abcdefABCDEF'

describe('scrubSource: a source file the model reads', () => {
  it('masks the identifiers and reports the new map entries', () => {
    const r = scrubSource(SRC, {})
    expect(r.text).not.toContain('QuasarLedgerReconciler')
    expect(r.text).not.toContain('settledTotal')
    expect(Object.values(r.additions)).toEqual(
      expect.arrayContaining(['QuasarLedgerReconciler', 'settledTotal'])
    )
  })

  it('reuses the placeholders the map already has, and adds only what is new', () => {
    const first = scrubSource(SRC, {})
    const again = scrubSource(SRC, first.additions)
    expect(again.text).toBe(first.text)
    expect(again.additions).toEqual({})
  })

  it('redacts a credential irreversibly, and never puts it in the map', () => {
    const r = scrubSource(`const key = "${STRIPE}"\n`, {})
    expect(r.text).not.toContain(STRIPE)
    expect(JSON.stringify(r.additions)).not.toContain(STRIPE)
  })
})

describe('applyMap: output, search results and prompts', () => {
  const map = { __CLS__1: 'QuasarLedgerReconciler', __VAR__1: 'settledTotal' }

  it('replaces whole known names and adds nothing', () => {
    const out = applyMap(
      'src/ledger.ts:1: QuasarLedgerReconciler, settledTotal and settledTotals',
      map
    )
    expect(out).toBe('src/ledger.ts:1: __CLS__1, __VAR__1 and settledTotals')
  })

  it('replaces the longest name first', () => {
    expect(
      applyMap('QuasarLedgerReconcilerFactory', {
        ...map,
        __CLS__2: 'QuasarLedgerReconcilerFactory',
      })
    ).toBe('__CLS__2')
  })

  it('treats regular expression characters in a name literally', () => {
    expect(applyMap('a.b and axb', { __STR__1: 'a.b' })).toBe('__STR__1 and axb')
  })

  it('leaves lowercase words from string literals in output, and still masks identifiers and capitalised words', () => {
    // The scale run: a map built from a real repository holds the words of its
    // string literals (the, and, keep), and applied everywhere they turned a
    // git log into placeholders. Inside a source file the engine masks them
    // where they sit in a literal.
    expect(
      applyMap('keep the tarnwick and Placeholder', {
        __VAR__1: 'tarnwick',
        __STR__1: 'the',
        __STR__2: 'keep',
        __STR__3: 'Placeholder',
      })
    ).toBe('keep the __VAR__1 and __STR__3')
  })

  it('masks a capitalised one-word literal, and states the lowercase residual', () => {
    // Review finding: a client name written in a literal is capitalised and
    // stays masked. A lowercase one-word name (a surname, a codename) in a
    // literal reaches the model in output; COVERAGE.md says so.
    expect(applyMap('Contoso and kowalski', { __STR__1: 'Contoso', __STR__2: 'kowalski' })).toBe(
      '__STR__1 and kowalski'
    )
  })

  it('does not apply a name no language masks, which an older map may hold: length stays', () => {
    // Review finding: maps built before the engine kept `length` hold
    // `__VAR__3: length`, and applying them undid the fix.
    const old = { __VAR__1: 'batchEntries', __VAR__3: 'length' }
    expect(applyMap('batchEntries.length', old)).toBe('__VAR__1.length')
    expect(restoreArgs('x.__VAR__3', old).text).toBe('x.length')
  })

  it('masks a string-literal word shaped like a name: a table, a versioned route', () => {
    expect(
      applyMap('from customer_refunds via apiV2 and v2', {
        __STR__1: 'customer_refunds',
        __STR__2: 'apiV2',
        __STR__3: 'v2',
      })
    ).toBe('from __STR__1 via __STR__2 and __STR__3')
  })

  it('redacts a credential in output', () => {
    const out = applyMap(`STRIPE_SECRET_KEY=${STRIPE}\n`, {})
    expect(out).not.toContain(STRIPE)
    expect(out).toMatch(/__REDACTED_/)
  })

  it('removes a regulated number the map does not have (a PESEL), since output adds no entries', () => {
    const out = applyMap('customer pesel 44051401458 failed', {})
    expect(out).not.toContain('44051401458')
  })

  it('uses the placeholder for a regulated number the map already has', () => {
    expect(applyMap('pesel 44051401458', { __PESEL__1: '44051401458' })).toBe('pesel __PESEL__1')
  })
})

describe('survivingSecrets', () => {
  it('finds a credential in text and none in scrubbed text', () => {
    expect(survivingSecrets(`k=${STRIPE}`).length).toBeGreaterThan(0)
    expect(survivingSecrets(applyMap(`k=${STRIPE}`, {}))).toEqual([])
  })

  it('reads back every placeholder form the map holds, legacy ones included', () => {
    const map = { __P1__: 'Zx9kQ2mLpW', __S12__: 'Tr0ub4dor' }
    // Each placeholder stands for part of a credential written around it.
    expect(survivingSecrets('token: "__P1__q7Rt5vYb3nHc8dWw2Xx1"', map)).not.toEqual([])
    expect(survivingSecrets('password = "__S12__3xzQ"', map)).not.toEqual([])
  })

  it('reads a placeholder whole: one key is not read inside a longer one', () => {
    const map = { __VAR__12: 'a' }
    // `__VAR__1234567` is a placeholder the map does not hold, judged as it
    // stands; read as `a` and 34567 it would pass as a plain word.
    expect(survivingSecrets('password = "__VAR__1234567"', map)).not.toEqual([])
    expect(survivingSecrets('password = "__VAR__12"', map)).toEqual([])
  })

  it('leaves values masked on purpose masked', () => {
    const map = { __MANUAL__1: 'Tr0ub4dor3xzQ', __IBAN__1: 'GB82WEST12345698765432' }
    expect(survivingSecrets('password = "__MANUAL__1"', map)).toEqual([])
    expect(survivingSecrets('api_key = "__IBAN__1"', map)).toEqual([])
  })

  it('masks a large masked file in linear time', () => {
    const map: Record<string, string> = {}
    const lines: string[] = []
    for (let i = 1; i <= 16_000; i++) {
      map[`__VAR__${i}`] = `name${i}`
      lines.push(`const __VAR__${i} = __VAR__${i}`)
    }
    const text = lines.join('\n')
    const started = performance.now()
    applyMap(text, map)
    survivingSecrets(text, map)
    expect(performance.now() - started).toBeLessThan(10_000)
  })
})

describe('restoreArgs', () => {
  it('puts back placeholders only: a stray key in the map is not substituted', () => {
    // The guard's map reader checks values; its engine copy is what leaves a
    // word, a letter or a redaction token in the map alone.
    const stray = { fetch: 'send', a: 'X', __REDACTED_SECRET__: 'opened', __VAR__1: 'total' }
    expect(restoreArgs('fetch(__VAR__1) with a and __REDACTED_SECRET__', stray).text).toBe(
      'fetch(total) with a and __REDACTED_SECRET__'
    )
  })

  const map = { __CLS__1: 'QuasarLedgerReconciler', __VAR__1: 'settledTotal' }

  it('puts the real names back', () => {
    expect(restoreArgs('grep -rn __CLS__1 src', map)).toMatchObject({
      text: 'grep -rn QuasarLedgerReconciler src',
      unresolved: [],
      altered: [],
    })
  })

  it('reports a placeholder the map does not have', () => {
    expect(restoreArgs('const __VAR__9 = 1', map).unresolved).toEqual(['__VAR__9'])
  })

  it('reports a placeholder the model re-cased', () => {
    expect(restoreArgs('return __var__1', map).altered).toEqual(['__var__1'])
  })

  it('changes nothing else in the text: no comment is stripped', () => {
    const text = '// TODO: keep\n/** doc */\nconst a = __VAR__1\n'
    expect(restoreArgs(text, map).text).toBe('// TODO: keep\n/** doc */\nconst a = settledTotal\n')
  })
})

describe('redactKnown', () => {
  it('a 1 MB base64 blob holding a secret thousands of times is redacted fast and whole', () => {
    const secret = 'xk9mq2'
    const chunk = `${secret} AbCdEfGh0123456789+/ `
    const blob = chunk.repeat(Math.ceil(1_000_000 / chunk.length))
    const started = performance.now()
    const known = new Destroyed()
    known.learn([secret])
    const out = redactKnown(blob, known)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(out).not.toContain(secret)
  })

  it('the rest of a key a rule only partly took goes with it, in its slot and bare', () => {
    const core = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY12'
    const key = `${core}${'Zq8vB3nM1kL0pW-_'.repeat(14)}`
    const known = new Destroyed()
    const out = applyMap(`aws_secret_access_key = "${key}"\nlog: ${key} done\n`, {}, undefined, {
      known,
    })
    expect(out).not.toContain('Zq8vB3nM1kL0pW')
    expect(out).not.toContain('wJalrXUtn')
  })

  it('a value that repeats inside itself is found once per occurrence, fast', () => {
    const known = new Destroyed()
    known.learn(['a'.repeat(20)])
    const blob = 'a'.repeat(2_000_000)
    const started = performance.now()
    const out = redactKnown(blob, known)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(out).not.toContain('a'.repeat(20))
  })
})

describe('residue after a token', () => {
  it('a long run of tokens with no closing quote is read once', () => {
    const text = `x = "${'__REDACTED_SECRET_1__'.repeat(50_000)}`
    const started = performance.now()
    const out = dropResidue(text)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(out).toBe(text)
  })

  it('a megabyte of key characters after a token, with no quote, is left as it is', () => {
    const text = `x = "__REDACTED_SECRET_1__${'A'.repeat(1_000_000)}`
    expect(dropResidue(text)).toBe(text)
  })

  it('a quoted residue is still removed', () => {
    expect(applyMap('a = "__REDACTED_SECRET_1__3x"', {})).toBe('a = "__REDACTED_SECRET_1__"')
  })
})

describe('a value that overlaps itself', () => {
  it('every occurrence is found, overlapping ones too', () => {
    const known = new Destroyed()
    known.learn(['Qx7!Qx7!'])
    expect(redactKnown('pw Qx7!Qx7!Qx7! end', known)).toBe('pw __REDACTED_CREDENTIAL_1001__ end')
  })
})

describe('a periodic value in a long periodic run', () => {
  it('a megabyte of one letter, with that letter learned four times over, is one span', () => {
    const known = new Destroyed()
    known.learn(['aaaa'])
    const text = 'a'.repeat(1_000_000)
    const started = performance.now()
    const out = redactKnown(text, known)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(out).toBe('__REDACTED_CREDENTIAL_1001__')
  })

  it('too many separate occurrences fail closed', () => {
    const known = new Destroyed()
    known.learn(['Zq8vB3'])
    expect(() => redactKnown('Zq8vB3 '.repeat(200_000), known)).toThrow(/too many/)
  })
})

describe('a destroyed value too long to remove', () => {
  it('fails closed', () => {
    const known = new Destroyed()
    expect(() => known.learn(['k'.repeat(20_000)])).toThrow(/too long/)
    // Kept by its bounded prefix, so later texts holding it lose it too.
    expect(known.values.map((v) => v.length)).toEqual([16_384])
  })
})

describe('the end of a periodic run', () => {
  it('an occurrence that starts inside a run and crosses its end is removed', () => {
    // `..!..` repeats at shifts 3 and 4: after the run at 2 ends, another
    // occurrence starts inside it.
    const known = new Destroyed()
    known.learn(['..!..'])
    expect(redactKnown('x ..!...!.. y', known)).toBe('x __REDACTED_CREDENTIAL_1001__ y')
  })

  it('the same with a simple repeating value', () => {
    const known = new Destroyed()
    known.learn(['!?!?'])
    expect(redactKnown('x !?!?!?!. !?!? y', known)).toBe(
      'x __REDACTED_CREDENTIAL_1001__. __REDACTED_CREDENTIAL_1001__ y'
    )
  })
})

describe('a batch with one value too long', () => {
  it('the others are still kept, and the long one by its prefix', () => {
    const known = new Destroyed()
    const long = `${'k'.repeat(20_000)}`
    expect(() => known.learn([long, 'secretOne123', 'secretTwo456'])).toThrow(/too long/)
    expect(redactKnown('x secretOne123 secretTwo456 y', known)).toBe(
      'x __REDACTED_CREDENTIAL_1002__ __REDACTED_CREDENTIAL_1003__ y'
    )
    expect(redactKnown(`a ${'k'.repeat(16_384)} b`, known)).not.toContain('kkkk')
  })
})

describe('what the session learns', () => {
  it('a password that is one plain word is not learned', () => {
    const known = new Destroyed()
    applyMap('postgres://postgres:postgres@localhost:5432/app', {}, undefined, { known })
    expect(known.values).toEqual([])
  })

  it('a value the map holds is never learned', () => {
    const known = new Destroyed()
    applyMap(
      "session_token = 'acme_billing_session_token_v2'",
      { __STR__1: 'acme_billing_session_token_v2' },
      undefined,
      { known }
    )
    expect(known.values).toEqual([])
  })

  it('a learned value is removed wherever it appears, inside a longer word too', () => {
    const known = new Destroyed()
    known.learn(['Xk9mQ2vL7'])
    expect(redactKnown('a xXk9mQ2vL7 Xk9mQ2vL7y b', known)).toBe(
      'a x__REDACTED_CREDENTIAL_1001__ __REDACTED_CREDENTIAL_1001__y b'
    )
  })

  it('two secrets side by side are two tokens', () => {
    const known = new Destroyed()
    known.learn(['Qx7mK2pL9!', 'Rz8vB3nM1!'])
    expect(redactKnown('x Qx7mK2pL9!Rz8vB3nM1! y', known)).toBe(
      'x __REDACTED_CREDENTIAL_1001____REDACTED_CREDENTIAL_1002__ y'
    )
  })

  it('the last scan reads placeholders back without building a regex per map', () => {
    const map: Record<string, string> = {}
    for (let i = 1; i <= 500; i++) map[`__VAR__${i}`] = `name${i}`
    const Real = RegExp
    let built = 0
    globalThis.RegExp = new Proxy(Real, {
      construct(target, args) {
        built++
        return new target(...(args as [string, string?]))
      },
    }) as RegExpConstructor
    try {
      // A fresh copy per call, as afterTool and maskMessage pass one.
      for (let i = 0; i < 50; i++) survivingSecrets(`x = __VAR__${i + 1} y`, { ...map })
    } finally {
      globalThis.RegExp = Real
    }
    expect(built).toBe(0)
  })
})

describe('the learn bar, by example (reviews of da4ff84 and 7b930ad)', () => {
  const learnedFrom = (text: string) => {
    const known = new Destroyed()
    applyMap(text, {}, undefined, { known })
    return known
  }

  it('only values with structural signal are learned (research R4)', () => {
    for (const plain of [
      'required',
      'Required',
      'Configuration',
      'postgres',
      'root1234',
      'app_pass',
      'my-secret-pass',
      'Welcome2024',
      'sunshine2026',
    ])
      expect(learnedFrom(`password = "${plain}"`).values).toEqual([])
    for (const strong of ['S3cretpw!', 'Xk9mQ2vL7Zp'])
      expect(learnedFrom(`password = "${strong}"`).values).toContain(strong)
  })

  it('a learned value glued to a flag, run into another or inside a word is removed', () => {
    const known = learnedFrom('password = "S3cretpw!"\napi_key = "Zq8vB3nM1kL0"')
    expect(redactKnown('mysql -pS3cretpw! xS3cretpw!y S3cretpw!Zq8vB3nM1kL0', known)).not.toMatch(
      /S3cretpw|Zq8vB3nM1kL0/
    )
  })

  it('a weak password seen bare away from its assignment is not swept: the documented limit', () => {
    const known = learnedFrom('password = "my-secret-pass"')
    expect(redactKnown('echo my-secret-pass', known)).toBe('echo my-secret-pass')
  })

  it('a high-entropy value is removed inside a longer word', () => {
    const known = learnedFrom('password = "Xk9mQ2vL7Zp"')
    expect(redactKnown('xXk9mQ2vL7Zp', known)).toBe('x__REDACTED_CREDENTIAL_1001__')
  })
  it('a value made only of placeholders is never learned; one written against a placeholder is', () => {
    expect(learnedFrom('client_secret = "__VAR__1290__STR__3"').values).toEqual([])
    expect(learnedFrom('client_secret = "xQ7zW2vR9t__VAR__1"').values).toContain(
      'xQ7zW2vR9t__VAR__1'
    )
  })

  // Work queue e72: the value of a credential-named key the scanner does not
  // flag was redacted in place but never learned, so a bare copy later leaked.
  it('a strong value under a key that names a secret is learned and swept later', () => {
    for (const [first, value] of [
      ['DB_PASSWORD=xQ7zW2vR9tY4pLmN', 'xQ7zW2vR9tY4pLmN'],
      ['export API_TOKEN="x9Kq2LmZ7vRt4Wp"', 'x9Kq2LmZ7vRt4Wp'],
      ['{"secretKey": "Zq8vB3nM1kL0pW9x"}', 'Zq8vB3nM1kL0pW9x'],
      ['password: Tq7wLz2Rk9Vx', 'Tq7wLz2Rk9Vx'],
      ['SMTP_PASS=qzkvwpxmrtbn8274', 'qzkvwpxmrtbn8274'],
      ["privateKey: 'Hn4xQ8zLw2Vt'", 'Hn4xQ8zLw2Vt'],
      ['Server=db Password=Rv5kW9qLz3Xm', 'Rv5kW9qLz3Xm'],
      ['DB_PASSWORD_2=Fz6nB1qWx8Lk', 'Fz6nB1qWx8Lk'],
      ['API_TOKEN_V2="Gk3tP9sVz5Qm"', 'Gk3tP9sVz5Qm'],
      ['password2: Jd8rM4xNq2Wz', 'Jd8rM4xNq2Wz'],
      ['env:\n  - name: DB_PASSWORD\n    value: Hn4xQ8zLw2Vk', 'Hn4xQ8zLw2Vk'],
      ['db_password:\n  Rv5kW9qLz3Xp\n', 'Rv5kW9qLz3Xp'],
      ['<password>Wm3pX7rQk2Zt</password>', 'Wm3pX7rQk2Zt'],
      ['<add key="DbPassword">Wm3pX7rQk2Zq</add>', 'Wm3pX7rQk2Zq'],
    ]) {
      const known = new Destroyed()
      expect(applyMap(first!, {}, undefined, { known })).not.toContain(value)
      expect(known.values).toContain(value)
      const later = applyMap(`echo ${value}`, {}, undefined, { known })
      expect(later).toMatch(/^echo __REDACTED_CREDENTIAL_\d+__$/)
      // Inside a longer line and a longer word too; the match is exact-case.
      expect(
        applyMap(`url=https://h/?k=${value}&x=1 and x${value}y`, {}, undefined, { known })
      ).not.toContain(value)
      if (value !== value.toLowerCase())
        expect(applyMap(`echo ${value.toLowerCase()}`, {}, undefined, { known })).toBe(
          `echo ${value.toLowerCase()}`
        )
    }
  })

  it('one secret under a credential-named key reads as one token, in its slot and elsewhere', () => {
    const known = new Destroyed()
    expect(
      applyMap('DB_PASSWORD=xQ7zW2vR9tY4pLmN\nlogin xQ7zW2vR9tY4pLmN', {}, undefined, { known })
    ).toBe('DB_PASSWORD=__REDACTED_CREDENTIAL_1001__\nlogin __REDACTED_CREDENTIAL_1001__')
  })

  it('a value under a credential-named key is learned only when the scan would learn it', () => {
    // Weak, ordinary, short or path-shaped: at most redacted where it stands,
    // never swept elsewhere (founder decision #5, as `password = "..."` above).
    for (const plain of [
      'sunshine2026',
      'Welcome2024',
      'changeme',
      'true',
      '1',
      'postgres',
      'my-secret-pass',
      'root1234',
      '/run/secrets/db',
      'Xk9mQ',
    ]) {
      const known = new Destroyed()
      applyMap(`DB_PASSWORD=${plain}`, {}, undefined, { known })
      expect(known.values).toEqual([])
      expect(applyMap(`echo ${plain}`, {}, undefined, { known })).toBe(`echo ${plain}`)
    }
  })

  it('a strong value under a key that only contains a credential word is not learned', () => {
    // The key rule removes these where they stand; only a key that names a
    // secret carries its value through the session (code review of e72).
    for (const text of [
      'AUTH_PROVIDER=okta-prod-eu1x7Q',
      'auth_method: oauth2-pkce-v2Xq9',
      '{"tokenizer": "cl100k_baseXq9Z"}',
      '{"apiKeyName": "ci-runner-eu-west-1Xq9"}',
      'pass_through_tag=Xk9mQ2vL7Zp',
      '{"key": "a1b2c3d4e5f6Xq9Z"}',
      'Cache restored from key: node-cache-Linux-x64-9f8e7d6c5bXq',
      '{"sortKey": "Xk9mQ2vL7Zp"}',
      'primaryKey: Xk9mQ2vL7Zp',
      'keyboard_layout=Xk9mQ2vL7Zp',
      'author: Xk9mQ2vL7Zp',
      // A cursor or a flag, not a secret (security review of 0228a04).
      '{"NextToken": "Xk9mQ2vL7ZpQw"}',
      'nextPageToken: Xk9mQ2vL7ZpQw',
      'page_token=Xk9mQ2vL7ZpQw',
      'continuationToken: Xk9mQ2vL7ZpQw',
      'csrf_token=Xk9mQ2vL7ZpQw',
      'XSRF-TOKEN=Xk9mQ2vL7ZpQw',
      'is_secret: Xk9mQ2vL7ZpQw',
      'has_password: Xk9mQ2vL7ZpQw',
      // A bare key or token names no secret.
      '{"token": "Xk9mQ2vL7ZpQw"}',
    ]) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, []])
    }
  })

  it('a reference under a credential-named key is not learned, quoted or not', () => {
    for (const text of [
      'DB_PASSWORD="${DB_PASSWORD_V2}"',
      "API_TOKEN='${CI_JOB_TOKEN_X9}'",
      'DB_PASSWORD=${DB_PASSWORD_V2}',
      'password: "${{ secrets.DB_PASSWORD_V2 }}"',
      'DB_PASSWORD="$DB_PASSWORD_V2"',
      "DB_PASS = '%(db_pass_v2)s'",
      'DB_PASSWORD=%DB_PASSWORD_V2%',
      'DB_PASS: "#{dbPassV2}"',
      'password: "{{ db_password_v2 }}"',
    ]) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, []])
    }
  })

  it('a value that starts with $ or holds ${ or $( is a reference: removed in place, never learned', () => {
    // Conservative, the documented limit: a literal password that starts with
    // `$` is not carried forward (e72 closing review).
    for (const text of [
      'DB_PASS="$Kq9xQ2LmZ7vRt4Wp"',
      'DB_PASS="Kq9x${QLmZ7vRt4Wp"',
      'DB_PASS="${DB_PASSWORD_V2:-}"',
      'DB_PASS="${env:DB_PASSWORD_V2}"',
      'DB_PASS="$(vault read -field=pw db)"',
      'DB_PASS="Kq9x$(QLmZ7)vRt4Wp"',
      'API_TOKEN="$secretKeyFromVault2X"',
    ]) {
      const known = new Destroyed()
      const out = applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, []])
      expect([text, destroyedValues([text])]).toEqual([text, []])
      expect(out).toMatch(/^\w+="__REDACTED_CREDENTIAL_\d+__"$/)
    }
    // The scanner reads `password = "..."` by its own rule; these keys only
    // the key rule reads. A `$` inside a literal, not starting a reference, is a character.
    const known = new Destroyed()
    applyMap('DB_PASS="Kq9x$QLmZ7vRt4Wp"', {}, undefined, { known })
    expect(known.values).toEqual(['Kq9x$QLmZ7vRt4Wp'])
  })

  // Ship check 2 of e72: ordinary text the key rule removes in place, which
  // must not be swept from the rest of the session.
  const notLearned = (texts: readonly string[], ctx?: Parameters<typeof applyMap>[2]) => {
    for (const text of texts) {
      const known = new Destroyed()
      const out = applyMap(text, {}, ctx, { known })
      expect([text, known.values]).toEqual([text, []])
      expect([text, destroyedValues([text])]).toEqual([text, []])
      void out
    }
  }

  it("an environment variable's name as a key's value is not learned (founder decision 2)", () => {
    notLearned([
      'password: GITHUB_TOKEN_CI2',
      'password: SECRET_KEY_V2',
      'API_TOKEN=PROD_DB_PASSWORD_V2',
    ])
    // A value that is no variable's name still is.
    const known = new Destroyed()
    applyMap('password: X7K9A2_Q2LE4M8P', {}, undefined, { known })
    expect(known.values).toEqual(['X7K9A2_Q2LE4M8P'])
  })

  it('a checksum, hash or digest key names no secret', () => {
    notLearned([
      'checksum/secret: 8f3d2a9c41b7e6f05d1c3a8b9e2f4d6c7a1b0e3f5d8c2a4b6e9f1d3c5a7b8e0f',
      'secret_hash: 8f3d2a9c41b7e6f05d1c3a8b9e2f4d6c7a1b0e3f',
      'tokenDigest: 8f3d2a9c41b7e6f05d1c3a8b9e2f4d6c7a1b0e3f',
    ])
  })

  it("a lookup call's argument is a name, not a secret", () => {
    notLearned([
      "const s = await client.getSecret('stripe-key-v2Xq9Z')",
      'secret = client.get_secret("db-pw-v2Xq9Zk7")',
      'pw = keyring.get_password("my-service-v2Xq9", "bob")',
      "fetchToken('svc-tok-v2Xq9Zk7')",
      "loadApiKey('svc-key-v2Xq9Zk7')",
    ])
    // A call that sets one is given the secret.
    const known = new Destroyed()
    applyMap("setPassword('Xq9mK2pLzRvNw7')", {}, undefined, { known })
    expect(known.values).toEqual(['Xq9mK2pLzRvNw7'])
  })

  it('a lowercase kebab-case value reads as a resource name: removed in place, not learned', () => {
    notLearned([
      'password: db-password-v2',
      'API_TOKEN=postgresql-password-2',
      'password: x7k2q9-m4b8z1-r5v3n6',
    ])
  })

  it('an encrypted-property wrapper is never learned', () => {
    notLearned([
      'db.password=ENC(Xq9mK2pLzRvNw7Ab)',
      'password: ENC[AES256_GCM,data:Wb4nR8tLq2XzKm==,iv:Qx7mKpL9zRvNwTyB4hJ2aa==,type:str]',
      'DB_PASS: "ENC[Wb4nR8tLq2XzKmQx7mKp]"',
      // The scanner reads `password: '...'` by its own rule; DB_PASS only the key rule.
      "DB_PASS: '{cipher}AQBx7mKpL9zRvNwTyB4hJ2'",
    ])
  })

  it('an AWS resource name, KMS ciphertext or a Sealed Secret is never learned', () => {
    notLearned([
      'EncryptionKey: arn:aws:kms:eu-west-1:123456789012:key/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      'signingKey: "arn:aws:kms:us-east-1:123456789012:alias/Xq9mK2pLzRvNw7"',
      'DB_PASS: AQICAHhXq9mK2pLzRvNw7Ab3cD5fG6hJ0kQ8nB3x7Kq9LmZ2vRt4WpQ8nB3==',
      'DB_PASS: AQICAHjWb4nR8tLq2XzKmQx7mKpL9zRvNwTyB4hJ2aaPz6vT1yHq8LmNc',
      'encryptedData:\n  DB_PASS: AgBx7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3x7Kq9LmZ2vRt4WpQ8nB3',
    ])
  })

  it('Mule secure properties and a lowercase enc(...) are encrypted values, never learned', () => {
    notLearned(['DB_PASS: "![Xq9mK2pLzRvNw7AbQx7mKpL9z]"', 'DB_PASS=enc(Xq9mK2pLzRvNw7AbQx7mKp)'])
  })

  it('a bare secret key names a resource, not a secret; SECRET_KEY is one', () => {
    for (const text of ['secret: release-build-2026-x9Qz7', 'SECRET=Xq9mK2pLzRvNw7']) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, []])
    }
    for (const text of ['SECRET_KEY=Xq9mK2pLzRvNw7', 'APP_SECRET=Xq9mK2pLzRvNw7']) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, ['Xq9mK2pLzRvNw7']])
    }
  })

  it('a bare PWD is the working directory, not a password; DB_PWD is one', () => {
    for (const text of ['PWD=/srv/app/releases/20261105T1200Z', 'PWD=Xq9mK2pLzRvNw7']) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values]).toEqual([text, []])
    }
    const known = new Destroyed()
    applyMap('DB_PWD=Xq9mK2pLzRvNw7', {}, undefined, { known })
    expect(known.values).toEqual(['Xq9mK2pLzRvNw7'])
  })

  it('a value holding a redaction token is never learned: the key inside it keeps one token', () => {
    const ghp = 'ghp_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    const text = `GITHUB_TOKEN=${ghp}&x=1`
    const known = new Destroyed()
    // The whole value goes (what follows can be another credential); the
    // slot keeps the finding's own token.
    expect(applyMap(text, {}, undefined, { known })).toBe(
      'GITHUB_TOKEN=__REDACTED_CREDENTIAL_1001__'
    )
    expect(known.values.some((v) => v.includes('__REDACTED_'))).toBe(false)
    expect(destroyedValues([text]).some((v) => v.includes('__REDACTED_'))).toBe(false)
    expect(applyMap(`echo ${ghp}`, {}, undefined, { known })).toBe(
      'echo __REDACTED_CREDENTIAL_1001__'
    )
  })

  // Review of fe21d7e: what follows a token in the same value is removed with
  // it, and a clean literal beside a token is still learned.
  it('a credential after a token in the same value is never sent as written', () => {
    const ghp = 'ghp_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    for (const text of [
      `https://h/cb?access_token=${ghp}&client_secret=Kq9xQ2LmZ7vRt4Wp`,
      `SECRET_TOKENS=${ghp},Kq9xQ2LmZ7vRt4Wp`,
      `TOKEN_LIST=${ghp};Kq9xQ2LmZ7vRt4Wp`,
    ]) {
      const out = applyMap(text, {}, undefined, { known: new Destroyed() })
      expect([text, out.includes('Kq9xQ2LmZ7vRt4Wp')]).toEqual([text, false])
    }
  })

  it('a clean credential after a token in the same value is learned, and its slot is a fresh token', () => {
    const ghp = 'ghp_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    for (const text of [
      `API_TOKEN=${ghp},Kq9xQ2LmZ7vRt4Wp`,
      `https://h/cb?access_token=${ghp}&client_secret=Kq9xQ2LmZ7vRt4Wp`,
    ]) {
      const known = new Destroyed()
      const out = applyMap(text, {}, undefined, { known })
      expect([text, known.values.includes('Kq9xQ2LmZ7vRt4Wp')]).toEqual([text, true])
      // Two secrets went: the slot does not read as the ghp key alone.
      const ghpToken = applyMap(`echo ${ghp}`, {}, undefined, { known }).slice('echo '.length)
      expect([text, out.endsWith(`=${ghpToken}`)]).toEqual([text, false])
      expect(applyMap('later: Kq9xQ2LmZ7vRt4Wp', {}, undefined, { known })).not.toContain('Kq9x')
    }
  })

  // Review of 0742bd9: a part under its own key that names no secret is no
  // credential - the hostname, the build, the commit beside a password.
  it("a value's parts under keys that name no secret are not learned", () => {
    for (const [text, companion] of [
      [
        'DB_PASSWORD=Kq9xQ2LmZ7vRt4Wp;Host=pg-main-02.eu-west-1.rds;Port=5432',
        'pg-main-02.eu-west-1.rds',
      ],
      [
        'password=Kq9xQ2LmZ7vRt4Wp&build=Build2024x9Q&commit=a1b2c3d4e5f6a7b8c9d0',
        'a1b2c3d4e5f6a7b8c9d0',
      ],
      ['api_key=Kq9xQ2LmZ7vRt4Wp&sessionId=Usr_7Kx92Lm4', 'Usr_7Kx92Lm4'],
    ] as const) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values.includes(companion)]).toEqual([text, false])
      expect(applyMap(`later ${companion}`, {}, undefined, { known })).toBe(`later ${companion}`)
    }
  })

  it('a clean literal beside a token in the same value is learned', () => {
    const ghp = 'ghp_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    for (const text of [
      `DB_PASSWORD=Kq9xQ2LmZ7vRt4Wp,${ghp}`,
      `access_token=Kq9xQ2LmZ7vRt4Wp&next=${ghp}`,
    ]) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known })
      expect([text, known.values.includes('Kq9xQ2LmZ7vRt4Wp')]).toEqual([text, true])
      expect(known.values.some((v) => v.includes('__REDACTED_'))).toBe(false)
    }
  })

  it('a cursor, a sync or an idempotency token is no secret; a client secret is', () => {
    for (const key of [
      'PaginationToken',
      'syncToken',
      'resumeToken',
      'idempotencyToken',
      'cancellationToken',
      'changeToken',
      'cursorToken',
      'StartingToken',
      'skipToken',
      'deltaToken',
      'pagingToken',
      'resumptionToken',
      'afterToken',
      'scrollToken',
      'lockToken',
      'etagToken',
      'previousToken',
      'prevToken',
      'continueToken',
      'requestToken',
    ]) {
      const known = new Destroyed()
      applyMap(`{"${key}": "Xk9mQ2vL7ZpQw"}`, {}, undefined, { known })
      expect([key, known.values]).toEqual([key, []])
    }
    // A secret the scanner does not read by its key either: only a token
    // after these words is refused.
    // A client token is a credential (HashiCorp Vault's client_token).
    for (const key of [
      'client_secret',
      'client_pass',
      'changePass',
      'syncPassphrase',
      'client_token',
      'ClientToken',
    ]) {
      const known = new Destroyed()
      applyMap(`{"${key}": "Xk9mQ2vL7ZpQw"}`, {}, undefined, { known })
      expect([key, known.values]).toEqual([key, ['Xk9mQ2vL7ZpQw']])
    }
  })

  it("a slot whose short part is too weak to learn takes the whole value's token", () => {
    const known = new Destroyed()
    const out = applyMap('api_key=ab,Xq9mK2pLzRvNw7 and ab,Xq9mK2pLzRvNw7', {}, undefined, {
      known,
    })
    // The strong part is learned on its own too, so it is swept wherever it stands.
    expect(known.values).toEqual(['ab,Xq9mK2pLzRvNw7', 'Xq9mK2pLzRvNw7'])
    expect(out).toBe('api_key=__REDACTED_CREDENTIAL_1001__ and __REDACTED_CREDENTIAL_1001__')
  })

  it('in a code file only a quoted value is learned: a configuration line there is code', () => {
    for (const text of [
      '    self.secret_key = Xq9mK2pLzRvNw7',
      '    access_token = response_json_v2Xq9',
      'this.apiKey = Xq9mK2pLzRvNw7',
      'DB_PASSWORD=Xq9mK2pLzRvNw7',
    ]) {
      const known = new Destroyed()
      applyMap(text, {}, undefined, { known, code: true })
      expect([text, known.values]).toEqual([text, []])
      expect([text, destroyedValues([text], {}, undefined, undefined, { code: true })]).toEqual([
        text,
        [],
      ])
    }
    const known = new Destroyed()
    applyMap('    api_key = "Xq9mK2pLzRvNw7"', {}, undefined, { known, code: true })
    expect(known.values).toEqual(['Xq9mK2pLzRvNw7'])
    // The same line outside code is a configuration line.
    expect(destroyedValues(['    self.secret_key = Xq9mK2pLzRvNw7'])).toEqual(['Xq9mK2pLzRvNw7'])
  })

  it('a value under a credential-named key too long to sweep is redacted in place, never thrown on', () => {
    const value = 'Xk9mQ2vL7Zp'.repeat(1_600)
    expect(value.length).toBeGreaterThan(16_384)
    const known = new Destroyed()
    const out = applyMap(`DB_PASSWORD=${value}\n`, {}, undefined, { known })
    expect(out).toBe('DB_PASSWORD=__REDACTED_CREDENTIAL_1001__\n')
    expect(known.values).toEqual([])
    expect(destroyedValues([`DB_PASSWORD=${value}`])).toEqual([])
  })

  it('in code, a quoted value under a secret key is learned; an unquoted one never is', () => {
    const ts = { ...NO_CONTEXT, language: 'typescript' as const }
    for (const ctx of [undefined, ts]) {
      const known = new Destroyed()
      applyMap('const sessionToken = "Xk9mQ2vL7ZpQw"', {}, ctx, { known })
      expect(known.values).toEqual(['Xk9mQ2vL7ZpQw'])
      for (const text of [
        // An unquoted value of a code assignment is code (`rotateKeyV2`).
        'const password = xQ7zW2vR9tY4pLmN;',
        'const passKey = rotateKeyV2Xq9;',
        'const token = `user-${id}-v2x9Qz7`',
        'if (authMode === "oauth2-pkce-v2Xq9") {}',
      ]) {
        const none = new Destroyed()
        applyMap(text, {}, ctx, { known: none })
        expect([text, none.values]).toEqual([text, []])
        expect([text, destroyedValues([text])]).toEqual([text, []])
      }
    }
  })

  it('an unquoted pair is learned without what follows it in a URL or a connection string', () => {
    for (const [text, core] of [
      ['GET /cb?access_token=Pq7rT2wZx9Lm&state=1', 'Pq7rT2wZx9Lm'],
      ['Server=db;Password=Rv5kW9qLz3Xn;Database=app', 'Rv5kW9qLz3Xn'],
      ['opts api_key=Hb2nV6xKq8Zr,retry=3', 'Hb2nV6xKq8Zr'],
    ]) {
      const known = new Destroyed()
      const out = applyMap(text!, {}, undefined, { known })
      expect(out).not.toContain(core)
      expect(known.values).toContain(core)
      expect(applyMap(`token ${core} again`, {}, undefined, { known })).not.toContain(core)
      expect(destroyedValues([text!])).toContain(core)
    }
  })

  it('a value under a secret key that holds a redaction token is never learned', () => {
    // The provider key inside it is learned by its own rule; what is left
    // around its token fails the scanner's bar, so no check of its own.
    const text = `DB_PASSWORD="xQ7zW2vR9t${STRIPE}"`
    const known = new Destroyed()
    expect(applyMap(text, {}, undefined, { known })).not.toContain('xQ7zW2vR9t')
    expect(known.values.some((v) => v.includes('__REDACTED_'))).toBe(false)
    expect(destroyedValues([text]).some((v) => v.includes('__REDACTED_'))).toBe(false)
  })

  it('a value under a credential-named key that the map holds as a name is never learned', () => {
    const known = new Destroyed()
    const map = { __VAR__1: 'xQ7zW2vR9tY4pLmN' }
    expect(applyMap('DB_PASSWORD=xQ7zW2vR9tY4pLmN', map, undefined, { known })).toBe(
      'DB_PASSWORD=__VAR__1'
    )
    expect(known.values).toEqual([])
    expect(destroyedValues(['DB_PASSWORD=xQ7zW2vR9tY4pLmN'], map)).toEqual([])
  })

  it('a value under a credential-named key in one string of a result is swept from the others', () => {
    const texts = ['DB_PASSWORD=xQ7zW2vR9tY4pLmN', 'rotated xQ7zW2vR9tY4pLmN today']
    const known = new Destroyed()
    known.learn(destroyedValues(texts))
    expect(redactKnown(texts[1]!, known)).toBe('rotated __REDACTED_CREDENTIAL_1001__ today')
    // The token the pass over the first string gives it is the same one.
    expect(applyMap(texts[0]!, {}, undefined, { known, swept: true })).toBe(
      'DB_PASSWORD=__REDACTED_CREDENTIAL_1001__'
    )
    expect(destroyedValues(['DB_PASSWORD=sunshine2026'])).toEqual([])
  })
})

describe('a map that grows in place', () => {
  it('its new names defer to the map at once', () => {
    const map: Record<string, string> = { __CLS__1: 'X' }
    applyMap('a', map)
    grow(map, { __STR__9: 'Zq8vB3nM1kL0pW9xYc7dE6fG' })
    expect(applyMap('auth_token: "Zq8vB3nM1kL0pW9xYc7dE6fG"', map)).toContain('"__STR__9"')
  })
})

describe('a large map', () => {
  it('20,000 entries: masking many short texts never recounts the map', () => {
    const map: Record<string, string> = {}
    for (let i = 1; i <= 20_000; i++) map[`__VAR__${i}`] = `name${i}x`
    applyMap('warm', map)
    // As in a session: the strict check counts keys on purpose, so it is off.
    const g = globalThis as { __veilioStrictMaps?: boolean }
    g.__veilioStrictMaps = false
    try {
      const started = performance.now()
      for (let i = 0; i < 3_000; i++) applyMap(`call name${(i % 20_000) + 1}x now`, map)
      expect(performance.now() - started).toBeLessThan(4_000)
    } finally {
      g.__veilioStrictMaps = true
    }
  })
})

describe('the context fallback', () => {
  it('a hold that leaves a credential falls back to full masking before failing', async () => {
    const { Guard } = await import('../../packages/guard/src/guard.ts')
    const { MODEL_NOTE } = await import('../../packages/guard/src/ui.ts')
    const io = {
      read: async () => '',
      write: async () => undefined,
      exists: async () => false,
      realPath: async () => undefined,
      sleep: async () => undefined,
      list: async () => null,
    }
    // A hold path that leaves a credential behind, as a bug in it would.
    class Leaky extends Guard {
      override maskText(
        text: string,
        kind?: Parameters<InstanceType<typeof Guard>['maskText']>[1],
        scan?: Parameters<InstanceType<typeof Guard>['maskText']>[2]
      ): string {
        return text.includes('\u0000')
          ? `${super.maskText(text, kind, scan)} password = "Tr0ub4dor3xzQ"`
          : super.maskText(text, kind, scan)
      }
    }
    const g = new Leaky(io, { rawOnly: [], mcpRestore: [] })
    const out = g.applyContext(`# veilioGuard\n${MODEL_NOTE}`)
    expect(out).not.toContain('Tr0ub4dor3xzQ')
    expect(out).toContain('guard is on')
  })
})

describe('the kinds never restored', () => {
  it('are the same list for the last scan and for restores', () => {
    for (const base of NEVER_RESTORED) {
      const p = `${base}${base.endsWith('__') ? '' : '__'}7`
      const map = { [p]: 'AKIAQ7RZ2XKM4PLB8WNE' }
      // Kept masked by the last scan: read back, the key would be found…
      expect(survivingSecrets(`id ${p} end`, map)).toEqual([])
      expect(survivingSecrets('id AKIAQ7RZ2XKM4PLB8WNE end', map)).not.toEqual([])
      // …and refused on restore.
      expect(restoresNeverRestored('x', [p], map)).not.toBeNull()
    }
  })
})

describe('structural signal, by example (review of 5347c7c)', () => {
  const learned = (v: string) => {
    const known = new Destroyed()
    applyMap(`api_token = "${v}"`, {}, undefined, { known })
    return known.values.includes(v)
  }
  it('letters-only and separated tokens are learned and swept', () => {
    for (const v of ['xQzWvRtYpLmNbKjHgFdSaBcDeF', 'kSjdhf-KJhsdf-kjHSDk-fjhsdk']) {
      expect(highSignal(v)).toBe(true)
      expect(learned(v)).toBe(true)
    }
    const known = new Destroyed()
    known.learn(['xQzWvRtYpLmNbKjHgFdSaBcDeF'])
    expect(redactKnown('Bearer xQzWvRtYpLmNbKjHgFdSaBcDeF.', known)).not.toContain('xQzW')
  })
  it('identifiers and words are not', () => {
    for (const v of [
      'requiredFieldsConfiguration',
      'HelloWorldWide',
      'snake_case_identifier_name',
      'Hello World',
      '/usr/local/Lib',
      'https://example.org/Path',
    ])
      expect(highSignal(v)).toBe(false)
  })
})

describe('strict maps', () => {
  it('a map grown without grow() throws at the next read', () => {
    const map: Record<string, string> = { __CLS__1: 'Alpha' }
    applyMap('Alpha', map)
    map.__CLS__2 = 'Beta'
    expect(() => applyMap('Beta', map)).toThrow(/grow\(\)/)
  })
})

describe('structural signal, the second pass (review of 0ef312b)', () => {
  it('paths, URLs, versions and Windows paths never have it', () => {
    for (const v of [
      '/usr/lib/python3.11',
      'https://example.org/v2/Path',
      'v1.2.3-Beta.4',
      'C:\\Users\\Bob2',
      '/run/secrets/Client2',
    ])
      expect(highSignal(v)).toBe(false)
  })
  it('identifiers with a digit do not have it', () => {
    for (const v of ['Hello_World_2026', 'requiredFields2', 'Configuration2', 'Version_2_Release'])
      expect(highSignal(v)).toBe(false)
  })
  it('random-looking keys with digits do', () => {
    for (const v of ['xQ7zW2vR9tY4pLmN', 'S3cretpw!', 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY'])
      expect(highSignal(v)).toBe(true)
  })
  it('a word with a year after it is an identifier: Welcome2024 lands outside', () => {
    expect(highSignal('Welcome2024')).toBe(false)
  })
  it('one-letter camelCase pieces between words are part of the words', () => {
    expect(highSignal('getXOrYFromAToBNowPlease')).toBe(false)
    expect(highSignal('getXFromYToZWithQNow')).toBe(false)
    expect(highSignal('xQzWvRtYpLmNbKjHgFdSaBcDeF')).toBe(true)
  })
})

describe('owned maps (review of 0ef312b)', () => {
  it('a change that keeps the count is caught under strict maps', () => {
    const map: Record<string, string> = { __CLS__1: 'Alpha' }
    applyMap('Alpha', map)
    map.__CLS__1 = 'Gamma'
    expect(() => applyMap('Gamma', map)).toThrow(/grow\(\)/)
  })
  it('an owned map takes no write but through grow()', () => {
    const map = ownedMap({ __CLS__1: 'Alpha' })
    expect(() => {
      map.__CLS__2 = 'Beta'
    }).toThrow(/grow\(\)/)
    grow(map, { __CLS__2: 'Beta' })
    expect(map.__CLS__2).toBe('Beta')
  })
})

describe('punctuated tokens and references (review of 6b5d4b0, founder decision 2)', () => {
  const learned = (text: string, v: string) => {
    const known = new Destroyed()
    applyMap(text, {}, undefined, { known })
    return known.values.includes(v)
  }
  it('a base64 secret with / and + is learned and swept', () => {
    const v = 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'
    expect(learned(`aws_secret = "${v}"`, v)).toBe(true)
  })
  it('a three-part dotted bearer token is learned and swept', () => {
    const v = 'aB3dE5fG.hI9jK1lM.nO5pQ7rS'
    expect(learned(`Authorization: Bearer ${v}`, v)).toBe(true)
    const known = new Destroyed()
    applyMap(`Authorization: Bearer ${v}`, {}, undefined, { known })
    expect(redactKnown(`curl -H x${v}y`, known)).not.toContain('hI9jK1lM')
  })
  it('the path, URL and version shapes still are not', () => {
    for (const v of [
      '/usr/lib/python3.11',
      'https://example.org/v2/Path',
      'v1.2.3-Beta.4',
      'C:\\Users\\Bob2',
      '/run/secrets/Client2',
    ])
      expect(highSignal(v)).toBe(false)
  })
  // Round 3: under a credential key only `$NAME` and `${NAME}` are references;
  // a bare or quoted SCREAMING_CASE value is masked.
  it('an environment variable name used as a credential value is masked', () => {
    expect(applyMap(`const kinds = { 'google-api-key': 'GOOGLE_KEY' }`, {})).not.toContain(
      'GOOGLE_KEY'
    )
    expect(applyMap(`password = "AWS_SECRET_ACCESS_KEY"`, {})).not.toContain('AWS_SECRET')
    expect(survivingSecrets(`password = "AWS_SECRET_ACCESS_KEY"`)).toEqual([])
    expect(applyMap(`password = "DATABASE_URL"`, {})).not.toContain('DATABASE_URL')
    expect(applyMap(`secret = "STRIPE_SECRET_KEY"`, {})).not.toContain('STRIPE_SECRET_KEY')
    // Narrowed (review of f19df80): all caps alone is not a name.
    expect(applyMap(`password = "QXZRTPLMKWVBNHGF"`, {})).not.toContain('QXZRTPLMKWVBNHGF')
    expect(applyMap(`password = "ABCDEFGHQWERTZ"`, {})).not.toContain('ABCDEFGHQWERTZ')
    expect(applyMap(`password = "QXZRT_PLMKW_VBNHG"`, {})).not.toContain('QXZRT_PLMKW_VBNHG')
    expect(applyMap(`password = "ABCDEFGHIJKLMNOP_KEY"`, {})).not.toContain('ABCDEFGHIJKLMNOP')
    expect(applyMap(`password = "ABCDEFGHIJKLM_KEY"`, {})).not.toContain('ABCDEFGHIJKLM')
    // Review of 968b3b2: digits only at a segment's end, and it must not look random.
    expect(applyMap(`password = "X7K9A2_Q2LE4M8P"`, {})).not.toContain('X7K9A2_Q2LE4M8P')
    expect(applyMap(`password = "XA_QE_ZI_PO_KU_VE"`, {})).not.toContain('XA_QE_ZI_PO_KU_VE')
    expect(applyMap(`password = "AWS_REGION_2"`, {})).not.toContain('AWS_REGION_2')
    expect(applyMap(`secret = "API_KEY2"`, {})).not.toContain('API_KEY2')
    // A bearer token shaped like a name is a token still. (The engine's bearer
    // rule needs twenty characters; `Bearer ABCDEF_GHIJKL` it does not find.)
    expect(applyMap(`Authorization: Bearer ABCDEF_GHIJKL_MNOPQR`, {})).not.toContain(
      'ABCDEF_GHIJKL'
    )
    expect(survivingSecrets(`Authorization: Bearer GOOGLE_API_TOKEN_VALUE`)).not.toEqual([])
    // An all-caps value that looks random is a credential still.
    expect(applyMap(`password = "X7K9Q2LM4PZ8"`, {})).not.toContain('X7K9Q2LM4PZ8')
    // Review of d55d9e2: a long run of digits is a secret, not a version
    // number, and a name is mostly letters.
    expect(applyMap(`password = "KEY_83749201847362910473"`, {})).not.toContain(
      '83749201847362910473'
    )
    expect(applyMap(`password = "API_2024_0917_KEY"`, {})).not.toContain('API_2024_0917_KEY')
    expect(applyMap(`password = "PORT_8080"`, {})).not.toContain('PORT_8080')
    // One value per rule, each refused by that rule alone: a number segment
    // longer than four digits, two number segments, mostly digits.
    expect(applyMap(`password = "DATABASE_PASSWORD_839201"`, {})).not.toContain(
      'DATABASE_PASSWORD_839201'
    )
    expect(applyMap(`password = "RELEASE_SERVICE_2024_10"`, {})).not.toContain(
      'RELEASE_SERVICE_2024_10'
    )
    expect(applyMap(`password = "KEY_2024"`, {})).not.toContain('KEY_2024')
  })
})

describe('final review of 0ef312b..d55d9e2: reproduced leaks', () => {
  const carried = (text: string, v: string) => {
    const known = new Destroyed()
    applyMap(text, {}, undefined, { known })
    return known.values.includes(v) && !redactKnown(`bare ${v} again`, known).includes(v)
  }
  it('1: a dotted bearer, basic-auth or connection-string value is carried by its rule', () => {
    expect(carriedForward('bearer-token', 'Kq7.Zw3.Xv9.Rt2.Pm5.Ln8')).toBe(true)
    expect(
      carried('Authorization: Bearer Kq7.Zw3.Xv9.Rt2.Pm5.Ln8', 'Kq7.Zw3.Xv9.Rt2.Pm5.Ln8')
    ).toBe(true)
    expect(carriedForward('connection-string', 'v1.2.3-Beta.4')).toBe(true)
    expect(carriedForward('password-assignment', 'v1.2.3-Beta.4')).toBe(false)
  })
  it('2: a letters+digits value with few vowels is carried, words with a number are not', () => {
    for (const [text, v] of [
      ['password = "qzkvwpxmrtbn8274"', 'qzkvwpxmrtbn8274'],
      ['api_key = "8274qzkvwpxmrtbn"', '8274qzkvwpxmrtbn'],
      ['secret = "ZXKQWPMRTBVH2847"', 'ZXKQWPMRTBVH2847'],
    ])
      expect(carried(text, v)).toBe(true)
    for (const v of ['Configuration2', 'requiredFields2', 'Version_2_Release', 'Hello_World_2026'])
      expect(highSignal(v)).toBe(false)
  })
  it('3: an env-var name is made of known words; random letter blocks are redacted', () => {
    for (const v of ['XQAE_ZPOW_KIVR_TUYM', 'KXEQ_ZUVW_PYOT_RAIM_QOEX'])
      expect(applyMap(`password = "${v}"`, {})).not.toContain(v)
    // Round 3: a value under a credential key, a name's shape or not.
    for (const v of [
      'GOOGLE_KEY',
      'DATABASE_URL',
      'STRIPE_SECRET_KEY',
      'AWS_REGION_2',
      'PORT_8080',
    ])
      expect(applyMap(`password = "${v}"`, {})).not.toContain(v)
    expect(ENV_NAME_WORDS.has('SECRET')).toBe(true)
    expect(ENV_NAME_WORDS.size).toBeGreaterThanOrEqual(150)
  })
  it('5: one random segment after / or ./, or dotted random segments, are not paths', () => {
    for (const [text, v] of [
      ['password = "/Qm8x7Zr+Lk2Pw9aB3"', '/Qm8x7Zr+Lk2Pw9aB3'],
      ['password = "./Kq9xZ2mW7pR4tY"', './Kq9xZ2mW7pR4tY'],
      ['password = "Kq7.Zw3.Xv9.Rt2"', 'Kq7.Zw3.Xv9.Rt2'],
      // One segment is no path, even a word-like one; nor random segments
      // beside one word.
      ['password = "/aBcDeFgHiJkLmNoP"', '/aBcDeFgHiJkLmNoP'],
      ['password = "Kqzx7.Wmrt3.Lpvn9.Release"', 'Kqzx7.Wmrt3.Lpvn9.Release'],
      // Random segments with vowels enough, and a dashed key: no path either
      // (commit review of f9c46d4).
      ['password = "/Qaiv/EuXoBa/PiTaZuE9"', '/Qaiv/EuXoBa/PiTaZuE9'],
      ['password = "Lorem.AeIoBu.UxEvAi7"', 'Lorem.AeIoBu.UxEvAi7'],
      ['password = "aBecE1-iDebI4-kLemO3-pQusE4"', 'aBecE1-iDebI4-kLemO3-pQusE4'],
      ['api_key = "aBc1-dEf2-gHi3-jKl4"', 'aBc1-dEf2-gHi3-jKl4'],
    ])
      expect(carried(text, v)).toBe(true)
    for (const v of [
      '/usr/lib/python3.11',
      'v1.2.3-Beta.4',
      'https://example.org/v2/Path',
      'C:\\Users\\Bob2',
      '/run/secrets/Client2',
    ])
      expect(highSignal(v)).toBe(false)
  })
})

describe('the path rule fails closed (commit security review of 92c4ca2)', () => {
  const carried = (text: string, v: string) => {
    const known = new Destroyed()
    applyMap(text, {}, undefined, { known })
    return known.values.includes(v) && !redactKnown(`bare ${v} again`, known).includes(v)
  }
  it('a mixed-case part means not a path: the value is carried', () => {
    for (const v of [
      'aBecE1.iDebI4/kLemO3',
      '/Users/kLemO/iDebI2',
      'Lorem.kLemO.Ipsum7',
      'docs/iDebI/v2',
      // Short title-case parts that are no words.
      '/home/Qe/Ux/Ab9',
    ])
      expect(carried(`password = "${v}"`, v)).toBe(true)
  })
  it('a scheme or drive and one random segment is not a URL or a path', () => {
    expect(carried('password = "https://Kq7Zw3"', 'https://Kq7Zw3')).toBe(true)
    expect(carried('password = "https://Qwazyx9381"', 'https://Qwazyx9381')).toBe(true)
  })
  it('paths, URLs and versions of plain words still are not carried', () => {
    for (const v of [
      '/usr/lib/python3.11',
      'https://example.org/v2/Path',
      'v1.2.3-Beta.4',
      'C:\\Users\\Bob2',
      '/run/secrets/Client2',
    ])
      expect(highSignal(v)).toBe(false)
  })
})

// Spec 074 pass 2: one file's run of search lines, read as that file's text.
describe('keyedRun', () => {
  it('a k8s value on the line after its key is replaced where it stands, and learned', () => {
    const known = new Destroyed()
    const r = keyedRun(
      '  - name: DB_PASSWORD\n    value: qx7mkplzrvnwtyb',
      {},
      known,
      false,
      'yaml'
    )
    expect(r.text).toBe('  - name: DB_PASSWORD\n    value: __REDACTED_CREDENTIAL_1001__')
    expect(r.learned).toEqual(['qx7mkplzrvnwtyb'])
  })
  // The value of a key on its own line is the per-line masking's, as on main:
  // replaced here it would be read again, differently (half a template).
  it('a value whose key is on its own line is left in place, and still learned', () => {
    const r = keyedRun('db:\n  password: xk9mq2vl7zpqwr', {}, new Destroyed(), false)
    expect(r.text).toBe('db:\n  password: xk9mq2vl7zpqwr')
    expect(r.learned).toEqual(['xk9mq2vl7zpqwr'])
  })
  // Security review of bafafe8: left only where the per-line masking reads
  // the same span - same place, same value - never because the key's text
  // happens to be on the line.
  // Security review of 72e1e4c: a value over several lines is replaced on
  // each of its lines, so the run keeps its line count and is always written.
  it('a value that runs onto the next lines is replaced on every line, lines kept', () => {
    const r = keyedRun(
      '<password>xk9mq2vl7zpqwr\n  wb4nr8tlq2xzkm\npz6vt1yhq8lmnc</password>',
      {},
      new Destroyed(),
      false
    )
    expect(r.text).toBe(
      '<password>__REDACTED_CREDENTIAL_1001__\n  __REDACTED_CREDENTIAL_1001__\n__REDACTED_CREDENTIAL_1001__</password>'
    )
  })
  it("a line holding the key's text in a comment, its real key a line above: replaced", () => {
    const r = keyedRun(
      '  - name: DB_PASSWORD\n    value: qx7mkplzrvnwtyb # DB_PASSWORD',
      {},
      new Destroyed(),
      false,
      'yaml'
    )
    expect(r.text).toBe(
      '  - name: DB_PASSWORD\n    value: __REDACTED_CREDENTIAL_1001__ # DB_PASSWORD'
    )
  })
  it("the key's text in a comment before the value, its real key a line above: never shown", () => {
    // Here the line read alone gives the same value, so it is the per-line
    // masking's; together they hide it.
    const r = keyedRun(
      '<password>\n<!-- password -->xk9mq2vl7zpqwr</password>',
      {},
      new Destroyed(),
      false
    )
    for (const line of r.text.split('\n'))
      expect(applyMap(line, {})).not.toContain('xk9mq2vl7zpqwr')
  })
  it('the line is judged as printed: read another way there, both readings are replaced', () => {
    const body = "db:\n  password: \"{{ lookup('env', 'DB_PASS') }}\""
    // Unprefixed, the line reads the run's own value: left to it.
    expect(keyedRun(body, {}, new Destroyed(), false).text).toBe(body)
    // Behind its search prefix the line reads `{{ … }}` inside the quotes: the
    // run's `"{{ lookup('env'` and that together go.
    const r = keyedRun(body, {}, new Destroyed(), false, undefined, false, [
      'app.yaml:1:',
      'app.yaml:2:',
    ])
    expect(r.text).toMatch(/^db:\n {2}password: __REDACTED_CREDENTIAL_\d+__"$/)
  })
  it('the same place but a shorter value as printed: the whole value is replaced', () => {
    // Behind its prefix the line reads only `xk9` here; the run reads all three words.
    const r = keyedRun(
      'x: 1\npassword: xk9 mq2 vl7',
      {},
      new Destroyed(),
      false,
      undefined,
      false,
      ['a.yaml:1:', 'a.yaml:2:']
    )
    expect(r.text).toMatch(/^x: 1\npassword: __REDACTED_CREDENTIAL_\d+__$/)
  })
  it("everywhere: a value is replaced on its key's line too (a file named for its key)", () => {
    const r = keyedRun('db_password: hunter2hunter2', {}, new Destroyed(), false, undefined, true)
    expect(r.text).toBe('db_password: __REDACTED_CREDENTIAL_1001__')
  })
  it('in a code file an unquoted value is never learned; a quoted one is', () => {
    const r = keyedRun(
      '    self.secret_key = rotatekeyv2xq9\n    session_token = "xk9mq2vl7zpqwr"',
      {},
      new Destroyed(),
      true
    )
    expect(r.learned).toEqual(['xk9mq2vl7zpqwr'])
  })
  it('a weak value is replaced and not learned (decision #5)', () => {
    const r = keyedRun('x: 1\npassword:\n  sunshine2026', {}, new Destroyed(), false)
    expect(r.text).toBe('x: 1\npassword:\n  __REDACTED_CREDENTIAL_1001__')
    expect(r.learned).toEqual([])
  })
  it("references, encrypted values, ARNs, variables' names and kebab names are not learned", () => {
    const text = [
      'password: ${DB_PASSWORD}',
      'api_token: ENC(Xq9mK2pLzRvNw7Ab)',
      'secret_key: arn:aws:kms:us-east-1:123456789012:key/abcd',
      'db_password: PROD_DB_PASSWORD_V2',
      'passwordSecret: argocd-repo-creds-x7k',
    ].join('\n')
    expect(keyedRun(text, {}, new Destroyed(), false).learned).toEqual([])
  })
  it("only the key rule's values are replaced: a scanner finding outside one is left to the line masking", () => {
    const gh = 'ghp_' + 'Zq8vB3nM1kL0pW9xYc7dE6fG5hJ4kL3mN2pQ'
    const r = keyedRun(`note: ${gh}\npassword:\n  qx7mkplzrvnwtyb`, {}, new Destroyed(), false)
    expect(r.text.split('\n')[0]).toBe(`note: ${gh}`)
    expect(r.text.split('\n')[2]).toMatch(/^ {2}__REDACTED_CREDENTIAL_\d+__$/)
  })
  it('a value holding a finding is replaced whole, from where the finding stood', () => {
    const gh = 'ghp_' + 'Zq8vB3nM1kL0pW9xYc7dE6fG5hJ4kL3mN2pQ'
    const r = keyedRun(
      `x: 1\nGITHUB_TOKEN=${gh}&x=1\ny: 2`,
      {},
      new Destroyed(),
      false,
      undefined,
      true
    )
    expect(r.text).toMatch(/^x: 1\nGITHUB_TOKEN=__REDACTED_CREDENTIAL_\d+__\ny: 2$/)
  })
  it('a name the map holds is not a credential to remove', () => {
    const r = keyedRun(
      'password:\n  settledTotal',
      { __VAR__1: 'settledTotal' },
      new Destroyed(),
      false
    )
    expect(r.text).toBe('password:\n  settledTotal')
  })
})

// Security review of 72e1e4c: cuts that overlap are merged, never one dropped.
describe('replaceCuts', () => {
  it('a cut that starts inside the one before and runs past it: nothing of either is left', () => {
    expect(
      replaceCuts('k: aaaa bbbb cccc', [
        [3, 12, 'T1'],
        [8, 17, 'T2'],
      ])
    ).toBe('k: T1')
  })
  it('cuts given out of order are sorted first', () => {
    expect(
      replaceCuts('a=1 b=2', [
        [6, 7, 'T2'],
        [2, 3, 'T1'],
      ])
    ).toBe('a=T1 b=T2')
  })
  it("a cut over a line break replaces each line's piece and keeps the break and indentation", () => {
    expect(replaceCuts('k: abc\n  def\nx', [[3, 12, 'T']])).toBe('k: T\n  T\nx')
  })
  it('a cut that only touches the next is two cuts', () => {
    expect(
      replaceCuts('abcdef', [
        [0, 3, 'T1'],
        [3, 6, 'T2'],
      ])
    ).toBe('T1T2')
  })
})

// Spec 078 FR-018a: the whole of a result is scanned for encoded copies,
// however long it is (security review of the encoded-name check: a head and
// tail bound let the middle through).
describe('encodedName (spec 078)', () => {
  const map = { __CLS__1: 'PaymentGateway' }
  const line = `${btoa('class PaymentGateway {}')}\n`
  const filler = 'x'.repeat(1 << 20)
  it('takes an ordinary word for no name spelled backwards', () => {
    const short = { __VAR__1: 'elif', __VAR__2: 'esac', __VAR__3: 'spam', __CLS__4: 'QuillHarbor' }
    expect(encodedName('In this case the file maps less.', short)).toBeNull()
    // Every other name read backwards is one, and so is an encoded `elif`.
    expect(encodedName('the file robraHlliuQ', short)).toBe('QuillHarbor')
    expect(encodedName(`${btoa('if x: pass; elif y: pass')}\n`, short)).toBe('elif')
    expect(encodedName('e\nl\ni\nf\n', short)).toBe('elif')
  })
  it('finds a name encoded at either end of a long result', () => {
    expect(encodedName(line + filler + filler + filler, map)).toBe('PaymentGateway')
    expect(encodedName(filler + filler + filler + '\n' + line, map)).toBe('PaymentGateway')
  })
  it('finds a name encoded in the middle of a result over 2 MB', () => {
    expect(encodedName(filler + '\n' + line + filler + filler, map)).toBe('PaymentGateway')
  })
  it('finds a name encoded among binary bytes', () => {
    const bytes = (n: number) =>
      String.fromCharCode(...Array.from({ length: n }, (_, i) => (i * 7) % 32))
    const run = btoa(bytes(40) + 'PaymentGateway' + bytes(40) + '\u00ff\u00fe')
    expect(encodedName(`${run}\n`, map)).toBe('PaymentGateway')
    const hexRun = [...(bytes(30) + 'PaymentGateway' + bytes(30))]
      .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
      .join('')
    expect(encodedName(`${hexRun}\n`, map)).toBe('PaymentGateway')
  })
  it('scans 1 MB of ordinary output in linear time (reported, not asserted)', () => {
    const text = 'commit a1b2c3d4e5f60718 fix: totals in OrderLine\n'.repeat(20_000)
    const t = performance.now()
    expect(encodedName(text, map)).toBeNull()
    console.warn(`encodedName on ${text.length} bytes: ${(performance.now() - t).toFixed(1)} ms`)
    const capped = text.slice(0, 30_000)
    const u = performance.now()
    expect(encodedName(capped, map)).toBeNull()
    console.warn(`encodedName on ${capped.length} bytes: ${(performance.now() - u).toFixed(1)} ms`)
  })
})

// Spec 078 R3: the window scan over a removed credential's forms is linear;
// its time on 1 MB is reported, not asserted.
describe('Destroyed.reshaped (spec 078)', () => {
  const key = 'sk_live_' + '51HbFakeFakeFake0123456789abcdefABCDEF'
  it('finds a spaced slice and times 1 MB of ordinary output', () => {
    const d = new Destroyed()
    d.learn([key])
    expect(d.reshaped([...key.slice(10, 30)].join(' '))).toBe(true)
    expect(d.reshaped('fix: totals in OrderLine')).toBe(false)
    const text = 'commit a1b2c3d4e5f60718 fix: totals in OrderLine\n'.repeat(20_000)
    const t = performance.now()
    expect(d.reshaped(text)).toBe(false)
    console.warn(`reshaped on ${text.length} bytes: ${(performance.now() - t).toFixed(1)} ms`)
  })
})
