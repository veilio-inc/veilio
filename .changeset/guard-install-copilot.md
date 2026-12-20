---
'@veilio-inc/guard': minor
'@veilio-inc/cli': minor
---

`veilio guard install --agent copilot` installs the Veilio guard for the GitHub Copilot CLI: it indexes the project, writes the guard's hooks file into Copilot's own hooks folder (`~/.copilot/hooks/veilio-guard.json`), and prints what the guard covers and what it does not. `veilio guard uninstall --agent copilot` removes exactly what install added. A Copilot newer than the verified version is refused unless `--accept-unverified` is given. An older one than the verified version is refused, with the fix: update Copilot (`copilot update`). `@veilio-inc/guard` is published for the first time, as the hook program the hooks run.
