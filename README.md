<p align="center">
  <img src="public/icon.svg" width="96" alt="" />
</p>

<h1 align="center">Veilio — Community Edition</h1>

<p align="center"><em>Send the problem. Keep the names.</em></p>

Two-way code anonymizer for AI. Strip real identifiers (`UserAuthService.validateSessionToken`) before you paste code into an LLM, then restore them on the way back ([what it hides, and what it does not](packages/engine/README.md#what-it-hides-and-what-it-does-not)). Source code never leaves your machine: the web app runs the engine in your browser, and the terminal and agent surfaces run it in your own process.

> **Veilio is a set: install the guard, the CLI and the MCP server together.** Each does one job, and all three share one map (`.veilio/map.json`).
>
> - **[veilio-guard](plugins/veilio-guard/README.md)** keeps your names from the model while a coding agent works: it masks everything the agent reads - files, command output, search results and your prompts. This plugin is the guard for Claude Code; for the GitHub Copilot CLI, `veilio guard install --agent copilot` installs it. Other agents are in progress.
> - **[The CLI](packages/cli/README.md) (`@veilio-inc/cli`)** does what the guard cannot, because the guard makes no network call: `veilio scrub` builds the map before the first session, `veilio maps pull` brings in your team's map and its numbers, `veilio rules pull` your custom rules, `veilio restore` brings back the names in an answer, and `veilio scan` stops a live key in a commit or in CI.
> - **[The MCP server](packages/mcp/README.md) (`@veilio-inc/mcp`)** gives the agent tools of its own: read a file masked, restore an answer (opt-in), scan for secrets. In an agent the guard does not cover yet, it is the way in - with the agent's own file and shell tools turned off.
>
> **Without the guard, the CLI and the MCP server protect only what passes through them.** An agent that reads files and test output with its own tools sends them to the model as written: in our benchmark (spec 067, run 3), project names reached the model in 93-95 of 96 sessions with the MCP server or the CLI alone, and in 0 of 96 with the guard.

**This is the self-hostable Community Edition.** For the hosted Cloud edition with accounts, cross-device sync, and team features, see [veilio.dev](https://veilio.dev).

## New: Veilio guard for Claude Code

Claude Code reads your files and runs commands itself, so code you would never paste into a chat reaches the model anyway. **[veilio-guard](plugins/veilio-guard/README.md)** closes that gap. It is a Claude Code plugin that sits between Claude Code's tools and the model:

- Files, command output, search results and your prompts reach the model with identifiers as placeholders (`__CLS__1`) and credentials removed.
- Edits, and commands that only read files or run tests, get the real names back before they run, so your code changes as usual. Any other command that names a placeholder is refused before it runs, and nothing is restored into it.
- `.env`, private keys and `.veilio/` are refused before Claude reads them.
- You still see the real names on your screen. The model and the stored transcript keep the placeholders.
- If the guard can't check something, it fails closed: nothing unchecked is sent.

```text
/plugin marketplace add veilio-inc/veilio
/plugin install veilio-guard@veilio
```

It needs Claude Code 2.1.287 or later, uses the same map as the CLI, and makes no network call. Teams can enforce it for everyone through managed settings ([how](plugins/veilio-guard/README.md#for-a-team)). Every claim it makes has a test behind it, and the things it does not cover are listed too: [COVERAGE.md](plugins/veilio-guard/COVERAGE.md).

## Features

- Two-way anonymize / restore in-browser via `@veilio-inc/engine`
- Restore names every placeholder it could not put back — invented by the AI, re-cased (`__fn__1`), or disputed between maps — never guesses; `veilio restore --strict` and the MCP's `strict` refuse instead
- One set: the guard for Claude Code, the CLI (`@veilio-inc/cli`) for the map, your team and CI, the MCP server (`@veilio-inc/mcp`) for agents the guard does not cover yet
- A Claude Code plugin (`veilio-guard`) that masks everything Claude Code reads and restores what it writes
- Bank account (IBAN), payment card and PESEL numbers found by checksum and masked reversibly, so the round trip returns them; a live credential is destroyed instead and never enters the map
- Maps saved to browser localStorage for convenience
- Export / import encrypted `.veilio` files (AES-256-GCM, passphrase-protected) for durable, portable storage
- Zero backend. Zero database. Zero secrets to manage.

## Use Veilio with an AI agent

Pick the package that matches the tool your team already uses; all three mask identifiers on your machine.

| Agent or tool                                             | Package                                                                                              | What it does                                                                                                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Claude Code                                               | [`veilio-guard`](plugins/veilio-guard/README.md) plugin                                              | Masks what Claude Code reads and restores what it writes; refuses `.env` and keys                                 |
| GitHub Copilot CLI                                        | [`@veilio-inc/guard`](packages/guard/README.md), installed by `veilio guard install --agent copilot` | Masks what Copilot reads and restores what it writes; stops itself when Copilot updates past the verified version |
| Cursor, VS Code, Claude Desktop, Xcode, other MCP clients | [`@veilio-inc/mcp`](packages/mcp/README.md)                                                          | Path-based tools: the agent gets masked text and never sees the real names                                        |
| Shell agents and CI                                       | [`@veilio-inc/cli`](packages/cli/README.md)                                                          | `veilio scrub`, `restore` and `scan` in a terminal, a pipe, a pre-commit hook or CI                               |

```text
/plugin marketplace add veilio-inc/veilio
/plugin install veilio-guard@veilio
```

```jsonc
{
  "mcpServers": {
    "veilio": {
      "command": "npx",
      "args": ["-y", "@veilio-inc/mcp", "--root", "."],
    },
  },
}
```

```bash
npm install -g @veilio-inc/cli     # or run it without installing:
npx @veilio-inc/cli scrub src/billing.ts
```

Using it safely:

- Give the agent file paths, not pasted code. The MCP server reads the file itself and returns only the masked text.
- Restore in a terminal (`veilio restore`), not through the agent: `restore_text` puts the real names back into the agent's context.
- One session per client, opened from that repository's root. `--root` guards the files, not the conversation, so a session keeps what it has already read.
- Rotate any secret an agent saw before you installed Veilio.

A Veilio Cloud subscription adds saved maps synced across devices, your team's shared placeholder numbering and custom rules; the CLI and MCP also work offline without an account. Setup for each tool: [docs/USING-THE-CLI-AND-MCP.md](docs/USING-THE-CLI-AND-MCP.md).

## What is in this repository

| Package                                                  | What it is                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/engine`](packages/engine/README.md)           | The anonymizer itself — pure, zero runtime dependencies, published to npm as `@veilio-inc/engine`. Everything else wraps it.                                                                                                                                                                                                                                                                   |
| [`packages/cli`](packages/cli/README.md)                 | `veilio scrub \| pbcopy`, `restore`, and a `scan` that exits non-zero on a live credential. Pipes, pre-commit hooks, CI.                                                                                                                                                                                                                                                                       |
| [`packages/mcp`](packages/mcp/README.md)                 | An MCP server for coding agents. Its tools take a **file path**, so the server reads the file and returns `__CLS__1.__FN__2()` — a tool that took code as an argument would be pointless, since the real identifiers would already be in the model's context. It masks what the agent reads through it; it does not stop the agent reading files itself (only the guard does, in Claude Code). |
| [`plugins/veilio-guard`](plugins/veilio-guard/README.md) | A Claude Code plugin that keeps your real identifiers and secrets away from the model while Claude Code works: every file, command output and prompt reaches it with placeholders, and edits are restored before they land. What it covers and what it does not: [`COVERAGE.md`](plugins/veilio-guard/COVERAGE.md).                                                                            |
| `src/`                                                   | The web app in this README — React, Vite, no backend.                                                                                                                                                                                                                                                                                                                                          |

The CLI and the MCP server share one symbol map, so you can mask inside an agent
and restore from a terminal, or the reverse. Neither makes a network call on any
local path, and each ships a test that trips if one is ever introduced.

Both are on npm:

```bash
npm install -g @veilio-inc/cli
npx @veilio-inc/mcp   # or add to your agent's MCP config
```

Signed out, `scrub`, `restore`, `scan` and `map` need no account and make no network call. Signed in to a team, `scrub` and `restore` also read the team's maps, so a teammate's placeholders mean the same thing in your terminal; `scan` and `map` stay offline either way. To keep a signed-in `scrub` offline, run `veilio logout` first.
The Cloud commands (`login`, `whoami`, `maps`, `team`, `vault`, `projects`,
`rules pull`), the MCP server's map, team and project tools, and its team
namespace are released. This file is not the authority on what the registry
has; `npm view @veilio-inc/cli version` is.

**Start here:** [docs/USING-THE-CLI-AND-MCP.md](docs/USING-THE-CLI-AND-MCP.md) —
install, what works without an account, and MCP setup for Claude Code, Claude
Desktop, Xcode, Cursor and VS Code. Per-package reference:
[`packages/cli/README.md`](packages/cli/README.md) and
[`packages/mcp/README.md`](packages/mcp/README.md).

## Run it

### Docker

```bash
docker run -p 8080:80 ghcr.io/veilio-inc/veilio:latest
```

Open `http://localhost:8080`.

Images are built for `linux/amd64` and `linux/arm64` and pushed on every merge to
`main`:

| Tag            | Points at                                                                      |
| -------------- | ------------------------------------------------------------------------------ |
| `latest`       | the current `main` build; never moved by a tag or by a run from another branch |
| `sha-<short>`  | one exact commit — use this to pin                                             |
| `1.2.3`, `1.2` | a tagged release, once one is cut                                              |

> **Tags beginning `sha256-` are not images.** The package listing also shows
> tags like `sha256-f4788394…`, which are the provenance attestations and SBOMs
> described below. GHCR stores those under a tag derived from the digest they
> refer to, so they sit alongside the real tags with nothing marking them as
> metadata. They carry no platform, so pulling one fails with
> `no matching manifest for linux/arm64/v8` — or for whatever platform you are
> on, since none can ever match. Pull `latest`, a `sha-<short>`, or a version.

#### Verify what you pulled

Every image is published with signed [SLSA](https://slsa.dev) build provenance,
so you can check it was built by this repository's workflow from this source —
rather than by someone who obtained a registry token:

```bash
gh attestation verify oci://ghcr.io/veilio-inc/veilio:latest --repo veilio-inc/veilio
```

The image also carries a BuildKit provenance attestation and an SBOM, which
answer "how was this built?" and "what is inside it?":

```bash
docker buildx imagetools inspect ghcr.io/veilio-inc/veilio:latest \
  --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/veilio-inc/veilio:latest \
  --format '{{ json .SBOM }}'
```

The Cloud CTA target is compiled into the bundle, so redirecting it needs a
rebuild rather than `docker run -e` (see [Configuration](#configuration)):

```bash
docker build -f docker/Dockerfile \
  --build-arg VITE_VEILIO_CLOUD_URL=https://cloud.example.com -t veilio .
```

### Static bundle

Use this when Docker isn't an option — locked-down or air-gapped environments,
or an existing nginx / IIS / CDN you'd rather drop files into.

Veilio has **no backend and no server-side code**: the engine runs entirely in
the browser, so "hosting" it is just serving static files. The Docker image above
is nothing more than this bundle plus a small standard-library static file
server ([`docker/serve.go`](./docker/serve.go)) on an otherwise empty image — no
distro, no shell, no package manager. That is why it is about 12 MB, half of it
the server binary.

Download the latest `veilio-v*.tar.gz` from [Releases](https://github.com/veilio-inc/veilio/releases), extract, and serve `dist/` with any static web server.

> **One requirement: SPA fallback.** Veilio uses client-side routing, so the
> server must serve `index.html` for unknown paths. Without it, `/pricing` and
> `/legal/terms` return 404 when opened directly or refreshed — the app looks
> broken even though it isn't. The Docker image already handles this.

- **nginx** — `try_files $uri $uri/ /index.html;` (see [`docker/nginx.conf`](./docker/nginx.conf) for a complete, working config, kept as a reference for exactly this case — the image itself no longer runs nginx)
- **Caddy** — `try_files {path} /index.html`
- **Vercel / Netlify** — add a rewrite of `/*` to `/index.html`
- **`python -m http.server`** — fine for a quick look at `/`, but it has no
  fallback, so deep links will 404

**GitHub Pages needs extra work** and isn't recommended: it has no SPA fallback,
and a project page serves under `/veilio-oss/` while this build assumes root, so
assets 404 as well. Use a custom domain plus a `404.html` fallback, or pick
another host.

You can't open `dist/index.html` straight off disk — browsers refuse to load ES
modules over `file://`. Any HTTP server works; the requirement is only the
fallback above.

### Develop locally

```bash
npm install
npm run dev
```

> The anonymizer engine (`@veilio-inc/engine`) is bundled in this repo at `packages/engine` and is built automatically on `npm install` via the `postinstall` script — no extra setup or npm link needed.

This is an npm workspace, so the app, the engine, the CLI and the MCP server are
installed together by that one `npm install`. The app only needs the engine, so
`postinstall` builds only that; the two tools are built on demand:

```bash
npm run build:packages   # engine, then cli, then mcp — in dependency order
npm run test:packages    # builds first, then runs each package's own suite
npm ci --prefix tools/release --ignore-scripts  # once: npm test needs the engine's release tools
npm test                 # the web app, plus the workspace-graph checks
```

Build order is not a style choice: `packages/mcp` imports `@veilio-inc/cli/store`,
which resolves through the CLI's `exports` map into `packages/cli/dist` — a
directory that exists only after a build.

## Configuration

CE has one optional setting. Vite inlines it when the bundle is compiled, so it
is a **build argument, not a runtime variable** — passing it to `docker run -e`
does nothing.

| Var                     | Default              | Purpose                                                                                        |
| ----------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| `VITE_VEILIO_CLOUD_URL` | `https://veilio.dev` | Target of the "Team / Cloud" CTA on the Pricing page. Self-hosters typically leave this alone. |

## Roadmap

[ROADMAP.md](./ROADMAP.md) is the public plan: what the engine gets wrong today,
what is queued, and what we have decided not to build. Engine and community work
only — no commercial sequencing.

## How this relates to Cloud

The anonymizer engine (`@veilio-inc/engine`) is the same in both editions. The Cloud edition adds auth, encrypted server-side map storage, teams, and billing — none of which lives in this repo.

## License, contributing & trademarks

- **License:** [Veilio Community License 1.1](./LICENSE) — **free to use for any purpose, including personal, educational, and internal commercial use.** Self-host it, modify it, fork it, run your business on it. You may **not** sell, resell, sublicense, white-label, or operate Veilio (or its engine, or a derivative) **as a commercial hosted service or a product that competes with Veilio Cloud.** It is **source-available and community-developed, but not an OSI-approved "open source" license.** For a commercial or redistribution license, email `hello@veilio.dev`.
- **Contributing:** see [CONTRIBUTING.md](./CONTRIBUTING.md). Contributions are accepted under a [CLA](./CLA.md) so they can be used across both the Community and Cloud editions.
- **Trademarks:** the code is source-available, but the **"Veilio" name and logo are not** licensed for reuse — see [TRADEMARKS.md](./TRADEMARKS.md).
- **Security:** report vulnerabilities privately per [SECURITY.md](./SECURITY.md).
- **Legal notices:** CE ships its own [Terms of Use](public/legal/terms.md) and [Privacy Notice](public/legal/privacy.md), served at `/legal/*`. Two documents, following the shape counsel gave the Cloud set: acceptable use is **Terms §5** and cookies/storage is a **Privacy** section, rather than standalone notices. (`/legal/aup` and `/legal/cookies` still resolve — they redirect to what absorbed them.) They are **CE's own documents and deliberately not Cloud's**: Cloud's counsel-reviewed set governs a hosted subscription service with accounts, billing, a processor relationship and EU Data Act switching duties, none of which exists here. In CE there is no backend to be a controller of — the person who deploys it is. Each CE notice links Cloud's equivalent **document** in its scope note, for a reader who arrived at the wrong edition — by document, never by section number, because a section reference into a counsel-drafted document this repository cannot see goes stale silently. `tests/cloud-cross-references.test.ts` enforces that.

## Credits

Built on prior work in the private Veilio codebase. Source-available under the Veilio Community License 1.1 — free to use, including inside your own business; not for competing resale or hosting.
