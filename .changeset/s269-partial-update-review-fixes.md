---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, `tasks-partial-update-keeps-unanswered` no longer passes a read the server sent before it applied the partial answer: the check now waits while the task still lists a key the run already answered, and reports could-not-run if that key is still listed at the polling deadline. A `tasks/update` that timed out or failed at the HTTP level is now could-not-run instead of a refusal, a key answered by an earlier update stays answered when a later acknowledgement is malformed, and with no answers configured the check shares the observed task instead of calling the tool again. This check and `tasks-update-ack-shape` now report a failed task read as could-not-run instead of "never reported input_required".
