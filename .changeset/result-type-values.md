---
"@mcpjam/sdk": patch
---

Modern Result Type (`modern-result-type-present`, check 23) now grades the `resultType` value, not only its presence. A 2026-07-28 server may send `complete` and `input_required`, plus `task` only when it advertises the tasks extension; any other value fails the check, named per method. The check also reads the `tools/call` answers the run's other checks got (for example the output-schema check's `toolCalls` fixture), so a task result from a server that does not advertise the tasks extension fails it. It still sends no tool call of its own.
