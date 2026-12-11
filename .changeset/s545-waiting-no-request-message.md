---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, the input request key checks (`tasks-input-request-key-one-request`, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique`) now say the task is waiting for input but showed no input request, when it shows `input_required` with an empty `inputRequests`. Before, their Warning said the task neither finished nor asked for input within the time limit.
