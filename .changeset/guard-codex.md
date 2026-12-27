---
'@veilio-inc/guard': minor
'@veilio-inc/cli': minor
---

`veilio guard install --agent codex` installs the Veilio guard for Codex: the output of shell commands and MCP tools is masked before the model reads it, edits and commands get the real names back, and a prompt that holds a credential is blocked. Codex runs the hooks only after you trust them in `/hooks`. `veilio guard status` shows where the guard is installed, and which Copilot and Codex sessions of the last day it did not run in.
