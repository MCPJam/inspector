---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Tasks conformance on 2026-07-28 now says it can answer questions. When a check has saved answers, the run declares form-mode `elicitation` on every request, as a client that answers MUST. Before, a server that follows the spec never asked, so the checks about its questions had nothing to grade. The run also answers a question the server asks at the tool call, before it makes the task. When the saved answers don't fit that question, the checks don't run and say what to fix in setup, instead of failing the server.
