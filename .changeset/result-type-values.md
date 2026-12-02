---
"@mcpjam/sdk": patch
---

Modern Result Type (`modern-result-type-present`, check 23) now grades the `resultType` value, not only its presence. Discovery and the lists may only answer `complete` or `input_required`; `task` is allowed only on a `tools/call` that declared the tasks extension, from a server that advertises it. Any other value fails the check, named per method. The check also grades the `tools/call` answers the run got, and in a run that configures `toolCalls` fixtures it sends them with the tasks extension declared, so a task from a server that does not advertise the extension fails it. Because it can call tools, the check is now side-effecting: the server canvas no longer runs it in the background.
