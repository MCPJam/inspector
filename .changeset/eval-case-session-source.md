---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

`create_eval_case`, `create_eval_cases` and `create_eval_suite` accept a case's source session, `source: {chatSessionId, promptIndex?, contentTransferAcknowledged?}`, as the API's case create and suite create do. The platform checks that the session may be saved as a case and records it on the case's first revision. Inline tests on `POST /eval-runs` still take no source.
