---
"@mcpjam/sdk": minor
"@mcpjam/evaluators": minor
"@mcpjam/inspector": patch
---

Eval cases accept four new optional shapes for testing MCP Apps. A `toolCall` step can set `entrypoint` to `"global"` or `"thread"` to open the App from the client's App sidebar or conversation panel, with `arguments: {}`. A `viewToolReturned` widget assertion checks what an App's view tool returned, by `fields` or by `contains`. A `viewContextSent` check passes when the context an App's view sent to the model contains `needle`. `serverAsked` takes an optional `answer` and counts only the questions answered with that action and those field values.

This release validates and grades these shapes. Opening an App from an entrypoint and running view tool checks come in a later release. Until then, a step with `entrypoint` fails with "MCPJam can't open an App from the sidebar or conversation panel in evals yet." and a `viewToolReturned` assertion fails with "MCPJam can't run view tool checks yet." A local suite-file run refuses `viewContextSent` before it starts, as it does `serverAsked` and `approvalDecided`, since it opens no App.
