---
"@mcpjam/sdk": patch
---

Reject Invalid Origin (`localhost-host-rebinding-rejected`) now runs on 2026-07-28 instead of being skipped as not applicable. That revision still says servers MUST validate `Origin` and answer an invalid one with HTTP 403. On a 2026-07-28 run the probe sends `server/discover` instead of `initialize`, and it requires exactly 403. On every version, a probe the server does not answer in time is now reported as could not run, like any other check that times out, instead of failing the server.
