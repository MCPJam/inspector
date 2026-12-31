---
"@mcpjam/inspector": patch
---

Events conformance now runs like the other suites. One click runs every picked suite on one results page, where Events is one more row with its own badge, score and check results, and History gets one run instead of two. "Run again" also runs the saved Events checks. A run where only Events needs input is incomplete, as with the other suites. In setup, an Events check that still needs input, such as a webhook URL or an event's required fields, is unticked and says "Needs input" until it has it.
