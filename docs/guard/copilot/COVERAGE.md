# The Veilio guard on GitHub Copilot CLI: what it covers

Verified on Copilot CLI **1.0.105** (the runtime version `copilot --version` prints). `veilio guard install --agent copilot` refuses a newer minor or major version (1.1, 2.0) unless given `--accept-unverified`. A newer patch version (1.0.106) installs without a warning.

Each section below is one row of the vendor table checked on 2026-11-01. Under it: what the guard does, what it cannot do, and what stands behind each claim. That is either a test in this repository, named as `file` › test name, or a live run against Copilot 1.0.105 (2026-11-02 and 2026-11-05).

## Refuse a tool call

- A read or search of a file Veilio keeps from the model (`.env`, keys, certificates and the like) is refused before it runs, with the reason shown to the model. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a read of .env is refused; `packages/guard/tests/adapters/copilot.test.ts` › rg over several paths checks every one: .env among them is refused
- A tool the guard does not know is checked before it runs: a raw-only path anywhere in its arguments refuses it. Test: `packages/guard/tests/adapters/copilot.test.ts` › a tool the adapter does not know is checked before it runs: a raw-only path refuses it
- A patch whose files cannot be named, or a shell command carrying a placeholder, is refused, because its writes could not be restored. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a patch whose header does not parse is refused, for an ordinary file too; `packages/guard/tests/restore-on-disk.test.ts` › a shell command carrying a placeholder is refused: its writes cannot be named
- The refusal's reason reaches the model (`permissionDecisionReason`, confirmed in the live run of 2026-11-05). Test: `packages/guard/tests/adapters/contract.test.ts` › runs every answer the moment allows: written as its contract row, or refused

## Change a tool's arguments

- **Not used:** the guard does not restore real names through rewritten arguments. In the live run, Copilot wrote rewritten arguments back into the conversation history, so the model read the real names in its next request.
- Instead, an edit runs with placeholders. Before it, the files it will change are masked on disk. After it, they are restored on disk with the real names, all or nothing: if any file cannot be restored, every file goes back to how it was before the tool. The live run confirmed it for a patch to an existing file. Tests: `packages/guard/tests/restore-on-disk.test.ts` › edit on an existing file: old_str with a placeholder matches, and the real name comes back; `packages/guard/tests/restore-on-disk.test.ts` › apply_patch on an existing file: context lines with a placeholder match, and the file is restored; `packages/guard/tests/restore-on-disk.test.ts` › a written file whose restore refuses is put back, and the result says so; `packages/guard/tests/restore-on-disk.test.ts` › a refused restore after a rename puts the original file back
- A tool that never runs after its files were masked (refused, declined at Copilot's permission prompt, cut off at the deadline) gets its files back when the turn ends, or straight away when the guard itself refuses it. A restore cut short partway is finished when the turn ends. Tests: `packages/guard/tests/restore-on-disk.test.ts` › an edit that never ran: its masked file is restored at %s; `packages/guard/tests/restore-on-disk.test.ts` › a turn end leaves the stash of another Copilot process that is still running; `packages/guard/tests/restore-on-disk.test.ts` › a session start restores the stash of a process that has exited, and leaves a live one; `packages/guard/tests/restore-on-disk.test.ts` › a sweep never reverts a file that changed since: it is left as it is, and its stash kept; `packages/guard/tests/restore-on-disk.test.ts` › an edit refused after its file was masked (the session could not be saved): the file goes back at once; `packages/guard/tests/restore-on-disk.test.ts` › an after-tool restore that fails partway keeps its stash, and the turn end finishes it
- **Not covered:** while an edit runs, the files it changes hold placeholders on disk. A file watcher or another program reading them in that moment sees placeholders. If the tool never runs, they hold them until the turn ends. If Copilot itself is killed mid-turn, they hold them until the next Copilot session starts in the project. A file that changed in the meantime (your own edit) and cannot be restored is left as it is, never reverted; its original stays under `~/.veilio/stash`.

## Replace what the model reads

- The results of `view`, `rg`, `glob`, `bash`, `apply_patch`, `edit` and `create` are masked before the model reads them. The live run confirmed it for `view`, `rg`, `bash` and `apply_patch`. Tests: `packages/guard/tests/adapters/copilot.test.ts` › %s: the result comes back masked as modifiedResult; `packages/guard/tests/adapters/copilot.test.ts` › %s: the result comes back masked too; `packages/guard/tests/adapters/copilot.test.ts` › postToolUse-apply_patch: string arguments are read, and the result is masked
- **Not covered:** searching for a masked name. The model knows only the placeholder, and the files on disk hold the real name, so a search for it finds nothing.
- In a search result, the lines from a file Veilio keeps from the model are removed, and the result says how many. Tests: `packages/guard/tests/adapters/copilot.test.ts` › rg lines from a raw-only file are dropped from the result, and the result says so; `packages/guard/tests/adapters/copilot.test.ts` › inside a raw-only block, a content line naming another existing file does not end the block; `packages/guard/tests/adapters/copilot.test.ts` › a raw-only heading for a path that is not on disk still starts a dropped block
- A result the guard cannot check, from a tool it does not know, or not checked in time, is withheld, never passed on. Tests: `packages/guard/tests/adapters/copilot.test.ts` › a result the guard cannot check is withheld, never passed through; `packages/guard/tests/adapters/copilot.test.ts` › its result is withheld, never passed on; `packages/guard/tests/hook-main.test.ts` › synchronous work past the deadline at %s: answers %s in time and stops the worker
- **Not covered:** a tool call that fails. Copilot sends its error to a separate event (`postToolUseFailure`), and in the live run an answer there could not replace it: only extra text is added. So a failed call's error text reaches the model as the tool wrote it. The errors seen named a path and no file content (a missing file, an edit whose text was not found), but a path can itself hold a real name, a folder named after the project's code for one. A shell command that fails is not one of these: it arrives as an ordinary result and is masked.

## Mask the typed prompt

- The prompt reaches the model masked, through the copy Copilot sends to the model (`userPromptTransformed`, confirmed in the live run). Test: `packages/guard/tests/adapters/copilot.test.ts` › userPromptTransformed: the transformed prompt comes back masked
- A credential removed once stays removed for the rest of the session, even though each hook event is a new process. Test: `packages/guard/tests/adapters/copilot.test.ts` › a credential destroyed in one event stays redacted in the next (each is a new process)
- **Not covered:** a removed credential is recognised again only where it stands apart, separated by spaces, quotes, `=`, `:` or a list's commas. Glued to other text (`tokenAbc123…`, or `&key=Abc123…` in a URL), it is not recognised as the one removed earlier. It is masked again only if the credential rules find it again by themselves.
- **Not covered:** the prompt Copilot shows on your screen and keeps locally is your own text. Only the copy sent to the model is masked.

## A hook that crashes

- Before a tool, Copilot refuses the call when the hook fails. The guard also answers for itself: a hook that throws, or whose worker dies, answers safely (refuse before a tool, withhold after it, block a prompt). Tests: `packages/guard/tests/hook-main.test.ts` › a throw answers safely, without the error’s text; `packages/guard/tests/hook-main.test.ts` › a worker that dies answers safely
- Install checks that the Node on PATH, which the hooks start, is version 24 or newer. It refuses a CLI that runs from a one-off cache such as npx, which may be cleared under the hooks. Tests: `packages/cli/tests/guard-install.test.ts` › the Node the hooks will start is older than 24: refused, nothing written; `packages/cli/tests/guard-install.test.ts` › a CLI run from the npx cache is refused: the cache may be cleared under the hooks
- **Not covered:** a hook that cannot start at all (Node removed from PATH, the CLI uninstalled), one that is killed, and an event the guard cannot read (a Copilot version that changed its event format). After a tool, Copilot then passes the raw result to the model. The version check at install is the guard against the last of these.

## A hook that times out

- The guard answers within its own deadline of 5 seconds, well inside the 30 seconds the install gives each hook. Tests: `packages/guard/tests/hook-main.test.ts` › synchronous work past the deadline at %s: answers %s in time and stops the worker; `packages/cli/tests/guard-install.test.ts` › is well above the deadline the guard answers within, so only a hung hook reaches it
- **Not covered:** a hook that still runs past 30 seconds (a machine under heavy load, a hung process). Copilot then lets the raw result through, as the live run showed.

## Admin-enforced hooks

- **Not offered:** the install is personal, a Copilot plugin under your home directory. You, or anyone using your account on the machine, can disable or remove it. Copilot's policy hooks (`/etc/github-copilot/policy.d`) are not used.

## Tools that skip hooks

- **Not covered:** MCP tools that skip hooks. Whether Copilot runs hooks for MCP tools is not confirmed. A tool the guard does not know has its result withheld, so an MCP tool that does run hooks gets no result through unchecked.
- **Out of scope:** the Copilot cloud agent (its hooks live in the repository, so anyone with commit access can remove them) and Copilot in VS Code.
