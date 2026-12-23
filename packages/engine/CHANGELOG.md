# Changelog

## [1.19.5](https://github.com/veilio-inc/veilio/compare/engine-v1.19.4...engine-v1.19.5) (2026-12-23)

### Fixes

* **engine:** text beside an ordinary word is not redacted as a credential ([614220f](https://github.com/veilio-inc/veilio/commit/614220f69e78609794f16d071487dfbe8c584274))

## [1.19.4](https://github.com/veilio-inc/veilio/compare/engine-v1.19.3...engine-v1.19.4) (2026-11-16)

### Fixes

* **engine:** a map is checked when it is sealed by the rule that opens it, and the limits are one set ([d124d1e](https://github.com/veilio-inc/veilio/commit/d124d1e1ece412763eba59a2d7d08e62bf147ffd))
* **engine:** a map too large to seal is refused without "It was not decrypted." ([f5b9f1a](https://github.com/veilio-inc/veilio/commit/f5b9f1a380a4d2a8e863f5af1560613d86c1b186))
* **engine:** restore substitutes only placeholders ([9c90ecb](https://github.com/veilio-inc/veilio/commit/9c90ecbfc2f0dc37bc17a1403ee72796c1c8f04a))
* **engine:** the reader opens maps with values up to 200,000 characters and 250,000 entries, and refuses oversized sealed data before decrypting ([aabb098](https://github.com/veilio-inc/veilio/commit/aabb098e3430649293c54dbeefad729113b57f30))

## [1.19.3](https://github.com/veilio-inc/veilio/compare/engine-v1.19.2...engine-v1.19.3) (2026-11-15)

### Fixes

* **engine:** recognise credential names in more languages ([f9b94fe](https://github.com/veilio-inc/veilio/commit/f9b94fe759f73ddda5dd2263a5a39d40ca875f95))
* **engine:** redact a credential value over all of its lines ([753925b](https://github.com/veilio-inc/veilio/commit/753925bfcd22fefffac9412239470067729bb9c3))
* **engine:** redact a high-entropy value beside a credential word ([51e83ad](https://github.com/veilio-inc/veilio/commit/51e83adab508102825e401d43de9fd01a7cf8eac))
* **engine:** redact more provider key formats ([1ad623f](https://github.com/veilio-inc/veilio/commit/1ad623fe4c09beebbfd525c3eaa4602fa1b7afec))
* **engine:** redact the password of a login command and any Authorization value ([fcd1239](https://github.com/veilio-inc/veilio/commit/fcd1239c9c17026a806458e84ef115430e86971a))

## [1.19.2](https://github.com/veilio-inc/veilio/compare/engine-v1.19.1...engine-v1.19.2) (2026-11-15)

### Fixes

* **engine:** detect the language in linear time ([62f44ab](https://github.com/veilio-inc/veilio/commit/62f44aba2a0098751007323e75ff0d86db064287))
* **engine:** end a line comment at every line terminator ([7549181](https://github.com/veilio-inc/veilio/commit/7549181980372e162e7ca8ec835413b89caa4f5c))
* **engine:** keyword arguments that name a Secret are not read as a manifest ([b8dc8ca](https://github.com/veilio-inc/veilio/commit/b8dc8ca42590951a4ac16c8b54a73afa52f89bc9))
* **engine:** normalise raw-only patterns in linear time ([a3792b6](https://github.com/veilio-inc/veilio/commit/a3792b622743895b6098f7050ef83c21ab1914c7))
* **engine:** open no block comment that is never closed ([d6276c2](https://github.com/veilio-inc/veilio/commit/d6276c2387563749b224b611b75ad3b1f3da2def))
* **engine:** read a Kubernetes Secret only in a YAML or JSON document ([df5b4b4](https://github.com/veilio-inc/veilio/commit/df5b4b45c5d2aad9cfc69b9fdf6645537be83497))
* **engine:** read a Kubernetes Secret that follows a byte-order mark ([409f2a5](https://github.com/veilio-inc/veilio/commit/409f2a595554c1407618137db10e4e481541a7b0))
* **engine:** read a pasted Kubernetes Secret from its unindented kind and data keys ([8ffe175](https://github.com/veilio-inc/veilio/commit/8ffe175664d950b701f804f576a568dd5b631741))
* **engine:** read a Python triple-quoted literal as a string outside docstring position ([3a8eb2b](https://github.com/veilio-inc/veilio/commit/3a8eb2bc1cdc6a82ce5dbc1ee8b0e34f0e9771bc))
* **engine:** read a Secret's kind behind a tag or an anchor and a tab-indented block ([853fd8a](https://github.com/veilio-inc/veilio/commit/853fd8ad96e7d45b3988373c2a0e54252fdf6dad))
* **engine:** read no C-style comment in shell, YAML, env, INI and text files or in a detected language ([52ece9d](https://github.com/veilio-inc/veilio/commit/52ece9d7f3cb45ee3329e9a5cb8da136925a08f0))
* **engine:** redact a credential in any URL parameter ([0fd74f5](https://github.com/veilio-inc/veilio/commit/0fd74f588ba93fa0f41483149c49984f506bea15))
* **engine:** redact a provider key joined from adjacent literals ([f9ebc99](https://github.com/veilio-inc/veilio/commit/f9ebc993b4b57975b29574568a2da08a6a8b79a8))
* **engine:** redact an encrypted private key and key lines that end in CR ([b12b980](https://github.com/veilio-inc/veilio/commit/b12b980f314b673bdbcfff39e8ee912017fe14f9)), closes [PKCS#8](https://github.com/veilio-inc/PKCS/issues/8)
* **engine:** redact private-key lines without an END line and Kubernetes Secret values ([92b8682](https://github.com/veilio-inc/veilio/commit/92b8682dab9368fa6d78665484c6b14dc95a72c4))
* **engine:** resolve overlapping findings and replace them in linear time ([417943b](https://github.com/veilio-inc/veilio/commit/417943bc20079a342e9bd30b244d4b57681f69cb))
* **engine:** scanSecrets refuses a language it does not know ([91d47b5](https://github.com/veilio-inc/veilio/commit/91d47b54df8492890f93bb019bd1a0052c00ae51))

## [1.19.1](https://github.com/veilio-inc/veilio/compare/engine-v1.19.0...engine-v1.19.1) (2026-11-14)

### Fixes

* **engine:** a manual mark inside a credential or beside another script's letter ([44760bc](https://github.com/veilio-inc/veilio/commit/44760bcdcf7d08f6e3b544e277e9e2bf81f8a1e9))
* **engine:** a manual mark inside a credential redacts the whole credential ([b51e06c](https://github.com/veilio-inc/veilio/commit/b51e06ccbd47498f3d31ab8d911a4ba3af355095))
* **engine:** a manual mark inside a longer name masks the whole name ([6adfe2f](https://github.com/veilio-inc/veilio/commit/6adfe2f254260e605eeb91bcfa1b9dbc5ab70ec5))
* **engine:** a manual mark never takes a run that holds a placeholder ([117a9e9](https://github.com/veilio-inc/veilio/commit/117a9e9eb34a78bbb7498bfe73d9131083e95dbc))
* **engine:** a manual mark touching a credential redacts it whole, found before anything is written ([e196b4b](https://github.com/veilio-inc/veilio/commit/e196b4bbb1f798527ecf4f2c3d03d87dfcb53d19))
* **engine:** a template literal inside a template literal no longer ends the outer one ([0ae51b6](https://github.com/veilio-inc/veilio/commit/0ae51b6c8a3886dbe08ee19688d501ecd6642ebf))
* **engine:** manual marks inside names - the simple rule, main's credential handling restored ([47906fd](https://github.com/veilio-inc/veilio/commit/47906fde7eca10a4bb09108c221a1fca9c0f8dad))
* **engine:** rawOnly globs are matched in linear time ([eb6a445](https://github.com/veilio-inc/veilio/commit/eb6a4450a08ffe093ca3480dbdeec59da490bc7d))
* **engine:** restore bounds the reading of nested map values before building them ([cbb8c0c](https://github.com/veilio-inc/veilio/commit/cbb8c0cadd4af59ca43bbce279216e934ddbe4ff))
* **engine:** restore expands a map value that holds a placeholder ([178739a](https://github.com/veilio-inc/veilio/commit/178739a2ea5a5a9a0e2c186d6753c60e79874d03))
* **engine:** restore keeps a comment that only begins like narration ([100efd0](https://github.com/veilio-inc/veilio/commit/100efd0cfe638eacb5121128d79e10903b8aa920))
* **engine:** the narration filter ends its verb at a letter of any script ([b2f8a37](https://github.com/veilio-inc/veilio/commit/b2f8a3768adf892d07aa62d70ef034748f341071))
* **engine:** the template scan skips comments in an interpolation and survives a miscount ([7171b3b](https://github.com/veilio-inc/veilio/commit/7171b3be8bcbfdcefe7837fa2f89f8b2ccd132d6))

### Reverts

* **engine:** manual marks are masked as on main again ([14f9208](https://github.com/veilio-inc/veilio/commit/14f9208871f9700c196f0fce1e57c00a773b3d5b))

## [1.19.0](https://github.com/veilio-inc/veilio/compare/engine-v1.18.0...engine-v1.19.0) (2026-11-12)

### Features

* **engine:** a name the map holds is masked in comments too ([760b541](https://github.com/veilio-inc/veilio/commit/760b5412abb29135e186395db3538ec875efc3e4))

## [1.18.0](https://github.com/veilio-inc/veilio/compare/engine-v1.17.0...engine-v1.18.0) (2026-11-10)

### Features

* **engine:** a team whitelist is exact names - one anchored name or an anchored list of them - wherever a team rule is opened or sealed (spec 085 R2-7) ([c616824](https://github.com/veilio-inc/veilio/commit/c616824df88938d69b6790251f95da02cf8acda9))
* **engine:** projectShapeFrom reads a project's shape from its file list, as the guard does: every package.json, every folder on the way to a Python file, the go.mod module (spec 085 R2-23) ([5e50410](https://github.com/veilio-inc/veilio/commit/5e50410ed807905c93886f22aa611052061f96e9))
* **engine:** the written-maps record format, one for the CLI and the guard (spec 085 R2-3) ([5f548a6](https://github.com/veilio-inc/veilio/commit/5f548a61c3b054d1b4f175ea920ae3abde221302))

### Fixes

* **engine:** a bare Ruby % opens a literal with any non-word, non-space delimiter but =, so %|..| and %!..! are strings (spec 085 R2-11 security review) ([f050133](https://github.com/veilio-inc/veilio/commit/f0501336bc266e96bf6c33902a5fe3ce7a383955))
* **engine:** a bare Ruby % opens a literal with any symbol delimiter at an expression start, and after an identifier and a space when no space follows the delimiter; after an operand it is modulo (spec 085 R2-11 security review 3) ([5fd679c](https://github.com/veilio-inc/veilio/commit/5fd679c0a62eacf007fc7a2327e9d463da72a215))
* **engine:** a bare Ruby % with | ! ^ / ~ opens a literal only where the lexer starts an expression or after a call keyword; after an operand it is modulo (spec 085 R2-11 security review 2) ([65135c9](https://github.com/veilio-inc/veilio/commit/65135c9b2890d2722a451db6ef0381604fc8de4c))
* **engine:** a map value is judged by its placeholder's kind - an identifier as the engine extracts one, a manual mark, or a regulated value with its checksum - and a redaction kind is refused (spec 085 R2-6 review) ([c50f9f3](https://github.com/veilio-inc/veilio/commit/c50f9f3f828173410ee591f0cb0d6f9581295493))
* **engine:** a team map opens for use only as placeholders to names, and anonymize uses only placeholder-keyed existing entries (spec 085 R2-6) ([9e66037](https://github.com/veilio-inc/veilio/commit/9e66037019e4a3535a25ca5a6b57d3f18b266a10))
* **engine:** an unreadable team map says it holds an entry that is not a placeholder and a name, in the approved words (spec 085 R2-6) ([94bd676](https://github.com/veilio-inc/veilio/commit/94bd676bb324232250e47e7f14fff8ac3592562e))
* **engine:** code inside a literal is not read as a comment - a regex after `)` holding a comment opener, Ruby regexes, heredocs and %-literals, PHP heredocs and nowdocs (spec 085 R2-11) ([e870f1c](https://github.com/veilio-inc/veilio/commit/e870f1c4a8333bb5fd74001ef93f8fa85e3d13af))
* **engine:** one rule matcher and one rawOnly reading for every reader ([7b7deda](https://github.com/veilio-inc/veilio/commit/7b7dedab1bf8b409538a99b8907fdffc6efe00e3))
* **engine:** projectShapeFrom reads every package.json, and JSON with comment-like globs in strings (spec 085 R2-23 review) ([9b2f048](https://github.com/veilio-inc/veilio/commit/9b2f0481e7303970b75e2cbac22419e7c1f98e1c))
* **engine:** rawOnly normaliser keeps ** and resolves .. ([5984508](https://github.com/veilio-inc/veilio/commit/5984508b70114c32a95d0c77367c630b9c74acd9))
* **engine:** the regex retry after `)` gives up for the rest of a line where none closes, so it stays linear (spec 085 R2-11) ([15e9701](https://github.com/veilio-inc/veilio/commit/15e97011ea1e5583dee623a32d90ea931233b50d))
* **engine:** the regex retry after a division is for // and /* openers only, and %= or % is an operator, not a Ruby %-literal (spec 085 R2-11 review) ([f2db0a4](https://github.com/veilio-inc/veilio/commit/f2db0a4b1ad065a3b6c196c566683e5de85bb4d1))

## [1.17.0](https://github.com/veilio-inc/veilio/compare/engine-v1.16.3...engine-v1.17.0) (2026-11-08)

### Features

* **engine:** a credential preview shows only its last four characters and its length; the MCP server refuses raw-only files and offers restore_text only with VEILIO_MCP_RESTORE=1 (spec 078 T023-T026, FR-016 to FR-018) ([972da18](https://github.com/veilio-inc/veilio/commit/972da185544e3ec575e6b376473c28ad1196ca9f))

### Fixes

* **engine:** a Windows 8.3 short name in a shell word is refused; the guard refuses test runners' program-running flags, more reshaping flags, a cd hidden in a glob, substitution or nested shell, and settings writes found after a cd or through a link (spec 078, review round 1 items 2, 3, 6, 9, d) ([80a1d97](https://github.com/veilio-inc/veilio/commit/80a1d9754b8db7bbec0a05d48100d734424a7424))
* **engine:** raw-only matching reads a Windows stream or trailing-dot spelling as its file; the MCP server and the guard's file tools refuse streams and 8.3 short names, and the MCP server its own map files wherever they live (spec 078, security review of the MCP raw-only refusal) ([768d8fb](https://github.com/veilio-inc/veilio/commit/768d8fb2ea4b7fe3890a1e81c317dbd7c1a300dc))

### Refactoring

* **engine:** the raw-only list lives in the engine, so the guard and the MCP server share one list (spec 078 T004) ([d7b05fa](https://github.com/veilio-inc/veilio/commit/d7b05fa55f0fc0912f201039bfaf424e9a7ac03b))

## [1.16.3](https://github.com/veilio-inc/veilio/compare/engine-v1.16.2...engine-v1.16.3) (2026-11-08)

### Fixes

* **engine:** a long rule pattern is compiled, not dropped; keep lists stay out of the shared cache ([807d385](https://github.com/veilio-inc/veilio/commit/807d3852a13aa228e4e577cc4bd576be77ba7d6d)), closes [#4](https://github.com/veilio-inc/veilio/issues/4) [#5](https://github.com/veilio-inc/veilio/issues/5)
* **engine:** a rule pattern is compiled once per process, and its cost is charged to every budget ([d434c0c](https://github.com/veilio-inc/veilio/commit/d434c0c544ff110350ad55b8f73e3100f0fbd783)), closes [#8](https://github.com/veilio-inc/veilio/issues/8)
* **engine:** a rule set dropped past the cap still turns the ordinary-word exemption off ([2219cfb](https://github.com/veilio-inc/veilio/commit/2219cfb52fe6e14ed31ec73f8d0aaf9cd4019777))
* **engine:** compiling a custom rule is charged to the rule budget, and one call applies at most 1000 rules ([8dd6282](https://github.com/veilio-inc/veilio/commit/8dd62827a1c29be1248bfe2edb74f0ae034e6b06))
* **engine:** masking reads a regex literal, a PHP attribute and a mid-line =begin as code ([975b292](https://github.com/veilio-inc/veilio/commit/975b292981f8712d9c3e7f3da81b627a5070daaf))
* **engine:** only the compiled rule program is shared; each budget keeps its own memo ([9da21a3](https://github.com/veilio-inc/veilio/commit/9da21a3a5c8da0c2569c175f3e96c30bb3e006a4)), closes [#8](https://github.com/veilio-inc/veilio/issues/8)
* **engine:** stopped rules compile nothing more, and one budget compiles at most 1000 patterns ([4c8ab45](https://github.com/veilio-inc/veilio/commit/4c8ab458315fb3acf892f17a2148d613b1d57a48))

## [1.16.2](https://github.com/veilio-inc/veilio/compare/engine-v1.16.1...engine-v1.16.2) (2026-11-06)

### Fixes

* **engine:** a credential value span names the key and the grammar that found it ([81aa8b1](https://github.com/veilio-inc/veilio/commit/81aa8b136b2e7c8e62d12df3f076fa6c716394b4))
* **engine:** ValueSpanGrammar names the pair grammar valueSpans reports ([8362487](https://github.com/veilio-inc/veilio/commit/8362487bcd1479e7dfab655872ac42c792299c83))

## [1.16.1](https://github.com/veilio-inc/veilio/compare/engine-v1.16.0...engine-v1.16.1) (2026-11-06)

### Fixes

* **engine:** // items end at U+2028/U+2029 too; the writer's blank lines after a removed last line stay ([4084387](https://github.com/veilio-inc/veilio/commit/4084387bec33c6b416df13f7b612f82ef3a08ece))
* **engine:** a fence line ends a backtick left open before it in restore's JSDoc search ([0e33726](https://github.com/veilio-inc/veilio/commit/0e3372666d4913e9299602f923fdce10dbb35153))
* **engine:** restore drops a JSDoc's empty lines, stops // items at any line ending, and leaves no blank line at the end ([9015023](https://github.com/veilio-inc/veilio/commit/90150231a7adefc7efb373677a12980c6a07a9d5))
* **engine:** restore keeps the writer's blank lines ([3693f2c](https://github.com/veilio-inc/veilio/commit/3693f2cbffb8c6d5e97a2f6b9d4ed25995f79dae))
* **engine:** restore strips a JSDoc only where its /** opens in code ([d907e7f](https://github.com/veilio-inc/veilio/commit/d907e7f2001dcb712258c6909b41c303741ff6d3)), closes [#198](https://github.com/veilio-inc/veilio/issues/198)
* **engine:** restore's gap merge counts each blank line once, and keeps a JSDoc's indent ([7909592](https://github.com/veilio-inc/veilio/commit/79095925e817709fd40c35b5175e1aa6b16b2786))
* **engine:** restore's JSDoc search reads JSX closing tags, postfix ++/--, fences and stray backticks ([abd51e7](https://github.com/veilio-inc/veilio/commit/abd51e74ce487e5c91f527dfa85e6e5e59425d28))
* **engine:** restore's regex-literal scan is linear and stops at every line break ([d8c9b31](https://github.com/veilio-inc/veilio/commit/d8c9b31925577a6fb5681e33f233769453497772))
* **engine:** strip items where they sit - no marker, no collapse to hide gaps ([2d4c46b](https://github.com/veilio-inc/veilio/commit/2d4c46bde6691f4757bd8d4c964a255a4b05a516))
* **engine:** strip noise in one pass over the original text ([6b45822](https://github.com/veilio-inc/veilio/commit/6b45822ad1bb49880d28456e240398a8790aec86))

## [1.16.0](https://github.com/veilio-inc/veilio/compare/engine-v1.15.0...engine-v1.16.0) (2026-11-01)

### Features

* **engine:** the local placeholder family, and minting inside a member's team block ([40a823c](https://github.com/veilio-inc/veilio/commit/40a823cc8f69b234b2492de22bbce44f28b99efa))

## [1.15.0](https://github.com/veilio-inc/veilio/compare/engine-v1.14.0...engine-v1.15.0) (2026-11-01)

### Features

* **engine:** rule envelopes sealed under customer keys, and a linear-time rule pattern matcher ([d2e24a5](https://github.com/veilio-inc/veilio/commit/d2e24a5c0dc2abc1607774c28359a257556d7d65))

## [1.14.0](https://github.com/veilio-inc/veilio/compare/engine-v1.13.0...engine-v1.14.0) (2026-11-01)

### Features

* **engine:** ordinary English words stay readable inside identifiers and path segments ([6d942c0](https://github.com/veilio-inc/veilio/commit/6d942c06503268be6b1342035b22211863628339))

## [1.13.0](https://github.com/veilio-inc/veilio/compare/engine-v1.12.1...engine-v1.13.0) (2026-10-28)

### Features

* **engine:** environment-style credentials in dotenv, YAML and shell files; fileKind and fileKindOf ([11f2d20](https://github.com/veilio-inc/veilio/commit/11f2d20af8dcf0794c7e8341968c3edbf2d5a6e4))

### Fixes

* **engine:** a quoted value stops at any assignment prefix and spans at most 16 KB ([fac9576](https://github.com/veilio-inc/veilio/commit/fac95765071500dcba72365ae6df42ae7bfcc2f9))
* **engine:** escaped and multi-line quoted values in the new rules ([f26b887](https://github.com/veilio-inc/veilio/commit/f26b88751b38431cbf86d6f664d88b41222c3ee6))
* **engine:** quoted values of any length in the new rules; an unclosed quote takes the rest of the line ([1bde3ab](https://github.com/veilio-inc/veilio/commit/1bde3ab18410bc840c1e7558d90d8c3ffadef7bc))
* **engine:** review of f26b887 - 1.12.1's grammar kept with no path; convention values judged; one-line quotes ([3b92110](https://github.com/veilio-inc/veilio/commit/3b921107ee3b4bbf467c8db31c6ab91536984a80))
* **engine:** security review of 2bc28d4 - paths read as paths, closed quotes span lines up to the next assignment, long fixed-name values in shell files ([123730b](https://github.com/veilio-inc/veilio/commit/123730b4b4321c9b60fa85347bd05f90e268699e)), closes [zebra#91](https://github.com/veilio-inc/zebra/issues/91)

### Refactoring

* **engine:** drop BARE_LONG, unused since the fixed-name rule is back on 1.12.1's grammar ([2bc28d4](https://github.com/veilio-inc/veilio/commit/2bc28d4e43f8c275664924b3a0e8f3442826c13e))

## [1.12.1](https://github.com/veilio-inc/veilio/compare/engine-v1.12.0...engine-v1.12.1) (2026-10-26)

### Fixes

* **engine:** a destroyed credential is redacted wherever else it appears, except a default word in a non-secret position ([a0a79f2](https://github.com/veilio-inc/veilio/commit/a0a79f2050c8467c66004215c2f148573af4b3eb))
* **engine:** a manual mark is refused on every credential found, whatever the policy ([7388918](https://github.com/veilio-inc/veilio/commit/738891868d66e7e0f544cadee584afb70f0aa8ad))
* **engine:** a name beside a credential is masked and mapped as usual; a name equal to a destroyed credential gets its redaction token ([f8e7293](https://github.com/veilio-inc/veilio/commit/f8e7293134eade6ce61611f053a162a0adfc1a70))
* **engine:** a redaction never splits a name or a placeholder, and runs before manual and regulated masks ([cf68dc3](https://github.com/veilio-inc/veilio/commit/cf68dc3beec72d6e30b41ac1c207a29c5dc9b2cf))
* **engine:** a weak password is never exempt by position, and a URL host is read after the last @ ([aef4054](https://github.com/veilio-inc/veilio/commit/aef4054726226ed8f169c5b6edf8eec0ad450e7e))
* **engine:** argv arrays keep 1.12.0's coverage, manual marks are refused only on destroyed credentials ([9ec44b1](https://github.com/veilio-inc/veilio/commit/9ec44b12ba6bfc89aba41cfac0ae42ad8857a647))
* **engine:** common prose words after --password are not passwords; a default-word password is redacted only where it stands ([f9ae1f8](https://github.com/veilio-inc/veilio/commit/f9ae1f86114656e12628e70e0c08554673514dcc))
* **engine:** common weak passwords keep word boundaries, and a URL host named like a default word stays ([0368c04](https://github.com/veilio-inc/veilio/commit/0368c04ab0e36daaadddb424a2604fd165401c49))
* **engine:** one --password rule in every file; credentials found in the text are dropped from an old map, and their numbers are not reused ([37b4609](https://github.com/veilio-inc/veilio/commit/37b46099d16f43ab4f0835c907b24194906b3a63))
* **engine:** only real placeholders are spared, and a regulated value that is a credential is never mapped ([b83d0a7](https://github.com/veilio-inc/veilio/commit/b83d0a7243461f2c277b688bf3d9bee4b89d95a5))
* **engine:** only tokens this call minted, and map keys, are spared by the spread ([77dd5ef](https://github.com/veilio-inc/veilio/commit/77dd5ef8c211ebd11958b14f036a08ffd426b16e))
* **engine:** spread redactions by merging every occurrence, so overlapping credentials leave no fragment ([9d42a24](https://github.com/veilio-inc/veilio/commit/9d42a24c66f8344b9db48d326b4259fb79afdcec))
* **engine:** spread redactions in one longest-first pass, and inside longer names and URLs ([07cea83](https://github.com/veilio-inc/veilio/commit/07cea83d746acac563143a7a22a782b6386b347e))

## [1.12.0](https://github.com/veilio-inc/veilio/compare/engine-v1.11.0...engine-v1.12.0) (2026-10-26)

### Features

* **engine:** passwords in a secret position are redacted whatever their strength, and only reported in test and example files ([11121ea](https://github.com/veilio-inc/veilio/commit/11121eac4d3a068939a907cea8fe1fa5ec8cb866))

### Fixes

* **engine:** --password in source and string literals is judged as a password; tighter metavar, code-root and overlap rules ([65b1014](https://github.com/veilio-inc/veilio/commit/65b101461df3979d433b5412bd86097ce0a42df7))
* **engine:** a credential never goes into the symbol map in any secrets mode; review fixes for the secret-position rules ([3efda33](https://github.com/veilio-inc/veilio/commit/3efda3379ab84c97b4ec4cd358cc33a4baca9e60))
* **engine:** a token carried as the user of a credential is redacted in every file ([f33b658](https://github.com/veilio-inc/veilio/commit/f33b658bcf24af57a060a8bd4b81465868fb2732))
* **engine:** an unknown option key such as `style` now throws instead of being stored in the symbol map ([9c765c1](https://github.com/veilio-inc/veilio/commit/9c765c11fc2073fcbec3455e07a94e2293aa2175))

## [1.11.0](https://github.com/veilio-inc/veilio/compare/engine-v1.10.1...engine-v1.11.0) (2026-10-26)

### Features

* **engine:** export REDACTION_TOKENS (used by the guard) ([9e6c3f7](https://github.com/veilio-inc/veilio/commit/9e6c3f72606e85cbc09c8a289badc81184812193))

### Fixes

* **engine:** only a value of whole redaction tokens is not a credential ([1a48240](https://github.com/veilio-inc/veilio/commit/1a482407ceab2a4fad9023ccf8531d93936605fc))
* **engine:** the high-entropy rule reads a long word once ([61c7bdd](https://github.com/veilio-inc/veilio/commit/61c7bdda3943513998ea69e22d444576dc2d490f))
* **engine:** Veilio's own tokens are not credentials ([9d3f6d0](https://github.com/veilio-inc/veilio/commit/9d3f6d0165e70895ab88046be32509761321f11e))

## [1.10.1](https://github.com/veilio-inc/veilio/compare/engine-v1.10.0...engine-v1.10.1) (2026-10-24)

### Fixes

* **engine:** a Go qualifier after a dot is a field, not the package ([4dde6a6](https://github.com/veilio-inc/veilio/commit/4dde6a6c2ca7894063e5ee94d06f81fc8655d55b))
* **engine:** a project's own name is never read as an import ([89e53e1](https://github.com/veilio-inc/veilio/commit/89e53e12c50972b37753b905f94f95487eae7ea0))
* **engine:** every word in a shell script counts as declared; the scale check knows exemptions ([b0dded9](https://github.com/veilio-inc/veilio/commit/b0dded97fc6d5bfce38faa041e6fc2a866838657))

## [1.10.0](https://github.com/veilio-inc/veilio/compare/engine-v1.9.0...engine-v1.10.0) (2026-10-22)

### Features

* **engine:** seal a team map, not only open one ([3efe814](https://github.com/veilio-inc/veilio/commit/3efe8142839fada57e7dc0feb6977ea10f60ae11)), closes [#112](https://github.com/veilio-inc/veilio/issues/112) [#113](https://github.com/veilio-inc/veilio/issues/113) [#114](https://github.com/veilio-inc/veilio/issues/114) [#115](https://github.com/veilio-inc/veilio/issues/115)

## [1.9.0](https://github.com/veilio-inc/veilio/compare/engine-v1.8.2...engine-v1.9.0) (2026-10-16)

### Features

* **engine:** a masked Node stack trace reads as Node wrote it ([2a2d5b0](https://github.com/veilio-inc/veilio/commit/2a2d5b03ca15fb4e3a12147493e6065d36692c6c))
* **engine:** keep Math members and Error properties readable ([bcc6106](https://github.com/veilio-inc/veilio/commit/bcc610688c3ff0c607941ade9aca1b9e049bcd4e))

### Fixes

* **engine:** __proto__ round-trips instead of becoming [object Object] ([5111210](https://github.com/veilio-inc/veilio/commit/51112106518ed7cd216ed2b80768459e62f94d8b))
* **engine:** a stray quote after a URL cannot reach the next line ([f20136e](https://github.com/veilio-inc/veilio/commit/f20136e0eceefddc5d2591d0fe2cd1c964a30f0d))
* **engine:** the // of a URL is not a comment ([17cc264](https://github.com/veilio-inc/veilio/commit/17cc26479f75797a6e2c0fa1354c640b5e7a3bd7))
* **engine:** trust a node: frame only by its location, and CRLF traces ([5ce006b](https://github.com/veilio-inc/veilio/commit/5ce006b81b997904328d7ecaa3b7846a202c9a81))

## [1.8.2](https://github.com/veilio-inc/veilio/compare/engine-v1.8.1...engine-v1.8.2) (2026-10-04)

### Fixes

* **engine:** keep length and the function built-ins readable ([5e25f26](https://github.com/veilio-inc/veilio/commit/5e25f2621f5607b7c121793b2c16d4398a56a882))

## [1.8.1](https://github.com/veilio-inc/veilio/compare/engine-v1.8.0...engine-v1.8.1) (2026-10-01)

### Fixes

* **engine:** the restore note states the disagreement, not a cause it cannot know ([ae93534](https://github.com/veilio-inc/veilio/commit/ae9353413cc0d13fd1852a13cb45d2863ae96422))

## [1.8.0](https://github.com/veilio-inc/veilio/compare/engine-v1.7.0...engine-v1.8.0) (2026-09-30)

### Features

* **engine:** report placeholders whose shape the AI changed ([1683b00](https://github.com/veilio-inc/veilio/commit/1683b00149c6c4ea08ad1e00de5f3fb613f0b80d))

## [1.7.0](https://github.com/veilio-inc/veilio/compare/engine-v1.6.2...engine-v1.7.0) (2026-09-29)

### Features

* **engine:** one restore rule - restoreLayers, and analyzeTeamNamespace (spec 028) ([5e3c14e](https://github.com/veilio-inc/veilio/commit/5e3c14e9f4b3421555cf10aa9ab6fbd4f4f6f91b))

## [1.6.2](https://github.com/veilio-inc/veilio/compare/engine-v1.6.1...engine-v1.6.2) (2026-09-26)

### Fixes

* **engine:** a whitelist rule applies to names the map already holds ([7ecee5c](https://github.com/veilio-inc/veilio/commit/7ecee5cc3d1d20694ac8edf9f91aae233da62a67))
* **engine:** license 1.1 - no use in or from Russia or Belarus, or by sanctioned persons ([cfd7518](https://github.com/veilio-inc/veilio/commit/cfd75183799c93d9fdbac3a4d25f44eeb88bb63e))
* **engine:** restore never matches a placeholder inside a longer number ([b960f21](https://github.com/veilio-inc/veilio/commit/b960f2181320a508127f06c2325fd90302d92d86))

## [1.6.1](https://github.com/veilio-inc/veilio/compare/engine-v1.6.0...engine-v1.6.1) (2026-09-24)

### Fixes

* **engine:** a value any rule reads as a credential is never masked reversibly ([#65](https://github.com/veilio-inc/veilio/issues/65)) ([a213a34](https://github.com/veilio-inc/veilio/commit/a213a34af76ac971103c6c832334c95c2ba2f41c)), closes [#58](https://github.com/veilio-inc/veilio/issues/58) [#58](https://github.com/veilio-inc/veilio/issues/58)

## [1.6.0](https://github.com/veilio-inc/veilio/compare/engine-v1.5.0...engine-v1.6.0) (2026-09-23)

### Features

* **engine:** regulated identifiers round-trip instead of being destroyed ([#58](https://github.com/veilio-inc/veilio/issues/58)) ([910fee1](https://github.com/veilio-inc/veilio/commit/910fee18afb9ca3543ddbce08161ad582469dd87))

## [1.5.0](https://github.com/veilio-inc/veilio/compare/engine-v1.4.0...engine-v1.5.0) (2026-09-04)

### Features

* **engine:** move the .veilio envelope crypto where both editions can reach it ([d185186](https://github.com/veilio-inc/veilio/commit/d18518619a853a353c4e61e27ba98c69d0502a3e))

### Fixes

* **engine:** sync to the 1.4.0 that shipped, and stop cutting versions with no diff ([7e9da1e](https://github.com/veilio-inc/veilio/commit/7e9da1e1b0e47fa62710d1067560fd93841a9cdf))

## [1.4.0](https://github.com/veilio-inc/veilio/compare/engine-v1.3.0...engine-v1.4.0) (2026-09-03)

### Features

* **engine:** single-pass substitution, restore options, wider secret coverage ([f01000d](https://github.com/veilio-inc/veilio/commit/f01000d88c25b3dffc126741dc34860bc3f9f255))

## [1.3.0](https://github.com/veilio-inc/veilio/compare/engine-v1.2.0...engine-v1.3.0) (2026-09-02)

### Features

* **engine:** count the comment prose that leaves unmasked ([08f44e7](https://github.com/veilio-inc/veilio/commit/08f44e7e90503647ad44cf8a05842d6d840edd01))
* **engine:** say when a file's language was not recognised ([0375da6](https://github.com/veilio-inc/veilio/commit/0375da60aadcd6788a9e724a3f23e873fed5e310))
* **secrets:** detect regulated identifiers by checksum, not by guessing ([a1dbc37](https://github.com/veilio-inc/veilio/commit/a1dbc37fcf75997350af4545bd41c3a5a05fa32b))
* **secrets:** make the advisory panel worth reading ([84c90b8](https://github.com/veilio-inc/veilio/commit/84c90b8d30ae81b19b7679d04b4653addf0e6e30))

### Fixes

* **engine:** stop a saved mark from making the next file unanonymizable ([8aedfd2](https://github.com/veilio-inc/veilio/commit/8aedfd2ebe56814abfe1de0b7193859dfa1631a1))

## [1.2.0](https://github.com/veilio-inc/veilio/compare/engine-v1.1.0...engine-v1.2.0) (2026-08-15)

### Features

* **engine:** expose isPlaceholder for validating untrusted maps ([fe4794c](https://github.com/veilio-inc/veilio/commit/fe4794c43c49feb7daebf19c08063f67e09c95cb))

## [1.1.0](https://github.com/veilio-inc/veilio/compare/engine-v1.0.1...engine-v1.1.0) (2026-08-13)

### Features

* **engine:** mask author-marked spans and report restore failures ([cc6cd87](https://github.com/veilio-inc/veilio/commit/cc6cd87a9668eff6ec9b25d99c68505991e671a3))

## [1.0.1](https://github.com/veilio-inc/veilio/compare/engine-v1.0.0...engine-v1.0.1) (2026-08-09)

### Build

* **release:** generate engine versions with semantic-release ([85d55af](https://github.com/veilio-inc/veilio/commit/85d55af269fe15db41051fd7d01dc8d8cf5fea06))

## 1.0.0

First release of `@veilio-inc/engine` — a two-way code anonymizer that replaces real
identifiers with placeholder tokens before source code is sent to an LLM, and
restores them in the answer.

### Anonymize and restore

- `anonymize(code, options)` returns the masked code and the symbol map.
  Identifiers are replaced with role-typed placeholders (`__CLS__1`, `__FN__2`,
  `__VAR__3`) so the output still reads as code to a model.
- `restore(text, map, options)` puts the real names back, and can strip
  AI-generated noise (JSDoc, TODO comments, narration) on the way through.
- `withAiPreamble(anonymized)` / `AI_PREAMBLE` prepend a note telling the model
  the placeholders are intentional.

### Languages

Ten, with per-language keyword sets and comment syntax, detected from the source
or set explicitly: TypeScript/JavaScript, Python, Go, Java, C#, Rust, Ruby, PHP,
C, and SQL. Reserved words are never masked — masking `func` or `def` would
leave output no model can read.

A 105-name skiplist is left intact for the same reason: generic identifiers
(`args`, `fn`, `obj`, `val`) and common stdlib methods (`map`, `push`,
`filter`). Masking these carries no information and costs readability.

### Credentials are redacted, not masked

`detectSecrets` / `scanSecrets` recognize 33 credential patterns — AWS, GCP,
Azure, Stripe, GitHub, Slack, OpenAI, Anthropic, private-key blocks, JWTs and
more. A detected credential is replaced irreversibly and **never enters the
symbol map**, so `restore()` cannot bring it back and a shared map can never
carry a live key. A reversible mask on a secret would store the secret.

Emails and private IPs are reported at `medium` severity but left in place —
only `critical` and `high` findings are redacted, and only those block.

`medium` also carries `possible-credential`: a value that is credential-shaped
but could equally be configuration, such as `client_secret: "disabled"` next to
`password = "correcthorse"`. Nothing in the syntax separates those two, so the
engine reports the ambiguity rather than guessing. Reporting is the safe side of
that call — redaction is irreversible by design, so a wrong guess would corrupt
code that `restore()` can never repair, while a wrong warning costs a line in a
panel. Values that are unambiguously credentials, including a lower-case
password inside a connection string or an `Authorization` header, stay at `high`
and are still redacted.

### Comment-aware masking

Comments are tokenized separately, so prose is not scrambled into placeholders.

### Privacy invariants

Pure, local transform: **no network, no telemetry, no environment reads, zero
runtime dependencies.** Enforced by `tests/purity.test.ts` in CI, not promised in
a README — for a package that reads your source code, the supply chain is the
product.

## Notes on this file (written 2026-10-26)

These notes sit at the end on purpose. The release tool adds each new version
directly under the title, so a note at the top would end up between entries.

### Removed before 1.0.0: `options.style`

`anonymize(code, { style })` took `'roles'` (role-typed placeholders such as
`__CLS__1`) or `'plain'` (the old `__P<n>__` numbering). It was removed in
[a5c494b](https://github.com/veilio-inc/veilio/commit/a5c494b0f992974779b9369c81d9dda6eff81cf9)
on 2026-07-29, before 1.0.0. Every version names its placeholders by role.

This file never recorded the removal. The README kept listing the option in
every published version from 1.0.0 to 1.7.0, and 1.8.0 was the first without
it. In those versions, `{ style: 'plain' }` was not refused. Its value is a
string, so the engine read the object as an existing symbol map, and the key
was stored in the map.

### Versions 1.3.0 to 1.11.0

The release tool stopped committing this file on 2026-09-02 (2f1fa5b), so the
copy in the repository skipped from 1.2.0 onwards. The entries for 1.3.0 to
1.11.0 above were copied on 2026-10-26, word for word, from the GitHub Release
semantic-release made for each `engine-v*` tag. Each version's notes were
recovered; none is reconstructed or guessed.
