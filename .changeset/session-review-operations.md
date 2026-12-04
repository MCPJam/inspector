---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
---

Adds session review: `get_review_queue` (the sessions of an eval run worth reading, each with a digest), `list_session_notes`, `add_session_note`, `propose_findings` and `list_review_findings`. The CLI has `cloud review`. All answer to the `session-review-enabled` flag. Accepting or dismissing a finding is left to members in the app.
