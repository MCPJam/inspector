---
"@mcpjam/sdk": minor
---

`create_eval_case`, `create_eval_cases`, `update_eval_case` and each case of `create_eval_suite` take `failOnToolError`. Set it to `false` when the agent may recover from a tool error; case reads return it.
