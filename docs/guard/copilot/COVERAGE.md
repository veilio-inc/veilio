# The Veilio guard on GitHub Copilot CLI: what it covers

Verified on Copilot CLI **1.0.105** (the runtime version `copilot --version` prints). `veilio guard install --agent copilot` refuses a newer version unless given `--accept-unverified`.

Each section below is one row of the vendor table checked on 2026-11-01. Under it: what the guard does, what it cannot do, and what stands behind each claim (a test in this repository, named as `file` › test name, or a live run recorded in spec 069's `live/copilot.md`). A claim marked **live check pending** has a test with recorded payloads but has not yet been run against a real Copilot session.

## Refuse a tool call

- A read, search or edit of a file Veilio keeps from the model (`.env`, keys, certificates and the like) is refused before it runs, with the reason shown to the model. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a read of .env is refused; `packages/guard/tests/adapters/copilot.test.ts` › rg over several paths checks every one: .env among them is refused
- A tool the guard does not know is checked before it runs: a raw-only path anywhere in its arguments refuses it. Test: `packages/guard/tests/adapters/copilot.test.ts` › a tool the adapter does not know is checked before it runs: a raw-only path refuses it
- A patch whose files cannot be named, or a shell command carrying a placeholder, is refused: its writes could not be restored. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a patch whose files cannot be named is refused before it runs; `packages/guard/tests/restore-on-disk.test.ts` › a shell command carrying a placeholder is refused: its writes cannot be named
- The refusal's reason reaches the model through `permissionDecisionReason`. **Live check pending.**

## Change a tool's arguments

- The guard does **not** restore real names through rewritten arguments. Copilot writes rewritten arguments back into the conversation history, so the model would read the real names in its next request (live row 6).
- Instead, an edit runs with placeholders. Before it, the files it will change are masked on disk. After it, they are restored on disk with the real names, all or nothing: if any file cannot be restored, every file goes back to how it was before the tool. **Live check pending** for an edit and a patch to an existing file. Tests: `packages/guard/tests/restore-on-disk.test.ts` › edit on an existing file: old_str with a placeholder matches, and the real name comes back; `packages/guard/tests/restore-on-disk.test.ts` › apply_patch on an existing file: context lines with a placeholder match, and the file is restored; `packages/guard/tests/restore-on-disk.test.ts` › a written file whose restore refuses is put back, and the result says so; `packages/guard/tests/restore-on-disk.test.ts` › a refused restore after a rename puts the original file back
- **Not covered:** while the edit runs, the files it changes hold placeholders on disk. A file watcher or another program reading them in that moment sees placeholders.

## Replace what the model reads

- The results of `view`, `rg`, `glob`, `bash`, `apply_patch` and edits are masked before the model reads them (live row 5, for `view`, `rg`, `bash`, `apply_patch`). Tests: `packages/guard/tests/adapters/copilot.test.ts` › %s: the result comes back masked as modifiedResult; `packages/guard/tests/adapters/copilot.test.ts` › postToolUse-apply_patch: string arguments are read, and the result is masked
- In a search result, the lines from a file Veilio keeps from the model are removed, and the result says how many. Tests: `packages/guard/tests/adapters/copilot.test.ts` › rg lines from a raw-only file are dropped from the result, and the result says so; `packages/guard/tests/adapters/copilot.test.ts` › inside a raw-only block, a content line naming another existing file does not end the block; `packages/guard/tests/adapters/copilot.test.ts` › a raw-only heading for a path that is not on disk still starts a dropped block
- A result the guard cannot check in time, or from a tool it does not know, is withheld, never passed on. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a result the guard cannot check is withheld, never passed through; `packages/guard/tests/adapters/copilot.test.ts` › its result is withheld, never passed on
- **Not covered yet:** a tool call that fails. Copilot sends a failed call's output to a separate event (`postToolUseFailure`), which the guard does not register yet. Until it does, a failed call's error text reaches the model unmasked.

## Mask the typed prompt

- The prompt reaches the model masked, through the model-facing copy (`userPromptTransformed`, live row 4). Test: `packages/guard/tests/adapters/copilot.test.ts` › userPromptTransformed: the transformed prompt comes back masked
- A credential removed once stays removed for the rest of the session, though each hook event is a new process. Test: `packages/guard/tests/adapters/copilot.test.ts` › a credential destroyed in one event stays redacted in the next (each is a new process)
- **Not covered:** the prompt Copilot shows on your screen and keeps locally is your own text; only the copy sent to the model is masked.

## A hook that crashes

- Before a tool, Copilot refuses the call when the hook fails. The guard also answers for itself: a hook that throws, or whose worker dies, answers safely (refuse before a tool, withhold after it, block a prompt). Tests: `packages/guard/tests/hook-main.test.ts` › a throw answers safely, without the error’s text; `packages/guard/tests/hook-main.test.ts` › a worker that dies answers safely
- **Not covered:** a hook that cannot start at all (Node missing from PATH, the hook program deleted) or is killed. After a tool, Copilot then passes the raw result to the model. Install checks that the Node on PATH is version 24 or newer. It also refuses a CLI that runs from a one-off cache such as npx. Tests: `packages/cli/tests/guard-install.test.ts` › the Node the hooks will start is older than 24: refused, nothing written; `packages/cli/tests/guard-install.test.ts` › a CLI run from the npx cache is refused: the cache may be cleared under the hooks

## A hook that times out

- The guard answers within its own deadline of 5 seconds, well inside the 30 seconds the install gives each hook (`timeoutSec`). Test: `packages/guard/tests/failclosed.test.ts` › the per-agent deadlines sit inside each agent’s own hook limit
- **Not covered:** a hook that still runs past 30 seconds (a machine under heavy load, a hung process). Copilot then lets the raw result through (live row 7).

## Admin-enforced hooks

- Not offered. The install is personal: a Copilot plugin under your home directory, which you, or anyone with your account on the machine, can disable or remove. Copilot's policy hooks (`/etc/github-copilot/policy.d`) are not used.

## Tools that skip hooks

- MCP tools: whether Copilot runs hooks for them is not confirmed. A tool the guard does not know has its result withheld, so an MCP tool that does run hooks gets no result through unchecked. One that skips hooks is not covered.
- Out of scope: the Copilot cloud agent (its hooks live in the repository, so anyone with commit access can remove them) and Copilot in VS Code.
