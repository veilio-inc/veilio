# @veilio-inc/guard

## 0.1.1

### Patch Changes

- [#287](https://github.com/veilio-inc/veilio/pull/287) [`97f045e`](https://github.com/veilio-inc/veilio/commit/97f045ecbfbbfcd1aaa12922d87c521d6129fa2d) Thanks [@DlgSHi](https://github.com/DlgSHi)! - Needs engine 1.19.5: text beside an ordinary word such as `unauthorized` or `keyword` is no longer redacted for good as if it were a credential, so a file with an error message like `fail('unauthorized', 'link expired')` can be restored.

## 0.1.0

### Minor Changes

- [#278](https://github.com/veilio-inc/veilio/pull/278) [`cb3e914`](https://github.com/veilio-inc/veilio/commit/cb3e9145e6cdbea0177d69a99e2478709c822ee7) Thanks [@DlgSHi](https://github.com/DlgSHi)! - `veilio guard install --agent copilot` installs the Veilio guard for the GitHub Copilot CLI: it indexes the project, writes the guard's hooks file into Copilot's own hooks folder (`~/.copilot/hooks/veilio-guard.json`), and prints what the guard covers and what it does not. It warns when `AGENTS.md` or `.github/copilot-instructions.md` names something the map masks, as Copilot puts those files into its prompt as written. `veilio guard uninstall --agent copilot` removes exactly what install added. A Copilot newer than the verified version is refused unless `--accept-unverified` is given. An older one than the verified version is refused, with the fix: update Copilot (`copilot update`). Copilot updates itself, so the guard checks the version again at every session start, and a newer minor or major version stops the guard for that session. `@veilio-inc/guard` is published for the first time, as the hook program the hooks run.
