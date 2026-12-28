---
'@veilio-inc/guard': patch
---

A command that prints a range of lines with `sed -n '1,80p'` gets the real names back, as `cat` and `head` do; every other form of `sed` is still refused. A Python sort key (`key=lambda c: c.name`) in the output of a search or of several files is no longer removed as a credential. A credential inside a function call (`token: login({ password: "..." })`) is now removed when a command prints a source file; before, it could stay visible.
