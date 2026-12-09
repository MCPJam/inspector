---
"@mcpjam/sdk": minor
---

Add the S500 conformance check `modern-input-request-keys-unique` (2026-07-28): each key in the `inputRequests` of a server's `input_required` answer is written only once. A JSON parser keeps only one copy of a repeated key, so the check reads the raw text of that answer (the JSON body, or the SSE frame that carried it). It calls the run's `inputRequestKeysProbe` tool, else the shared `inputRequiredProbe` (JS config only, like `serverRequestsProbe`), the way S132 and S501 do. It fails when a key appears twice; it is not applicable when the server serves no tools or never sends `inputRequests`; it could not run without that tool, when the tool completes or errors without asking, or when the raw answer cannot be read. The check is scored in conformance profile `2026-12-08.2`. The `--input-required-tool` CLI help names the four checks that use it.
