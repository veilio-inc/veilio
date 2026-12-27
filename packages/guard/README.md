# @veilio-inc/guard

The veilio-guard core: it masks what a coding agent's tools return before the
model reads it, and restores the real names in what the agent writes. It runs
on your machine and opens no network connection.

You don't install this package by hand. The CLI wires it in:

```bash
npm install -g @veilio-inc/cli
veilio guard install --agent copilot     # GitHub Copilot CLI
veilio guard install --agent codex       # Codex
veilio guard uninstall --agent copilot   # removes exactly what install added
veilio guard status                      # which sessions the guard ran in
```

`guard install` indexes the project, writes the guard's hooks file into
Copilot's hooks folder (`~/.copilot/hooks/veilio-guard.json`), and prints what
the guard covers and what it does not. Each hook runs `veilio-guard copilot`,
the program this package provides.

For Codex the hooks go into `~/.codex/hooks.json`, beside any you have there.
Codex skips hooks nobody has trusted: open Codex, type `/hooks` and trust the
four Veilio hooks.

The [Claude Code guard](../../plugins/veilio-guard/README.md) runs the same
core, from a copy inside the plugin.

## What it covers

[docs/guard/copilot/COVERAGE.md](../../docs/guard/copilot/COVERAGE.md) lists,
row by row, what the guard masks, refuses and restores on Copilot, what it
does not cover, and the test behind each row.
[docs/guard/codex/COVERAGE.md](../../docs/guard/codex/COVERAGE.md) does the
same for Codex.

## Requirements

Node 24 or newer, and a Copilot CLI no older than the version the guard was
verified on. `guard install` refuses a newer minor or major version unless
`--accept-unverified` is given. Copilot updates itself, so the guard checks
the version again at every session start: a newer minor or major version, or
one it cannot read, stops the guard for that session. On Codex the guard does
the same check before every tool, and `--accept-unverified` has no effect.
