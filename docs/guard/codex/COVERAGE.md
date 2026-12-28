# The Veilio guard on Codex: what it covers

Verified on Codex **0.180.0**: the CLI (`codex`). The IDE extension and the ChatGPT app start the same program with the same hooks file, but no guarded session has been run in them yet. `veilio guard install --agent codex` refuses an older version and a newer minor or major one (0.181, 1.0), and `--accept-unverified` does not change that. Codex is updated apart from Veilio, so the guard reads the version again in every session, from the session's own log: in a newer minor or major version, or when the version cannot be read, it refuses every tool.

**The guard does not run until you trust its hooks.** Codex skips a hook nobody has trusted and does not say so. After the install, open Codex, type `/hooks` and trust the four Veilio hooks. `veilio guard status` names each session of the last day in which the guard did not run.

Under each heading: what the guard does, what it cannot do, and what stands behind each claim. That is either a test in this repository, named as `file` › test name, or a live run against Codex 0.180.0 (2026-12-24, 2026-12-27 and 2026-12-28).

## Refuse a tool call

- A shell command that names a file Veilio keeps from the model (`.env`, keys, certificates and the like) is refused before it runs, with the reason shown to the model. Test: `packages/guard/tests/adapters/codex.test.ts` › is refused when it %s
- The paths in a command are read from the folder the model chose for it, which Codex tells the guard (live run of 2026-12-28). No command runs in a folder kept from the model (`.aws`, `.kube` and the like), nor in one where a rule of yours names a file (`config`, for `config/plans.ts`), whatever the command names. Should the command run in another folder, its paths are checked again there before it starts, and it does not run if one is a file kept from the model. Tests: `packages/guard/tests/adapters/codex.test.ts` › is judged from the folder it runs in; `packages/guard/tests/adapters/codex.test.ts` › does not run in a folder kept from the model, whatever it names: %s; `packages/guard/tests/adapters/codex.test.ts` › does not run in a folder a rule names a file in, as no cd goes there; `packages/guard/tests/mask-filter.test.ts` › a command run in another folder is judged by the files there; `packages/guard/tests/mask-filter.test.ts` › %s: in another folder a command that names a file kept from the model does not start
- A command that zsh or bash, whichever of them is installed, does not read as complete, or one that names the terminal (`/dev/tty`), is refused: its output could not be masked. Test: `packages/guard/tests/adapters/codex.test.ts` › is refused when it %s
- A shell command gets real names back only to read files or run tests: a test runner, `cat`, `head`, `tail`, `wc`, `ls`, `grep`, `rg`, `find`, or `sed -n` with only a range of lines to print (`sed -n '1,80p'`). Tests: `tests/guard/shell.test.ts` › is a reader: %s; `tests/guard/shell.test.ts` › is refused in any other form: %s
- A tool that runs on another machine, a tool the guard does not know, and a tool call with a field it does not know that holds text are refused. Tests: `packages/guard/tests/adapters/codex.test.ts` › is refused on another machine, and with a field the guard does not know; `packages/guard/tests/adapters/codex.test.ts` › an image, and a tool it does not know, are refused, a subagent is not
- `view_image` is refused: an image cannot be masked. Test: `packages/guard/tests/adapters/codex.test.ts` › an image, and a tool it does not know, are refused, a subagent is not
- An MCP tool call that names a file kept from the model is refused. Test: `packages/guard/tests/adapters/codex.test.ts` › an MCP call keeps its placeholders, and may not name a file kept from the model
- **Not covered:** a command written to get past the guard. The guard stops accidental reads, not an agent set on getting around it.

## Change a tool's arguments

- A command and a patch get the real names back as they run. Codex keeps the arguments it was given in the history, so the model goes on seeing placeholders (live run of 2026-12-24). Tests: `packages/guard/tests/adapters/codex.test.ts` › gets the real names its placeholders stand for; `packages/guard/tests/adapters/codex.test.ts` › gets the real names
- When Codex asks you to approve a command, it shows the command as it will run: with the real names, and piped into Veilio's filter. The approval of dangerous commands and your own rules still apply (live run of 2026-12-27). **Not covered:** a `forbidden` rule was not tried in a live session.
- A patch that holds a placeholder the map does not have, writes a file kept from the model or the guard's own files, or writes back a removed credential, is refused. Test: `packages/guard/tests/adapters/codex.test.ts` › is refused when it %s
- Files Codex loads as instructions (`AGENTS.md`, `AGENTS.override.md`) are read without masking, so neither a patch nor a command may put a real name into one. Tests: `packages/guard/tests/adapters/codex.test.ts` › is refused when it %s; `packages/guard/tests/adapters/codex.test.ts` › may not put a real name into instructions Codex loads
- MCP tools receive placeholders, never real names. Test: `packages/guard/tests/adapters/codex.test.ts` › an MCP call keeps its placeholders, and may not name a file kept from the model
- **Not covered:** a script that writes such a file itself, or reaches it by a link or a pattern.

## Replace what the model reads

- The output of a shell command is masked before Codex reads it, and the command keeps its exit code. Test: `packages/guard/tests/adapters/codex.test.ts` › runs piped into the filter: masked output, its own exit code
- A command that ends within 5 seconds is masked whole. One that runs on is masked in blocks of whole lines. A block never ends inside a private key, a file's patch, or the lines under a file's name. Test: `packages/guard/tests/mask-filter.test.ts` › the patch of a file kept from the model is dropped, however it is split
- The result is checked once more when the command ends. Test: `packages/guard/tests/adapters/codex.test.ts` › what a filtered command printed around the filter is masked
- Output that cannot be masked is withheld with a reason, never passed on. Test: `packages/guard/tests/adapters/codex.test.ts` › a result that did not come through the filter is replaced, masked
- MCP results are masked. Codex has no way to change a result except to block it with a text in its place, so the model reads the masked result as blocked, with a note that the tool itself did not fail. Test: `packages/guard/tests/adapters/codex.test.ts` › an MCP result is replaced masked, one with nothing to mask is left alone
- A project's first index that the session's start cannot finish in 15 seconds goes on in the background. Tests: `packages/guard/tests/adapters/codex-index.test.ts` › goes on in a program of its own after the hook that started it; `packages/guard/tests/adapters/codex-index.test.ts` › is finished and saved, and the hooks take it over
- **Not covered:** the first minutes in a large project Veilio has not indexed yet. A result that names a source file Veilio cannot find is withheld until the index is ready, and the model is told to run the command again. Test: `packages/guard/tests/adapters/codex-index.test.ts` › withholds a file it cannot place at once, and says to wait
- **Not covered:** a program that writes to the terminal itself, in a command that runs on. What it prints there reaches the model before the check at the end.
- **Not covered:** more than 2,000,000 characters of output waiting to be checked at once. It is withheld.
- **Not covered:** Codex's reply to you. It shows placeholders; the files it wrote hold the real names.

## Mask the typed prompt

- A prompt that holds a credential is blocked, and you are told to take it out. The credential stays removed for the rest of the session. Test: `packages/guard/tests/adapters/codex.test.ts` › with a credential is blocked, and the credential stays removed after it
- **Not covered:** names you type. Codex does not let a hook change a prompt, so they reach the model as you wrote them. Test: `packages/guard/tests/adapters/codex.test.ts` › without one is let through, a project name included
- **Not covered:** the message Codex sends to a subagent, and what Codex puts in its own prompt (`AGENTS.md`). Install warns when `AGENTS.md` names something the map masks.

## A hook that crashes

- A hook that cannot start (Node gone, the CLI removed) stops the call: its command then ends the way Codex reads as a refusal. Test: `packages/cli/tests/guard-codex.test.ts` › a guard that cannot start stops Codex: exit 2 with a reason, in any shell
- A session that did not start under the guard is refused everything. Test: `packages/guard/tests/adapters/codex.test.ts` › one that did not start under the guard is refused everything
- The session's file is in the project, where a program Codex runs can write. If it was changed so that something would be forgotten, everything is refused. Test: `packages/guard/tests/adapters/codex.test.ts` › its file changed by a program (%s): everything is refused
- **Not covered:** a hook program that is killed together with the shell that started it. Codex then runs the call.

## A hook that times out

- The guard answers within 25 seconds, and install gives each hook 125. Test: `packages/cli/tests/guard-codex.test.ts` › adds one hook to each event, and says that it must be trusted
- **Not covered:** a hook that still runs after that. Codex then runs the call.

## Admin-enforced hooks

- **Not offered:** the install is personal, in your own Codex hooks file (`~/.codex/hooks.json`, or under `CODEX_HOME`). You, or a program running as you, can remove it.

## Tools that skip hooks

- A subagent's tools run the same hooks, under the session that started it. Test: `packages/guard/tests/adapters/codex.test.ts` › a subagent’s runs under its parent’s session
- **Not covered:** hooks you have not trusted, or have turned off in Codex. The guard does not run then; `veilio guard status` says so afterwards. Test: `packages/cli/tests/guard-codex.test.ts` › a Codex session the guard has nothing of is named, with what to do
- **Not covered:** text Codex types into a command that is still running (`write_stdin`) runs no hook. What the command prints is still masked.
- **Not covered:** a session resumed after Codex was updated. Its log keeps the version that began it, so the update is not noticed.
- **Out of scope:** Codex in the cloud, and Windows.
