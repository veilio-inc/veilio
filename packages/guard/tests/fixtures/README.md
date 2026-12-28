# Recorded hook payloads (spec 069, research R6)

Recorded live on 2026-11-02 in a throwaway project, one file per event kind and tool. Three things were replaced, and nothing else changed:

- the project path, by `<project>`;
- the home directory, by `<home>`;
- the fake key, by AWS's documented example `AKIAIOSFODNN7EXAMPLE`.

- `copilot/1.0.105`: the runtime version the session reported (the binary was 1.0.91). `apply_patch` arguments are a plain string. `preToolUse-rg-paths-string.json` is rebuilt (its `_rebuilt` field says how): Copilot sent `rg`'s `paths` as one string in the T021 live run.
- `codex/0.164.0`: the Codex bundled in the ChatGPT app (0.164.0-alpha.11.1).
- `antigravity/1.0.7`: `agy -p`. Two tool sets were seen in different sessions. `PreToolUse-run_command.json` is rebuilt (its `_rebuilt` field says how): its arguments come from a probe log, wrapped in a recorded envelope.
- `codex/0.180.0`: recorded on 2026-12-24 with the Codex bundled in the ChatGPT app (0.180.0-alpha.5.1). `PostToolUse-Bash-polled.json` is a command that ran on while the model polled it: it holds only the last piece of the output. The wrapper's folder is replaced by `<live>`. `PermissionRequest-Bash`, `*-mcp`, `*-view_image`, `SessionStart-resume`, `SessionStart-compact`, `PreCompact` and `PostCompact` were recorded on 2026-12-27, same version.
