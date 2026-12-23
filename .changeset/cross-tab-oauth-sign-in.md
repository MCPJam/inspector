---
"@mcpjam/inspector": patch
---

Guard same-server OAuth sign-ins across browser tabs in Connect and Playground by prompting before starting another OAuth request, preserving the first attempt on Dismiss, canceling the old attempt on Cancel and retry, and keeping concurrent sign-ins for other servers isolated.
