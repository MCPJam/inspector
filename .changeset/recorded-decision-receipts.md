---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Client action receipts can record a person's decision: `actor` accepts `"person"`, and a receipt can carry the server's name, the question as it was asked (`asked.message`, `asked.fields`) and the form values that answered it (`reply.content`, at most 4,000 characters). With the `eval-recorded-cases` flag on, a signed-in Playground saves a receipt for each question you answer and each tool call you approve or deny, on the turn it belongs to, so the chat can later become a test case.
