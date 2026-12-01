---
"@mcpjam/sdk": patch
---

Reject Invalid Origin (`localhost-host-rebinding-rejected`) now probes remote servers too, instead of skipping them as not applicable: the spec says servers MUST validate `Origin` on all incoming connections. A remote server is graded like a local one when it refuses the foreign Origin (403 passes; another status fails where 403 is required). When a remote server serves the request, the check reports could not run, since each server decides which origins it allows.
