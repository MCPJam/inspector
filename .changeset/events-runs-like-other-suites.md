---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Events conformance now runs like the other suites. One click runs every picked suite on one results page, where Events is one more row with its own badge, score and check results, and History gets one run instead of two. "Run again" also runs the saved Events checks. An Events check that the server refuses because a required event field is missing now shows "Needs input", names the field, and costs no points. A run where Events only needs input is incomplete, as with the other suites.
