---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

An Events conformance check that the server refuses because a required event field is missing now shows "Needs input", names the field, and costs no points. An Events run where no check got a result and at least one needs input is now incomplete, not passed.
