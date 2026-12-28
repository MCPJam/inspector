---
"@mcpjam/inspector": patch
---

Eval runs now run `viewToolReturned` checks. The check calls the named tool the App's view publishes, the way `widget_call_tool` does, with the check's `arguments`, and compares `fields` or `contains` with what it returned. It calls only a tool the App marks read-only, gives the tool 10 seconds, and on a failure shows what the App answered. The check's call isn't counted as one of the run's tool calls. On Claude and ChatGPT's own web pages the check can't call the App's tools, so it doesn't run there.

Each model turn now records the context each App view added to its request, up to 16 KB a turn, marked where it was cut. `viewContextSent` checks that record, and the goal judge reads it in the turn's evidence, beside each question a server asked with the action and field values the run sent back (credentials redacted, saved secrets kept as `{{secret:NAME}}`) and the `@openai/mcp-extensions` version.
