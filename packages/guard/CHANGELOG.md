# @veilio-inc/guard

## 0.2.0

### Minor Changes

- [#289](https://github.com/veilio-inc/veilio/pull/289) [`77f5746`](https://github.com/veilio-inc/veilio/commit/77f57469fb248d1f76a544fad3fc4e70fd076d36) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio guard install --agent codex` installs the Veilio guard for Codex: the output of shell commands and MCP tools is masked before the model reads it, edits and commands get the real names back, and a prompt that holds a credential is blocked. Codex runs the hooks only after you trust them in `/hooks`. `veilio guard status` shows where the guard is installed, and which Copilot and Codex sessions of the last day it did not run in.

### Patch Changes

- [#291](https://github.com/veilio-inc/veilio/pull/291) [`e9cfb27`](https://github.com/veilio-inc/veilio/commit/e9cfb272ff27b5a97ba07f55ad8e9313a788d587) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Copilot: the first index of a large project goes on in the background when the session's start cannot finish it, so commands no longer each spend their time on it. For every agent, a result is no longer withheld because an ordinary word in it is a project name spelled backwards (`file` for `elif`).

- [#289](https://github.com/veilio-inc/veilio/pull/289) [`38ebc3a`](https://github.com/veilio-inc/veilio/commit/38ebc3aabd87c40469ab36c4bef01ec28421ee62) Thanks [@DlgSHi](https://github.com/DlgSHi)! - A command that prints a range of lines with `sed -n '1,80p'` gets the real names back, as `cat` and `head` do; every other form of `sed` is still refused. A Python sort key (`key=lambda c: c.name`) in the output of a search or of several files is no longer removed as a credential. A credential inside a function call (`token: login({ password: "..." })`) is now removed when a command prints a source file; before, it could stay visible.

## 0.1.1

### Patch Changes

- [#287](https://github.com/veilio-inc/veilio/pull/287) [`97f045e`](https://github.com/veilio-inc/veilio/commit/97f045ecbfbbfcd1aaa12922d87c521d6129fa2d) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Needs engine 1.19.5: text beside an ordinary word such as `unauthorized` or `keyword` is no longer redacted for good as if it were a credential, so a file with an error message like `fail('unauthorized', 'link expired')` can be restored.

## 0.1.0

### Minor Changes

- [#278](https://github.com/veilio-inc/veilio/pull/278) [`cb3e914`](https://github.com/veilio-inc/veilio/commit/cb3e9145e6cdbea0177d69a99e2478709c822ee7) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio guard install --agent copilot` installs the Veilio guard for the GitHub Copilot CLI: it indexes the project, writes the guard's hooks file into Copilot's own hooks folder (`~/.copilot/hooks/veilio-guard.json`), and prints what the guard covers and what it does not. It warns when `AGENTS.md` or `.github/copilot-instructions.md` names something the map masks, as Copilot puts those files into its prompt as written. `veilio guard uninstall --agent copilot` removes exactly what install added. A Copilot newer than the verified version is refused unless `--accept-unverified` is given. An older one than the verified version is refused, with the fix: update Copilot (`copilot update`). Copilot updates itself, so the guard checks the version again at every session start, and a newer minor or major version stops the guard for that session. `@veilio-inc/guard` is published for the first time, as the hook program the hooks run.
