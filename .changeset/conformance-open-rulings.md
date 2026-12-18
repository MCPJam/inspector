---
"@mcpjam/sdk": minor
---

Add `CONFORMANCE_RULINGS`, the record of spec questions MCPJam rules on, with each ruling's date, chosen reading and reason. While a ruling is open, an answer it decides is graded by the current reading, marked `awaitingRuling` on the check result and left out of the score. `ConformanceProfile.openRulings` lists the open rulings, and the profile stamp's `awaitingRuling` maps each affected check to its ruling.
