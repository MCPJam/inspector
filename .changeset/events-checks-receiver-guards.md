---
"@mcpjam/sdk": patch
---

The Events rule checks `events-11` to `events-16` and `events-18` say "could not run" when the webhook receiver answered with another status than the check asked for. Before, a receiver that ignored the request made them judge the server by a normal delivery. `events-11` and `events-15` no longer depend on the clock of a remote receiver, and `events-13` names the status line only when the receiver could mark it.
