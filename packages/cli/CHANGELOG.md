# @veilio-inc/cli

## 0.15.0

### Minor Changes

- [#289](https://github.com/veilio-inc/veilio/pull/289) [`77f5746`](https://github.com/veilio-inc/veilio/commit/77f57469fb248d1f76a544fad3fc4e70fd076d36) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio guard install --agent codex` installs the Veilio guard for Codex: the output of shell commands and MCP tools is masked before the model reads it, edits and commands get the real names back, and a prompt that holds a credential is blocked. Codex runs the hooks only after you trust them in `/hooks`. `veilio guard status` shows where the guard is installed, and which Copilot and Codex sessions of the last day it did not run in.

### Patch Changes

- Updated dependencies [[`77f5746`](https://github.com/veilio-inc/veilio/commit/77f57469fb248d1f76a544fad3fc4e70fd076d36), [`e9cfb27`](https://github.com/veilio-inc/veilio/commit/e9cfb272ff27b5a97ba07f55ad8e9313a788d587), [`38ebc3a`](https://github.com/veilio-inc/veilio/commit/38ebc3aabd87c40469ab36c4bef01ec28421ee62)]:
  - @veilio-inc/guard@0.2.0

## 0.14.1

### Patch Changes

- [#287](https://github.com/veilio-inc/veilio/pull/287) [`97f045e`](https://github.com/veilio-inc/veilio/commit/97f045ecbfbbfcd1aaa12922d87c521d6129fa2d) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Needs engine 1.19.5: text beside an ordinary word such as `unauthorized` or `keyword` is no longer redacted for good as if it were a credential, so a file with an error message like `fail('unauthorized', 'link expired')` can be restored.
- Updated dependencies [[`97f045e`](https://github.com/veilio-inc/veilio/commit/97f045ecbfbbfcd1aaa12922d87c521d6129fa2d)]:
  - @veilio-inc/guard@0.1.1

## 0.14.0

### Minor Changes

- [#278](https://github.com/veilio-inc/veilio/pull/278) [`cb3e914`](https://github.com/veilio-inc/veilio/commit/cb3e9145e6cdbea0177d69a99e2478709c822ee7) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio guard install --agent copilot` installs the Veilio guard for the GitHub Copilot CLI: it indexes the project, writes the guard's hooks file into Copilot's own hooks folder (`~/.copilot/hooks/veilio-guard.json`), and prints what the guard covers and what it does not. It warns when `AGENTS.md` or `.github/copilot-instructions.md` names something the map masks, as Copilot puts those files into its prompt as written. `veilio guard uninstall --agent copilot` removes exactly what install added. A Copilot newer than the verified version is refused unless `--accept-unverified` is given. An older one than the verified version is refused, with the fix: update Copilot (`copilot update`). Copilot updates itself, so the guard checks the version again at every session start, and a newer minor or major version stops the guard for that session. `@veilio-inc/guard` is published for the first time, as the hook program the hooks run.

### Patch Changes

- Updated dependencies [[`cb3e914`](https://github.com/veilio-inc/veilio/commit/cb3e9145e6cdbea0177d69a99e2478709c822ee7)]:
  - @veilio-inc/guard@0.1.0

## 0.13.4

### Patch Changes

- [#264](https://github.com/veilio-inc/veilio/pull/264) [`884e6c3`](https://github.com/veilio-inc/veilio/commit/884e6c3aadd56c0f86f42717fe248ec445dd2a60) Thanks [@DlgSHi](https://github.com/DlgSHi)! - A push now checks the map before anything is sent and names the entry that is over a limit, so a pushed map can always be pulled. `veilio vault unlock` reads your personal maps in one request and, when Cloud limits requests, stops with one message. A map file holding a key that is not a placeholder is refused.

## 0.13.3

### Patch Changes

- [#259](https://github.com/veilio-inc/veilio/pull/259) [`cd7ea7a`](https://github.com/veilio-inc/veilio/commit/cd7ea7a0c5d4a0e9c2ccca9eab20cfeb090c2824) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Redacts more provider keys, passwords under non-English names, multi-line values and login-command passwords. Update, then rotate any such secret masked with an earlier version.

## 0.13.2

### Patch Changes

- [#255](https://github.com/veilio-inc/veilio/pull/255) [`1157c67`](https://github.com/veilio-inc/veilio/commit/1157c674482176624b7f773670117cd1be9a6efb) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Shell scripts, Dockerfiles, YAML, `.env`, INI and text files are masked without reading `//` or `/*` as comments. The values of a Kubernetes Secret are redacted, in a YAML file and on stdin. These take effect with engine 1.19.2.

## 0.13.1

### Patch Changes

- [#248](https://github.com/veilio-inc/veilio/pull/248) [`2d34816`](https://github.com/veilio-inc/veilio/commit/2d34816b9d0af342e2ac5abf0d31844510fd9043) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub` and the MCP server's anonymize tools now stop and say so when the saved custom rules cannot be read, where before they masked without them. The MCP server ignores `VEILIO_MCP_RESTORE` and `VEILIO_MCP_DESTRUCTIVE` when the project's own `.mcp.json` sets them, and map ids and names from Cloud are shown without control characters. Two runs saving one project's map at once can no longer leave a placeholder standing for two names, and the GitHub Action's message for other events names the `paths` input.

## 0.13.0

### Minor Changes

- [#238](https://github.com/veilio-inc/veilio/pull/238) [`760b541`](https://github.com/veilio-inc/veilio/commit/760b5412abb29135e186395db3538ec875efc3e4) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub` masks a name the map holds wherever it stands in a comment, so a comment no longer shows what the placeholder beside it means. Other comment text is left as written, and the note on stderr counts only that. `veilio restore` puts the names back as before.

### Patch Changes

- [#238](https://github.com/veilio-inc/veilio/pull/238) [`241f0a7`](https://github.com/veilio-inc/veilio/commit/241f0a7dd6fb0af17b2bc00458f35865d9ba5dc9) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio rules pull` says when team rules are waiting for a key confirmation: how many, for which team, whose key to confirm and the command to run.

- [#238](https://github.com/veilio-inc/veilio/pull/238) [`8db279a`](https://github.com/veilio-inc/veilio/commit/8db279a74c78218d6946d0f9f5c5acf65edaa7f1) Thanks [@DlgSHi](https://github.com/DlgSHi)! - The GitHub Action runs the CLI version it was released with instead of `latest`; set the `version` input to `latest` to track the newest. The vault passphrase step refuses a key-derivation cost from Cloud below 600,000 or above 4,000,000 iterations, instead of running whatever number the server reports.

## 0.12.1

### Patch Changes

- [#236](https://github.com/veilio-inc/veilio/pull/236) [`2c8aa28`](https://github.com/veilio-inc/veilio/commit/2c8aa2862928b25d90530bae41f67ef4a3bec1a7) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub` (with or without `--team`) refuses when Cloud rate-limits the read of the team's maps (429) and the machine knows the account's team, saying to run the command again in a minute, instead of numbering new names on this machine. `veilio --help` shows a scan example that runs (`veilio scan src/*.ts`; the CLI expands no globs, so a quoted one named a file that does not exist), and `veilio team trust --help` says it needs a sign-in.

## 0.12.0

### Minor Changes

- [#228](https://github.com/veilio-inc/veilio/pull/228) [`a88f5db`](https://github.com/veilio-inc/veilio/commit/a88f5dba1590a8750d76c73dcda1750f465115d0) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Security audit run-2 (spec 085 part 3): a map is refused in a checkout whose git index the CLI cannot read, and every store file git tracks is refused on write; team content Cloud serves in plain is never used, and a team map opens only as placeholders to names of their kind; team rules apply only under a confirmed team key, a team whitelist names exact identifiers, and a new one is announced once; the GitHub Action scans the pull request under pull_request_target, fails on an event it does not support, and passes globbed words as paths; on Windows a `.veilio` is adopted only inside the project; scrub reads the project's shape as the guard does, and exempts nothing when the project is too large to read; maps the CLI writes are recorded in `~/.veilio/written.json`.

## 0.11.1

### Patch Changes

- [#221](https://github.com/veilio-inc/veilio/pull/221) [`c1cf7ed`](https://github.com/veilio-inc/veilio/commit/c1cf7ed2a9e8bf101e6fe3851fde23dfae910849) Thanks [@DlgSHi](https://github.com/DlgSHi)! - A team map write that Cloud refuses because it was sealed under a team-key version this account does not hold now says so, in the CLI and in the MCP tools, instead of reporting a key change owed. `veilio team unlock`, when it sets up a team's first key, sends the fingerprint of the key it wrapped to; if that key changed meanwhile, it says so and stores nothing.

## 0.11.0

### Minor Changes

- [#218](https://github.com/veilio-inc/veilio/pull/218) [`dea80c4`](https://github.com/veilio-inc/veilio/commit/dea80c4054b67bdab8c5cf6ea966845bfa91a54e) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Team maps are written only under a team key whose granter this device confirmed. A newer version that was refused or did not open blocks writing under an older one, kept in `~/.veilio/key-pins.json` so it survives logout and a later answer that leaves it out; `veilio team unlock --forget-refused` lifts it when the team really removed that version. `veilio team unlock` judges each key: one you made, or one from a teammate you confirmed, is used to save maps; one from a teammate not yet confirmed is kept read-only and its fingerprint is printed; one granted by someone no longer an active member reads and never writes; a confirmed teammate's changed key, or a key labelled as yours that is not, is not stored, and `veilio team trust` with its new fingerprint fetches and stores it. New: `veilio team trust <team> <fingerprint>` records the confirmation (in `~/.veilio/key-pins.json`, never sent to Veilio), and `veilio keys fingerprint` shows your own. `maps push --team`, `maps update` and the MCP server's `maps_create` and `maps_update` refuse while the newest team key is not confirmed, and a custom rule's name is never hashed for the server under an unconfirmed key. After upgrading, run `veilio team unlock` once; a teammate's grant needs one `veilio team trust` per device.

### Patch Changes

- [#212](https://github.com/veilio-inc/veilio/pull/212) [`b7740d0`](https://github.com/veilio-inc/veilio/commit/b7740d015210ec03f18a5a4368679d287eef4f08) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scan` and `veilio scrub` show a credential's preview as its last four characters and its length (`…vJKx (39 chars)`; `•••• (9 chars)` for 12 characters or fewer), never its first characters.

## 0.10.0

### Minor Changes

- [#209](https://github.com/veilio-inc/veilio/pull/209) [`ac85dda`](https://github.com/veilio-inc/veilio/commit/ac85dda45ae36a011e8c13aefa25478a2f7d6863) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scan --name <path>` scans stdin as the file `<path>` would be scanned, and `veilio scan --blobs <listing>` scans every file a `git diff --raw --no-abbrev` listing names, its content read by object id from `git cat-file --batch` on stdin. The pre-commit hook and the GitHub Action's diff mode now scan each changed file (added, changed, renamed or retyped) under its own name in one run, so a `.env` beside a code change, or one a `.gitattributes` `-diff` hides, is no longer committed; the hook says "could not check" when the check itself fails. A pinned Action `version:` older than this release fails the diff-mode step. The store refuses a map git tracks, one read or written through a link, one another user on the machine owns (unless listed in `VEILIO_TRUST_STORE_OWNER`; under sudo, the invoking user's store is readable, not writable), and a `.veilio/.gitignore` whose only pattern is not `*`; store files are replaced through an exclusive new file, never written in place. A wrong `confirmName` is refused without naming the map.

## 0.9.2

### Patch Changes

- [#201](https://github.com/veilio-inc/veilio/pull/201) [`f0086e1`](https://github.com/veilio-inc/veilio/commit/f0086e143e4d6a21ad31cb796bbd4d9947119f2e) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `restore` strips a JSDoc block only where its `/**` opens in code, not inside a string, a template literal, a regex literal or another comment. `"src/**/*.ts"` no longer loses the rest of its line, `"a/**/b"` no longer takes every line up to the next `*/` with it, and a `/** */` inside a `//` comment stays in that comment (inside a `// TODO` it is stripped once, with the TODO). An empty `/**/` is a plain block comment. JSDoc inside a fenced markdown code block is still stripped.

  What counts as code is a lexical reading, not a parse, so a few cases are guesses. Where a guess is wrong, the result is no worse than the old pattern, which stripped from any `/**` to the next `*/`: apart from one shape, `*/**`, where the new reading strips the real JSDoc that follows, it strips nothing the old pattern kept.

  - a `/` is read as a regex literal or a division from the character before it. After `)`, `}` or `<` the guess can be wrong: `if (x) /[/**]/` and `a < /"/.test(s)` read the `/` as a division, so the regex's `/**` or quote counts as code. A misread can hide a JSDoc that should go, or shift where a string or comment starts and strip a `/**` that is not one;
  - a markdown fence line (three or more backticks or tildes at the start of a line, indented or not) is read as a fence. It ends a backtick left open before it. So a `~~~` line inside a template literal ends that literal for this reading, and that flips which backticks open and close until the next fence line: later code may be read as a template and a later template as code. A JavaScript line starting with `~~~` is read as a fence;
  - a backtick that never closes is read as prose, but two stray backticks in prose still pair up as a template literal, and a JSDoc between them is kept.

- [#198](https://github.com/veilio-inc/veilio/pull/198) [`3693f2c`](https://github.com/veilio-inc/veilio/commit/3693f2cbffb8c6d5e97a2f6b9d4ed25995f79dae) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `restore` keeps the writer's text as written and removes only the noise it strips. Python's two blank lines between top-level definitions (PEP 8) are no longer squashed to one, and blank lines and whitespace-only lines are no longer rewritten file-wide.

  Each stripped item is removed where it sits:

  - a line that held only stripped items goes, and where removed lines sat among blank lines, the longest stretch of blank lines is kept, counted once;
  - an item at the start of a line takes the space after it and keeps the line's indent (for code after a multi-line JSDoc, the indent the JSDoc began at), and one at the end takes the spaces before it;
  - an item inside a line leaves the spacing around it.

  Stripped items report the AI response's own line numbers. A JSDoc and a `//` comment on the same line are both stripped. CRLF text is handled the same way as LF. Restore stays linear on long runs of spaces and on many stripped items.

- [#199](https://github.com/veilio-inc/veilio/pull/199) [`65fa5f4`](https://github.com/veilio-inc/veilio/commit/65fa5f41bdd24d9285cf472da4f90a0333359ef9) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub --team` reserves placeholder numbers once per call, for all its files together, instead of once per file (more than once only when the files need more new names than one reservation may ask: 5000 per kind, 32 kinds). A team's first scrub of a large project no longer meets Cloud's rate limit. A name several files share still gets one placeholder. A single file that needs more than one reservation allows is refused with that reason.

## 0.9.1

### Patch Changes

- [#196](https://github.com/veilio-inc/veilio/pull/196) [`eba612c`](https://github.com/veilio-inc/veilio/commit/eba612c72ed438fd92de8325d30a0e5901772a17) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Inside Claude Code without veilio-guard, every command prints one line to stderr saying that the CLI masks only what passes through it and how to install the guard. Standard output and exit codes are unchanged; `--quiet` and `CI` silence it.

## 0.9.0

### Minor Changes

- [#189](https://github.com/veilio-inc/veilio/pull/189) [`e9dec9a`](https://github.com/veilio-inc/veilio/commit/e9dec9a491edc605f01534fa7f191b6d85e91246) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `restore` and `restore_text` now name every redaction left in the text (`__REDACTED_CREDENTIAL_1__`): a redacted value is gone for good, so the restored text is not the original file and must not be written over it. `--strict` (and `strict` in `restore_text`) now withholds such text.

## 0.8.0

### Minor Changes

- [#184](https://github.com/veilio-inc/veilio/pull/184) [`2a6b082`](https://github.com/veilio-inc/veilio/commit/2a6b082f3bf701fd4c3893e4b48c71f14d680bfc) Thanks [@DlgSHi](https://github.com/DlgSHi)! - A team member who cannot reserve numbers (the daily allowance, offline, the plan) now numbers new names in a local family, `__LOCAL_<tag>_<KIND>__n`, which never reaches the team's maps and is renumbered into team numbers on publish, so a teammate's restore is never wrong. Reservations are answered per kind, and a refusal is shown. Security fixes: a map's numbers floor a reservation only when Cloud issued them; a number planted above a member's block no longer forces every name local; the map and its side files are never written through a link; `restore_text` says plainly that its result puts the real names into the model's context.

- [#183](https://github.com/veilio-inc/veilio/pull/183) [`8733daa`](https://github.com/veilio-inc/veilio/commit/8733daa067a888a565c6e91a3d5f67bbdd1c01ac) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Custom rules are sealed under your own keys: personal rules under your personal-maps key, team rules under the team key, re-sealed on rotation. The server stores them but cannot read them. A rule's placeholder base is sent only as a hash when numbers are reserved. A locked vault or team key masks without rules and says so, with the number of rules skipped.

- [#181](https://github.com/veilio-inc/veilio/pull/181) [`da3c723`](https://github.com/veilio-inc/veilio/commit/da3c7236613fe0a0de4d997f1ff93c9f1a248738) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Team numbering: `veilio maps pull` and `veilio team unlock` reserve a block of the team's placeholder numbers for this checkout, so the guard and `veilio scrub` number new names where no teammate can. A restore names a placeholder only when its number was issued to the member who wrote it; a disputed one is left as written and said so.

## 0.7.1

### Patch Changes

- [#176](https://github.com/veilio-inc/veilio/pull/176) [`21a2729`](https://github.com/veilio-inc/veilio/commit/21a27292561cf90bb4e5663176dbd4e9010184dc) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub`, `veilio scan` and the MCP server's `anonymize_file` and `scan_secrets` tell the engine each file's kind (dotenv, YAML, shell), never its path, so every file is still judged strictly. In those files a strong credential assigned to an environment-style name - `DB_PASSWORD=…`, `GITHUB_TOKEN: …`, `export STRIPE_SECRET_KEY=…` - is redacted, quoted or not, and no piece of it reaches the symbol map; a weak one is handled as the quoted `password = "…"` form is (reported and left as written, or masked as a name when short). Requires `@veilio-inc/engine` 1.13.0 or later (the `fileKind` option). Text from stdin, or passed inline, has no file kind and is read as before.

## 0.7.0

### Minor Changes

- [#168](https://github.com/veilio-inc/veilio/pull/168) [`1858b60`](https://github.com/veilio-inc/veilio/commit/1858b60d15c8ebc465d13635734afab40bbe7b6e) Thanks [@DlgSHi](https://github.com/DlgSHi)! - **Breaking:** a flag a command doesn't use now stops with exit 2; it used to be ignored. Given `--days 3`, `scrub` used to run, and `--days` did nothing. Now it stops with `--days is not an option for scrub. Options for scrub: …`, naming the options `scrub` does take. A script that passed a flag to a command that never read it stops at that flag. Remove the flag, or move it to the command it belongs to.

  - An unknown flag on a command uses the same wording: `unknown option --dayz. Options for scrub: …`. A line with no command keeps the general `unknown flag` form.
  - `--help` or `-h` anywhere on the line wins. It prints that command's help and exits 0, even after a flag the command does not take. A group with no action (`maps --help`) shows all its actions.
  - Flags may come before the command, and are checked against it: `-q` before `scrub` is the same as `-q` after it. A line of flags with no command prints the general help and exits 2, unless the flags are only `--help` or `--version`.
  - `--instance` belongs to `login`, the only command that reads it. `--help` and `--version` work with any command.
  - `veilio --help` lists, under each option, the commands it belongs to, and keeps the notes on `--days` (7 days by default), `--device` (required for an SSO-bound account) and `--team` (for a map you intend to publish). One table in the CLI drives the commands, the parser check and the help, so they cannot disagree.

### Patch Changes

- [#167](https://github.com/veilio-inc/veilio/pull/167) [`3169df0`](https://github.com/veilio-inc/veilio/commit/3169df0d15120f6543ed19b5a22a9b9cbdc5fd21) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio --help` lists `--device` for `login`. It also says that `scan` exits 1 on a credential, and on any finding with `--strict`. Before, it said "when it finds something", but an email or a private IP exits 0 without `--strict`. The README now says the same. It lists the `DELETE /api/maps/:id` route that `maps rm` uses, and says that the pre-commit framework hook is not supported yet: the repository has no `.pre-commit-hooks.yaml` and no `v*` tag.

- [#174](https://github.com/veilio-inc/veilio/pull/174) [`a1f796d`](https://github.com/veilio-inc/veilio/commit/a1f796dad19c50240b6c2277e1a7a3985bd58689) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Requires `@veilio-inc/engine` 1.12.1 or later, which closes the redaction gaps found in 1.12.0.

- [#171](https://github.com/veilio-inc/veilio/pull/171) [`7d76614`](https://github.com/veilio-inc/veilio/commit/7d766143c2cda4a39a1a05f191759d0ff5ba81cc) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Requires `@veilio-inc/engine` 1.12.0 or later: the engine that redacts passwords where they reappear and never stores a credential in the symbol map.

- [#173](https://github.com/veilio-inc/veilio/pull/173) [`265f140`](https://github.com/veilio-inc/veilio/commit/265f14001a20bd9619adf232c048ada70a80ff8d) Thanks [@DlgSHi](https://github.com/DlgSHi)! - The README says that `scrub` and `scan` read every file strictly: a weak password in a secret position (`PGPASSWORD=Summer24`, a password flag, the password in a URL, an auth header) is redacted in test, fixture and example files too, as in the MCP server and the Claude Code guard. Tests that read the home directory now set up their own, so `npm test` passes on a machine where someone is signed in.

## 0.6.1

### Patch Changes

- [#165](https://github.com/veilio-inc/veilio/pull/165) [`008b374`](https://github.com/veilio-inc/veilio/commit/008b3747cb03a3939e5a751936a6d33fb69b024b) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `-f` is `--force` again, as the README and `--help` say. Since 0.5.4 it set `--team` instead, so `veilio maps pull <id> -f` asked for a team map and forced nothing.

- [#162](https://github.com/veilio-inc/veilio/pull/162) [`d8413e3`](https://github.com/veilio-inc/veilio/commit/d8413e3848da6ccd7bc115d52b14df0c1dfc7ed5) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Requires `@veilio-inc/engine` 1.11.0 or later, the engine these packages are tested with.

- [#161](https://github.com/veilio-inc/veilio/pull/161) [`678afe2`](https://github.com/veilio-inc/veilio/commit/678afe26a1042fafc7735187ad43aebd6c1f9f3c) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `VEILIO_PROJECT=<name|id>` overrides the project chosen with `veilio projects use`, for that process only. A CI runner starts clean, so a pipeline can now pick its project without a stored choice.

  - The order is `VEILIO_PROJECT`, then the stored choice, then none. An empty value counts as unset. The value is resolved through Cloud's own project listing and is never written down.
  - A value naming no project your team works in, or a name two projects share, is refused, naming the value and `VEILIO_PROJECT`. Nothing falls back to the stored choice or the default, and no request carries another project. `scrub` and `restore` refuse too, rather than number from the local map.
  - `maps list`, `whoami` and `projects` say "(from VEILIO_PROJECT)" when the variable chose the project. `projects` marks it, and still lists when the value names none. `projects use` stores the choice and warns that the variable overrides it in this shell.
  - Signed out, nothing changes.
  - A map that is not in the variable's project is refused as "No map X in project P (set by VEILIO_PROJECT).", one clause.
  - The variable applies to team maps only: `maps update`, `maps rm` and `maps pull` of a personal map ignore it, even a bad value. `maps pull` of a team map outside the variable's project is refused, naming it. `projects use` under the variable says the choice was saved and the variable is in use, and `maps list` says the variable chose the project.

## 0.6.0

### Minor Changes

- [#156](https://github.com/veilio-inc/veilio/pull/156) [`d0fa195`](https://github.com/veilio-inc/veilio/commit/d0fa195596481e28e0a4229238ac2a79591f6ddb) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Maps everywhere, from the terminal (spec 052).

  - `veilio maps update <id>` replaces a Cloud map's entries with the local map's, in place. The id, name and project stay the same, and there is still one map. It is refused, with the reason and the fix, when it would drop entries (unless `--allow-drop`), when a placeholder clashes with another of the team's maps, when the map is a teammate's, when the team owes a key change, or when the map changed in Cloud since it was read.
  - `veilio projects` and `veilio projects use <name|id>` choose the project this sign-in works in. Team maps, pushes, updates and `scrub --team` then use only that project. The choice is kept with the sign-in, so the MCP server uses it too.
  - `veilio vault unlock [--days N]` and `veilio vault lock` keep a personal-maps key on this machine: a key that opens personal maps and nothing else. The passphrase and the vault key are never kept. The first unlock creates the key and re-seals older personal maps under it. `logout` removes it.
  - A refusal caused by a team map that cannot be opened now names that map.
  - Every refusal names its reason and what resolves it. The words come from one table, which the MCP server shares.
  - New: `@veilio-inc/cli/client`, the Cloud operations the MCP server's tools use.
  - With no sign-in, `scrub`, `restore`, `scan` and `map` behave exactly as before, byte for byte.

### Patch Changes

- [#156](https://github.com/veilio-inc/veilio/pull/156) [`44e5820`](https://github.com/veilio-inc/veilio/commit/44e5820acaece18cff2e7d10ff0102aea5b6036d) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Every request to Veilio Cloud now names the program that sent it: `X-Veilio-Client: cli` with `User-Agent: veilio-cli/<version>` from the CLI, and `X-Veilio-Client: mcp` with `User-Agent: veilio-mcp/<version>` from the MCP server, which until now labelled its requests `cli`. Cloud logs both when it rate-limits a request. It is a self-report and never decides access.

- [#156](https://github.com/veilio-inc/veilio/pull/156) [`f4b74fd`](https://github.com/veilio-inc/veilio/commit/f4b74fd96d69763b279cd8f88993cb527971f08e) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Fewer requests per command, so a scripted run or an agent no longer hits Cloud's maps rate limit. A team push or update now reads the listing once and the team's maps once, and gets the map being updated from that same read rather than downloading it again: three requests, down from five. A rate-limited answer (429) is no longer retried, because a retry only counts against the same limit. The MCP server reads the team namespace once per project, and again only after a team write or a change of project. Tests pin a request budget for each command against the built binary, over real HTTP.

- [#156](https://github.com/veilio-inc/veilio/pull/156) [`d5b2ecd`](https://github.com/veilio-inc/veilio/commit/d5b2ecd08d3d5b5e16b5691832d84f1fd8f61d0c) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio team unlock` now sets up the team's first key when the team has none, as the web app does. A team of one starts with no key, and had no teammate to grant one, so a solo developer could never publish a team map from the terminal. The key is minted here and wrapped to the account's own public key, in the web app's format. The server decides whether this is the team's first key; if it refuses, because another member got there first, `team unlock` stands down and never makes a second key. A team of one is no longer told to ask a teammate. An account with no keypair yet is told to unlock its vault once in the web app. The CLI never takes the account's own public key on the server's word: it computes it from the private key it has just unwrapped, and refuses if the server's copy differs. After setting up the key it reads it back and checks it byte for byte.

## 0.5.4

### Patch Changes

- [#154](https://github.com/veilio-inc/veilio/pull/154) [`dc02924`](https://github.com/veilio-inc/veilio/commit/dc0292415ad59bc9da81976de20bae7dc43843ef) Thanks [@DlgSHi](https://github.com/DlgSHi)! - A pasted passphrase now works at every hidden prompt (`team unlock`, `maps pull`, `maps push`, `login`). Terminals wrap pasted text in bracketed-paste markers, and the prompt kept them as part of the passphrase, so a correct passphrase was reported as wrong. Escape sequences such as arrow keys no longer add invisible characters either.

## 0.5.3

### Patch Changes

- [#152](https://github.com/veilio-inc/veilio/pull/152) [`f3daa82`](https://github.com/veilio-inc/veilio/commit/f3daa82dc39f9d69b25530495026c742031e88cd) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub --team` with nobody signed in now says that it numbered from the project's own map, and names `veilio login`. Before, it said nothing, so a flag that asked for the team's numbers quietly did less. With no account there is no team to clash with, so numbering locally stays the right thing to do; it is now just stated. A Community Edition contract test pins what the CLI and the MCP server do with no account: offline commands and tools work with no request, every Cloud command refuses with "not signed in. Run `veilio login` first.", and the MCP server lists only its offline tools.

- [#152](https://github.com/veilio-inc/veilio/pull/152) [`9b0a32e`](https://github.com/veilio-inc/veilio/commit/9b0a32eb23abf120533e8281f9d3707e6e4e1acf) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio maps push --team` now names the map it published beside its id, and reports the team's shared set as an exact union ("now holds 2 identifiers"), not an "about" sum that counted a name twice when this map and the team both held it. `veilio maps rm` confirms which map went by its name and id, falling back to the id alone only when the name cannot be read; a failed read never stops the removal.

## 0.5.2

### Patch Changes

- [#151](https://github.com/veilio-inc/veilio/pull/151) [`079a5e8`](https://github.com/veilio-inc/veilio/commit/079a5e831caed88d9e8acd65ce0347ea20bffa93) Thanks [@DlgSHi](https://github.com/DlgSHi)! - The MCP server's `anonymize_file` now masks a file the way `veilio scrub <file>` does: in the language its extension names, unless one is asked for, and with the names it takes from a public package left as written. Both use one shared rule, `@veilio-inc/cli/third-party`, so the two give the same placeholders for the same file. `anonymize_text` is unchanged: with no file and no project, it treats nothing as third-party, as `scrub` does on standard input.

- [#149](https://github.com/veilio-inc/veilio/pull/149) [`30c6dce`](https://github.com/veilio-inc/veilio/commit/30c6dcec72f2c75af13b02ffd8155d155522dc67) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub a.ts b.go …` now masks each file in its own language, taken from the file's extension, and builds the same map as scrubbing the files one at a time. One call over many files used to guess a single language for all of them, so a mixed repository could get one language's keywords masked as another's identifiers. The names a file imports from a public package (an unscoped npm package, a Python module that is not in the project, the Go standard library) are left as written, unless another input declares the same name. Needs the engine release that adds `externalNames` and `languageOfPath`.

## 0.5.1

### Patch Changes

- [#88](https://github.com/veilio-inc/veilio/pull/88) [`98b06fc`](https://github.com/veilio-inc/veilio/commit/98b06fc03265703bb681ce5cc2c092a98fda3857) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio maps pull` no longer drops placeholders the project's map has.

  A staging walk found a project that had scrubbed new names after its pull, and then lost them on the next pull of an unchanged Cloud copy. Text already masked with those placeholders could no longer be restored. The old check refused only when the Cloud copy had changed too.

  Now a pull stops, writes nothing and names the placeholders whenever the project's map has one that the pulled map lacks or names differently. This applies whether or not Cloud changed, and also to a project map that was never pulled. Push the local map first, or pass `--force` to replace it.

## 0.5.0

### Minor Changes

- [#86](https://github.com/veilio-inc/veilio/pull/86) [`2df75b5`](https://github.com/veilio-inc/veilio/commit/2df75b5a34da240a209baab6a96726d946b8eadd) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio scrub` numbers from the team's namespace when signed in, as the web app and the MCP server do.

  A staging walk found a team member's terminal giving `reverseEntry` the placeholder the team uses for `settleInvoice`: `scrub` numbered from the project's own map only. Now, signed in to a team with the key unlocked:
  - a name the team knows gets the team's placeholder;
  - a new name is numbered above the team's and the project's highest;
  - only the team entries the output uses are kept;
  - the summary says `Namespace: team`.

  When the team's maps cannot be used, `scrub` says so and why, also under `--quiet`, and still masks from the project's map. That covers a locked key, Cloud being unreachable, and no answer within 5 seconds. Signed out, it makes no request, as before. The composition is shared with the MCP server's anonymize tools, so the two give identical placeholders for the same input.

## 0.4.0

### Minor Changes

- [#82](https://github.com/veilio-inc/veilio/pull/82) [`d833bff`](https://github.com/veilio-inc/veilio/commit/d833bff344c63f3d6a3e1593618c75814ba86feb) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Name the placeholders the AI changed the shape of, and let a pipeline or an agent refuse a restore that would leave any placeholder behind.

  - A placeholder whose case or underscores the model changed (`__fn__1`, `_FN__1`) was passed through without a word; no map can restore it. `veilio restore` now names it on stderr (also under `--quiet`), and `restore_text` names it in a WARNING line. The rule is the engine's (`report.altered`, engine 1.8.0), so the web app says the same.
  - `veilio restore --strict`: if a placeholder would be left in the text (invented, altered, disputed between the team's maps, numbered locally), nothing is written to stdout, they are named, and it exits 1. A credential redacted on purpose never fails it.
  - `restore_text { strict: true }`: the same rule; an error result carrying the report and no text.

  Needs `@veilio-inc/engine` 1.8.0 or later (the floor is raised when the engine is published).

## 0.3.2

### Patch Changes

- [#75](https://github.com/veilio-inc/veilio/pull/75) [`6b4cbaa`](https://github.com/veilio-inc/veilio/commit/6b4cbaae9ec5658ec86ce67d69e0bac05305cc1b) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Document what 0.3.1 actually does. Both READMEs described the tools as they were
  before the one restore rule landed, and npm renders those files.

  The CLI's README now lists every flag `veilio --help` does — `--keep-docs`,
  `--force` and `--instance` were missing — names the three files the Cloud
  commands write under `~/.veilio/`, and explains restoring a teammate's
  placeholders: a disputed one is left and named rather than guessed, a locked
  team key says so, a signed-out restore still makes no request, and a signed-in
  one waits five seconds for Cloud at most.

  The MCP server's README no longer claims the team namespace is read once and
  reused for the life of the process — `veilio team unlock` after startup is
  picked up without a restart. It also documents the restore rule and the error
  result a locked or unreadable team produces, what happens to placeholders
  minted during a lapse, the reason the `local` line carries, and the two lines
  every anonymize result can add: the language-fallback warning and the count of
  comment prose left unmasked.

## 0.3.1

### Patch Changes

- [#72](https://github.com/veilio-inc/veilio/pull/72) [`d728fa3`](https://github.com/veilio-inc/veilio/commit/d728fa34362e84e97bd9f4c7c2ce6c0fa1588039) Thanks [@DlgSHi](https://github.com/DlgSHi)! - One restore rule for the web app, the CLI and the MCP server.

  Requires `@veilio-inc/engine` 1.7.0 (`restoreLayers`, `analyzeTeamNamespace`), released by semantic-release from the engine commit.

  - **cli:** `veilio restore` now restores a teammate's placeholders from the team's maps.
    - A disputed or locally numbered placeholder is left and named, never guessed.
    - With the team key locked, it says to run `veilio team unlock`.
    - Signed out, it makes no network request. Signed in, it waits for Cloud for 5 seconds at most.
    - The counts are measured against this project's map.
  - **mcp:**
    - `restore_text` follows the same rule, and aliases now restore.
    - A locked or unreadable team gives an error result that says why, and the namespace line says why it is `local`.
    - A `veilio team unlock` run after the server started is picked up without a restart.
    - Anonymizing after a lapse uses the team's placeholders instead of the ones the project numbered during the lapse, which teammates would have restored to a different identifier.

## 0.3.0

### Minor Changes

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`93f091b`](https://github.com/veilio-inc/veilio/commit/93f091b2b3cb88340217672832ea17fbe74ebc00) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Apply the account's custom rules outside the browser. `veilio rules pull` fetches your personal and team rules and `veilio scrub` applies them offline, stating on each run how many it applied and how old the copy is; `logout` removes the copy. The MCP server fetches them at startup and states their source on every anonymize result. Before, rules set in the web app were ignored by both, so the same code was masked differently.

### Patch Changes

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`cfd7518`](https://github.com/veilio-inc/veilio/commit/cfd75183799c93d9fdbac3a4d25f44eeb88bb63e) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Ship the Veilio Community License 1.1, which adds Section 5A: no license is granted in or from Russia or Belarus, to organizations established there, or to sanctioned persons.

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`f3afaff`](https://github.com/veilio-inc/veilio/commit/f3afaff14a4cc6124db6298fe634ad8e1768baec) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio login` now works on an account with two-factor authentication: it asks for the authentication code (or a recovery code) and completes the sign-in. Before, it stored the short-lived challenge instead of a session and then reported the password as wrong.

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`fad8854`](https://github.com/veilio-inc/veilio/commit/fad8854a2cf3c3ef1584c6c362a27c92ae1d6160) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio maps pull` opens a team map. It used the vault key for every map and failed on a team map with "Unrecognized vault envelope"; a team map now opens with the team key `veilio team unlock` stored, without asking for the vault passphrase. With no team key unlocked it says to run `veilio team unlock`, and it writes nothing it could not open.

- [#68](https://github.com/veilio-inc/veilio/pull/68) [`aac4077`](https://github.com/veilio-inc/veilio/commit/aac40770a711911d676f9d563f765e3e4722866c) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Require `@veilio-inc/engine` 1.6.2. It carries two fixes both tools rely on: a whitelist rule now applies to names a map already holds, and restore no longer replaces a placeholder inside a longer number. With the old `^1.6.0` floor an install could resolve 1.6.1 and silently miss both.

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`c212221`](https://github.com/veilio-inc/veilio/commit/c2122214af5597d31b4d9c2bce115c7732fed7f0) Thanks [@DlgSHi](https://github.com/DlgSHi)! - The MCP server reads the whole team namespace in one request (`GET /api/maps/team-envelopes`) instead of one request per team map, which ran into the maps rate limit on larger teams. A failed read reports the `local` namespace rather than a team namespace silently missing maps. Instances without the endpoint are still read one map at a time.

- [#67](https://github.com/veilio-inc/veilio/pull/67) [`9356a37`](https://github.com/veilio-inc/veilio/commit/9356a37aed1f3d1ad131a8add73cd2f2ca6669b7) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Report the real version. `veilio --version` and the MCP server's `serverInfo` both said 0.1.0 while 0.2.0 was installed - the number was typed into the source and never moved with a release. Both now read it from their own package. `veilio --help` also lists `team unlock` and `team lock`, which it had left out.

## 0.2.0

### Minor Changes

- [#61](https://github.com/veilio-inc/veilio/pull/61) [`9694e6d`](https://github.com/veilio-inc/veilio/commit/9694e6d22c2e732a905a73fa3066c718a65ed123) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Sign in to Veilio Cloud and sync personal maps from the terminal.

  `veilio login` prompts for credentials and writes a session token to a single
  file under your home directory; `veilio whoami` reads it without making a
  request, and `veilio logout` revokes server-side before removing it. `veilio
maps list`, `maps pull <id>` and `maps push <name>` move maps between the local
  store and Cloud.

  Map sync is zero-knowledge. The vault key is derived locally from your
  passphrase with PBKDF2-SHA256 and the server holds only a per-account salt, so
  Cloud stores ciphertext it cannot read. `maps pull` decrypts locally and writes
  second, so an interrupted pull never leaves a partial map.

  `scrub`, `restore`, `scan` and `map` are unchanged and still make no network
  call. Signing in adds nothing to them; it only unlocks the commands that name
  Cloud explicitly.

### Patch Changes

- [#61](https://github.com/veilio-inc/veilio/pull/61) [`9694e6d`](https://github.com/veilio-inc/veilio/commit/9694e6d22c2e732a905a73fa3066c718a65ed123) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Read piped stdin correctly across sequential prompts.

  `veilio login` asks for an email and then a password. Given piped input it
  consumed the whole stream on the first prompt, so the second saw nothing and the
  command exited 0 having done nothing at all — the worst shape a failure can
  take, because a script checking the exit code concludes it worked.

  Prompts now take one line each from the stream. The regression got past a test
  suite that mocked stdin rather than piping to a real process, so the fix ships
  with a test that spawns the binary and pipes to it.

## 0.1.0

First public release.

`veilio scrub`, `restore` and `scan` — anonymize identifiers and redact
credentials before code reaches an LLM, then restore them afterwards. For pipes,
pre-commit hooks and CI.

Runs entirely in your own process: no account, no API key, and no network call on
any command. `tests/purity.test.ts` traps the network globals and fails if one is
ever introduced.

Written by hand rather than generated. Changesets writes this file during
`changeset version`, and this release deliberately skips that step — the package
had never been published, so `0.1.0` was free and `changeset publish` takes it
straight from the manifest. Entries from the next release onward are generated
above this one.
