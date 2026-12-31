---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Events rule checks no longer give a wrong verdict in these cases:

- A stream that the server drops with no final answer counts as closed. `events-2` no longer fails the server for the silence after that.
- An event list of more than 20 pages is a "could not run" when the check found no event in it. Before, the check said that the server offers none.
- `events-1` also sees a change of a required field that is not among the properties.
- `events-3` also makes an event when only the subscription with no `cursor` is refused, so it can fail that server.
- `events-10` compares nested arguments in any order.
- `events-11` no longer fails a server for an event from before its own subscription.

A webhook subscription is renewed again after a renewal that failed. A run that is already cancelled opens no connection and no stream. A check's message never shows a webhook secret that the server quotes. `probeServerEvents` keeps the `_meta` that the caller gives.
