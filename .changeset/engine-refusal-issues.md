---
"@mcpjam/sdk": patch
---

On a case engine (`createSuiteFileRunner({ caseEngine })`, as `mcpjam test` runs), a suite file reports what the SDK's own case path reports:

- A model refusal raises the same run issue: `CREDENTIALS_REJECTED`, `AI_POLICY_REFUSED` or `BILLING_REFUSED`. `mcpjam test` reads those for its exit codes, so a rejected key exits 3 again instead of with the verdict's code.
- `onEvent` receives each iteration's `iterationStart` and `iterationFinish` events, with the iteration's status, verdict and evaluator results, and the run's totals count them.
