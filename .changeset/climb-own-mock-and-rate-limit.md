---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

A request the API turns away with 429 and a short Retry-After (5 seconds or less) is sent again after that wait, up to twice, so a command that makes many calls, such as `climbs round`, no longer fails on the per-key burst limit. A 429 means the API did not act on the request, so this is safe for writes too. `rateLimitRetries: 0` on the client turns it off. `climbs round` waits up to 120 seconds by default, like `eval run`. A climb with no rounds now gives commands that make a mock of its own, named after the climb, so a second climb no longer runs its baseline on a mock an earlier climb changed.
