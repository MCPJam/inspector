---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Every conformance check now counts toward the score and the pass/fail verdict. No check runs unscored anymore. The `mcp-protocol` profile moves to v2026-12-13.1 and scores the 17 checks it left out. The `mcp-tasks` profile moves to v2026-12-13.1 and scores the 8 it left out. The Apps check `ui-tool-result-content-present` is scored too. A failure in one of these checks now fails the run and lowers the score.
