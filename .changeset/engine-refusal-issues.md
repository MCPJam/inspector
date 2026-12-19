---
"@mcpjam/sdk": patch
---

On a case engine (`createSuiteFileRunner({ caseEngine })`, as `mcpjam test` runs), a model refusal raises the same run issue as the SDK's own case path: `CREDENTIALS_REJECTED`, `AI_POLICY_REFUSED` or `BILLING_REFUSED`. `mcpjam test` reads those for its exit codes, so a rejected key exits 3 again instead of with the verdict's code.
