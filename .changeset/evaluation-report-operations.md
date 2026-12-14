---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

Add evaluation reports behind the `evaluation-reports` flag: the `create_report`, `get_report`, `list_reports` and `continue_report` operations and `mcpjam cloud reports create|get|list|continue`. A report finds a product's features, runs its goals in hosted clients beside a conformance run, and drafts a document that is published after a review. A person approves three checkpoints on the way. `continue_report` names the step it answers, so a repeated or stale call is refused. `@mcpjam/sdk/contract` exports the report document's schema, `evaluationReportSchema`, with its vocabulary and the checks that hold a draft back from publishing.
