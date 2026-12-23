# Using Veilio from the terminal and from AI coding tools

Veilio ships two command-line packages:

- **`@veilio-inc/cli`** (`veilio`): anonymize and restore code in a terminal, a
  pipe, a pre-commit hook or CI.
- **`@veilio-inc/mcp`** (`veilio-mcp`): the same engine as an MCP server, so an AI
  coding assistant (Claude Code, Claude Desktop, Xcode, Cursor, VS Code) can
  read files masked through it and restore its own answers.

> **Veilio is a set: install the guard, the CLI and the MCP server together.** Each does one job, and all three share one map (`.veilio/map.json`).
>
> - **[veilio-guard](../plugins/veilio-guard/README.md)** keeps your names from the model while a coding agent works: it masks everything the agent reads - files, command output, search results and your prompts. This plugin is the guard for Claude Code; for the GitHub Copilot CLI, `veilio guard install --agent copilot` installs it. Other agents are in progress.
> - **The CLI (`@veilio-inc/cli`)** does what the guard cannot, because the guard makes no network call: `veilio scrub` builds the map before the first session, `veilio maps pull` brings in your team's map and its numbers, `veilio rules pull` your custom rules, `veilio restore` brings back the names in an answer, and `veilio scan` stops a live key in a commit or in CI.
> - **The MCP server (`@veilio-inc/mcp`)** gives the agent tools of its own: read a file masked, restore an answer (opt-in), scan for secrets. In an agent the guard does not cover yet, it is the way in - with the agent's own file and shell tools turned off.
>
> **Without the guard, the CLI and the MCP server protect only what passes through them.** An agent that reads files and test output with its own tools sends them to the model as written: in our benchmark (spec 067, run 3), project names reached the model in 93-95 of 96 sessions with the MCP server or the CLI alone, and in 0 of 96 with the guard.

Both work **offline and without an account**. A Veilio Cloud subscription adds
your saved maps, your team's shared placeholders and your custom rules.

Node.js 24 or newer is required.

### Do I need an account?

**No - not for anonymizing and restoring.** Without signing in, the CLI and the
MCP server work fully on their own:

- the symbol map is saved in the project, in `.veilio/map.json`, so `restore`
  works in the next session too, and the CLI and the MCP server share it (mask in
  your assistant, restore in the terminal, or the other way round);
- to take a map to another machine or a colleague, use the web app's encrypted
  `.veilio` export and import.

**A Veilio Cloud subscription** adds what needs a server: your maps synced across
devices and between the web app, CLI and MCP (end-to-end encrypted), your team's
shared placeholder numbering, custom rules, and team key management. Only these
need `veilio login`; everything in section 2 works without it.

---

## 1. Install

```bash
npm install -g @veilio-inc/cli @veilio-inc/mcp
veilio --version
```

Or run either without installing: `npx -y @veilio-inc/cli --help`.

---

## 2. The terminal, offline

```bash
veilio scrub src/billing.ts | pbcopy     # anonymize; the map goes to .veilio/map.json
pbpaste | veilio restore                 # put the real names back into the AI's answer
pbpaste | veilio restore --strict > f.ts # the same, but write nothing if a placeholder would be left
veilio scan .env config.yml             # credentials only; exits 1 on a credential
veilio map                               # show the current symbol map (--clear to wipe it)
```

- Output goes to **stdout**; summaries and warnings go to **stderr**, so pipes stay clean.
- The symbol map lives in `.veilio/map.json` in the project (found by walking up to
  the git root). It holds the real names, so it is written 0600 and `.veilio/` gets
  its own `.gitignore`: it is never committed. The CLI and the MCP server refuse a
  map that git tracks, one reached through a link, one another user on the machine
  owns (list a store's full path in `VEILIO_TRUST_STORE_OWNER` to accept it on purpose), and a `.veilio/.gitignore` whose only pattern is not `*`. Outside git they
  cannot tell a map you made from one that came with the files.
- The pre-commit hook (`packages/cli/hooks/pre-commit`) scans each staged file under
  its own name, the whole commit in one `veilio scan --blobs` run.
- `--language` forces a language when auto-detection guesses wrong;
  `--secrets warn|off` changes how detected credentials are handled (default: redact,
  irreversibly).

Exit codes: `0` clean, `1` findings (use it to stop a commit or a CI job): a
credential from `scan` (with `--strict`, any finding, emails and private IPs
included), or a placeholder or redaction `restore --strict` would have left; `2` usage or
I/O error.

`restore` names every placeholder it could not put back, on stderr: one no map
explains, one whose shape the AI changed (`__fn__1` for `__FN__1`), one your
team's maps disagree on. Without `--strict` the text is still written, so read
the warnings before you paste it.

---

## 3. Connecting the CLI to Veilio Cloud

```bash
veilio login                  # email, password - and the authentication code if 2FA is on
veilio whoami                 # who is signed in (no network request)
veilio maps list              # your maps and your team's, with ids
veilio maps pull <id>         # bring one into .veilio/map.json
veilio maps push [name]       # upload the local map as a new personal map
veilio maps push --team [name] # publish it as the team's map instead
veilio maps update <id>       # replace a Cloud map's entries with the local map's, in place
veilio maps rm <id>           # remove a map from Cloud
veilio projects               # your team's projects; * marks the one in use
veilio projects use <name>    # work in that project (the MCP server follows)
veilio vault unlock           # keep the personal-maps key here (7 days) - for the MCP server
veilio vault lock             # remove it, and the personal rules, from this machine
veilio rules pull             # fetch your custom rules (personal and team)
veilio team unlock            # open your team key with your vault passphrase (kept 7 days)
veilio team lock              # remove the unlocked team key, and the team rules, from this machine
veilio team trust <team> <fp> # confirm a teammate's key by its fingerprint, so maps can be saved under it
veilio keys fingerprint       # your own key fingerprint, for teammates who confirm a key you granted
veilio logout                 # revoke the session and remove local credentials
```

- `login` needs a plan that includes the terminal. Accounts with two-factor
  authentication are asked for the code (an authenticator code or a recovery code).
- **Personal maps** are decrypted on your machine: `pull`, `push` and `update` ask
  for your **vault passphrase**, which never leaves the machine - or, after
  `veilio vault unlock`, use the personal-maps key it keeps instead. That key opens
  personal maps and nothing else; the passphrase and the vault key are never kept.
- `maps update` keeps the map's id, name and project. It refuses an update that
  would drop entries unless you pass `--allow-drop`, a team map whose placeholders
  clash with another team map, a teammate's map, and a map that changed in Cloud
  since it was read.
- `pull` never drops a placeholder the project's map has and the pulled map
  lacks or names differently: text masked with it would no longer restore. It
  stops and names them; push the local map first, or pass `--force` to replace it.
- **Team maps** open with the team key, which `veilio team unlock` stores for
  7 days (0600, under `~/.veilio/`). Run it again after 7 days, after the team key
  is rotated, or after you join a team.
- **Writing needs a confirmed key.** `team unlock` reads with every team key it
  opens, but team maps are saved (by `maps push --team`, `maps update` and the MCP
  server's map tools) only under the newest version of the team key that Cloud
  holds for you - if a newer version was refused or did not open, nothing is
  written under an older one, until that version is stored and writable or, if
  your team removed it and Cloud no longer offers it,
  `veilio team unlock --forget-refused` (which helps only if the newest key it
  then stores is writable) - and only when you made it, or confirmed the
  teammate who granted it and they are still an active member. For a teammate not yet confirmed it
  prints their key's fingerprint: compare it with the one they see on their
  dashboard under "Your key fingerprint" (or from `veilio keys fingerprint`),
  then run `veilio team trust <team> <fingerprint>`. Until then a write is
  refused with `Not saved: the newest key for team "…" is not confirmed on this
  device.` and nothing is sent; so is a `scrub --team` that would reserve numbers
  for a custom rule's placeholder. A key granted by someone no longer an active
  member reads and never writes. A key that changed for a confirmed teammate, or
  one labelled as yours that is not, is not stored at all; to accept a changed
  key, compare its fingerprint and run `veilio team trust` with it, which asks
  Cloud for the team's keys again and for your vault passphrase. After upgrading, run
  `veilio team unlock` once; a teammate's grant then needs one `team trust` per
  device.
- **Custom rules** (whitelist and replace, set in the web app) are applied by
  `veilio scrub` from the copy `rules pull` saves - rules are never fetched by
  `scrub` - and it prints how many rules it applied and how old the copy is; pull
  again after the rules change.
- **Team numbering.** Signed in to a team with the key unlocked, `veilio scrub`
  numbers from the team's maps, as the web app and the MCP server do, so your
  terminal's placeholders mean the same thing to a teammate. Locked or offline, it
  masks from the project's map and says so. Signed out, it makes no request.
- Self-hosted: `veilio login --instance https://veilio.example.com`.

Everything is stored under `~/.veilio/` (credential and chosen project, team key,
personal-maps key, rules), each file 0600. `logout` removes all of them.

---

## 4. The MCP server

Once connected, your assistant gets four tools, and `restore_text` as a fifth
when you switch it on - and, once you are signed in to Veilio Cloud, eight more
for maps, the team and projects (below):

| Tool | What it does |
|---|---|
| `anonymize_file` | Reads a file inside the project root and returns it anonymized, so the assistant gets the masked text without reading the file itself. In comments only names the map holds are masked; the result says how much comment text was left as written. A raw-only file (.env, private keys, credential stores, .veilio/) is refused, never read. |
| `anonymize_text` | Anonymizes text you or the assistant pass in. |
| `restore_text` | Off unless the server is started with `VEILIO_MCP_RESTORE=1` (below). Puts real names back into an answer and strips AI noise. Lists what it could not restore; with `strict: true` it returns an error instead of text that still holds a placeholder or a redaction. A redacted value (`__REDACTED_CREDENTIAL_1__`) cannot be restored, so it is always named: that text is not the original file. |
| `scan_secrets` | Reports credentials without putting their values in context: a finding shows only a value's last four characters and its length. A raw-only file is refused, never read. |
| `symbol_map_summary` | Counts and categories in the current map, never the names. |

Signed in, the assistant also gets `maps_list`, `maps_pull`, `maps_create`,
`maps_update`, `maps_remove`, `team_status`, `projects_list` and `projects_use`:
the CLI's own commands, refusing in the same words. Removing a map, an update
that drops entries and a pull with `force` are **off** unless you start the server
with `VEILIO_MCP_DESTRUCTIVE=1` in its environment (set it in your own environment or in your user-level MCP configuration; the server ignores it in a project's own configuration files), and a removal must repeat the map's exact name. Run
`veilio vault unlock` once for personal maps, and `veilio team unlock` for team
maps. No result ever contains a passphrase, a key or an encrypted map.

Every anonymize result states:

- **`Namespace: team`** - placeholders come from your team's shared maps, so
  teammates' assistants agree on what `__FN__3` means.
- **`Namespace: local`** - not signed in, offline, no team plan, or the team key is
  not unlocked. Fully functional; the team simply does not share numbering.
- **`Custom rules:`** - how many of your rules were applied and whether they came
  from Cloud or from the last `veilio rules pull`.

The server reads the same `~/.veilio/` files the CLI writes. To use team
placeholders from an assistant, run **`veilio login`** and **`veilio team unlock`**
once in a terminal first; the assistant never asks for a passphrase.

Options: `--root <dir>` limits the files the server may read (paths outside it
are refused); `--map <path>` uses a specific map file.

**One client per session.** `--root` limits which files the server reads; it does
not clear what the assistant already read. If you work for several clients, a
session that read client A's code still holds it after you switch to client B,
and the model can repeat one of A's names in B's work. Without a team
namespace, placeholders are numbered per project too, so `__CLS__1` means a
different class in each repo, and restoring an answer about A through B's map
puts B's names into it. Start a new
session for each client, opened from that client's repo root.

---

## 5. Connecting your assistant

In every client the command is `npx -y @veilio-inc/mcp --root <project>`. If the
client cannot find `npx` (GUI apps often do not see your shell's `PATH`), use
absolute paths: `which npx` or `which veilio-mcp` shows them.

### Claude Code (terminal, VS Code or JetBrains extension)

```bash
cd your-project
claude mcp add veilio -- npx -y @veilio-inc/mcp --root .
claude mcp list          # veilio should be listed as connected
```

To share it with everyone who works in the repository, add it at project scope
(`claude mcp add --scope project ...`), which writes `.mcp.json`:

```json
{
  "mcpServers": {
    "veilio": { "command": "npx", "args": ["-y", "@veilio-inc/mcp", "--root", "."] }
  }
}
```

### Claude Desktop

Settings → Developer → Edit Config opens `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`).
Claude Desktop has no project folder, so give `--root` an absolute path:

```json
{
  "mcpServers": {
    "veilio": {
      "command": "/opt/homebrew/bin/npx",
      "args": ["-y", "@veilio-inc/mcp", "--root", "/Users/you/code/your-project"]
    }
  }
}
```

Restart Claude Desktop; the tools appear under the tools icon.

### Xcode (26.3 and later, Claude Agent)

Xcode's Claude Agent uses its own Claude Code configuration directory,
`~/Library/Developer/Xcode/CodingAssistant/ClaudeAgentConfig`, separate from
your `~/.claude`. Let Claude Code write the entry there, and use absolute paths -
Xcode does not inherit your shell's `PATH`:

```bash
CLAUDE_CONFIG_DIR="$HOME/Library/Developer/Xcode/CodingAssistant/ClaudeAgentConfig" \
  claude mcp add --scope user veilio \
  --env PATH=/opt/homebrew/bin:/usr/bin:/bin \
  -- "$(which node)" "$(npm root -g)/@veilio-inc/mcp/dist/index.js" --root "$HOME/code/YourApp"
```

Restart the agent in Xcode and type `/context` in the Agent panel to confirm
the veilio tools loaded. The `PATH` above suits a Homebrew install; adjust it to
wherever `which node` points. Apple's agent configuration is new and may move
between Xcode releases - if the tools do not appear, check Xcode's Intelligence
settings for the current location.

### Cursor

`.cursor/mcp.json` in the project (or `~/.cursor/mcp.json` for every project):

```json
{
  "mcpServers": {
    "veilio": { "command": "npx", "args": ["-y", "@veilio-inc/mcp", "--root", "."] }
  }
}
```

### VS Code (GitHub Copilot agent mode)

`.vscode/mcp.json`:

```json
{
  "servers": {
    "veilio": { "type": "stdio", "command": "npx", "args": ["-y", "@veilio-inc/mcp", "--root", "${workspaceFolder}"] }
  }
}
```

### Any other MCP client

Veilio is a standard **stdio** MCP server: command `npx`, arguments
`-y @veilio-inc/mcp --root <project>`.

---

## 6. A typical session

1. In the assistant: *"Anonymize `src/payments/refund.ts` with veilio and review it."*
   The assistant calls `anonymize_file` and gets placeholders back (what it reads with its own tools is not masked - see the note at the top).
2. It answers in placeholders.
3. Restore the answer in a terminal: `pbpaste | veilio restore`. Anything it
   could not restore is listed, never guessed. Use `--strict` when the answer is
   going straight into a file.
   `restore_text` is off unless you start the server with `VEILIO_MCP_RESTORE=1` in your own environment. When the agent calls it, the restored text - the real names - is in the agent's context from then on, and an instruction hidden in a file the agent reads could ask for it. To restore an answer without that, run `veilio restore` in a terminal.

Tell your assistant once, for example in `CLAUDE.md` or your client's rules file:
*"Before reading source files, use the veilio `anonymize_file` tool."*

---

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Namespace: local` on a team plan | Run `veilio login`, then `veilio team unlock`; the unlock expires after 7 days and after a key rotation. |
| `that authentication code was not accepted` | The code expired or was used already; run `veilio login` again with a fresh one. |
| `this account's plan does not include terminal access` | Sign-in worked; the plan needs changing in the web app. |
| The client says the server failed to start | The client cannot find `npx`/`node`: use absolute paths (section 5). |
| A placeholder is "left as is" on restore | Two of your team's saved maps give it different names; restoring would be a guess. Load the map the text was anonymized with. |
| Restore names `__fn__1` as a placeholder "whose shape the AI changed" | The model re-cased or re-underscored `__FN__1`, so no map matches it. Ask it to use the placeholders exactly as given, or fix that spot by hand. |
| `restore --strict` wrote nothing and exited 1 | A placeholder or a redaction would have been left in the text; stderr names it. Fix the answer (or restore without `--strict` and fix it by hand). A redaction cannot be restored at all: make that change in the file itself. |
| `veilio scrub` did not apply a new rule | Run `veilio rules pull`; `scrub` uses the saved copy and prints its age. |
