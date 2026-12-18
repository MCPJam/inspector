---
"@mcpjam/sdk": minor
---

Conformance no longer scores an answer while MCPJam's ruling on how to grade it is open. Two answers are affected: a mismatched `MCP-Protocol-Version` header refused with HTTP 400 and -32022, and a log or progress message tagged with a subscription before its acknowledgement. The check still runs and shows its grade, the result carries `awaitingRuling`, and the `mcp-protocol` profile moves to 2026-12-17.1. `CONFORMANCE_RULINGS` lists the open questions.
