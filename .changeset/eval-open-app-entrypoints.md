---
"@mcpjam/inspector": patch
---

Eval runs open Apps from a `toolCall` step's `entrypoint`. With `"global"` the run's client opens the App from its App sidebar, and with `"thread"` from its conversation panel, the way a person clicks its launcher, through the run's tool policy. The step passes once the App is mounted, so a later `interact` step or `widgetRendered` check finds it, and the open is recorded as the step's tool call. A tool with no App for that entry point fails the step with a message naming the tool, the server and where it was opened from.

A launch is refused before anything runs when a case opens an App, checks what an App's view tool returned, checks the context an App sent to the model, or checks how a form was answered, and its client has a harness or the client workspace and plugin extensions aren't turned on for the caller.
