---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, the input request key checks (`tasks-input-request-key-one-request`, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique`) no longer count a change in `params._meta` as a different request, so a server that stamps a new `traceparent` on every `tasks/get` no longer fails. When an answered key holds a new request, the run now stops reading the task and fails at once, instead of reading on until the poll time limit; `tasks-inline-result` then says why the task never finished. When the task waits on a key that has no answer in setup, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique` now name that key and ask for an answer in setup, instead of a Warning about a time limit that was never reached. When the server rejects a later answer, they now say so, and ask to fix the answer in setup when it does not fit the request, instead of the same Warning. `tasks-inline-result` also says when the server rejected an answer, and names the key that has no answer in setup, instead of telling you to raise the poll time limit.
