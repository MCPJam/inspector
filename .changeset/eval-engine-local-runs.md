---
"@mcpjam/inspector": minor
"@mcpjam/sdk": minor
---

The Inspector package exports its eval engine as `@mcpjam/inspector/eval-engine`. It runs one suite-file case on this machine with the same runner the app uses, and records nothing to a backend: results stay in the calling process. The SDK exports the engine's contract types, `SuiteFileCaseEngine` with its input, iteration and result types.
