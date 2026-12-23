---
'@veilio-inc/cli': patch
'@veilio-inc/mcp': patch
'@veilio-inc/guard': patch
---

Needs engine 1.19.5: text beside an ordinary word such as `unauthorized` or `keyword` is no longer redacted for good as if it were a credential, so a file with an error message like `fail('unauthorized', 'link expired')` can be restored.
