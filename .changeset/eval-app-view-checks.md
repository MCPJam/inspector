---
"@mcpjam/sdk": minor
"@mcpjam/evaluators": minor
"@mcpjam/inspector": patch
---

Eval cases accept four new optional shapes for testing MCP Apps. A `toolCall` step can set `entrypoint` to `"global"` or `"thread"` to open the App from the client's App sidebar or conversation panel, with `arguments: {}`. A `viewToolReturned` widget assertion checks what an App's view tool returned, by `fields` or by `contains`. A `viewContextSent` check passes when the context an App's view sent to the model contains `needle`. `serverAsked` takes an optional `answer` and counts only the questions answered with that action and those field values.

A local suite-file run refuses `viewContextSent` before it starts, as it does `serverAsked` and `approvalDecided`, since it opens no App.
