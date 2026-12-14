---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
---

Adds `get_climb_changes` (CLI `cloud climbs changes`). Without a round it hands over what the climb kept: the best round's mock compared with round 0's, as changes to make in the real server's code, each with the real server's value now and the value to change it to, and one prompt for a coding agent with every change, the rounds it came from, the client and models it was measured with, and the command to rerun the suite on the built server (`--format human` prints the prompt, then a line for each round it carries that a member reverted, or that was kept but isn't on the best mock). With `--round` it says what that round changed compared with the round it was measured against, field by field. A change that stands in for code, such as a saved answer, is marked as one. Rounds a member reverted after later rounds were built on them, and kept rounds the best mock does not carry, are listed apart. The SDK's `roundChanges`, `serverChanges`, `handOverRounds` and `handOverPrompt` give the same from mock definitions.

The climb page shows what the selected round changed, with the real server's value before it, and says when a round changed more than one field, so its verdict covers them together, or ran the same mock and tried nothing. Once a change is kept, the page lists the changes to make in the server with a Copy fix prompt button.
