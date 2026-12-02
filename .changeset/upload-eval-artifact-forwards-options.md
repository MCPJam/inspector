---
"@mcpjam/sdk": patch
---

`uploadEvalArtifact` now passes every reporting option on to the reporter. It forwarded a fixed list of fields, so `project`, `transport`, `tags`, `failOnToolError`, `serverReplayConfigs` and the run metadata were ignored: a run given a `project` was still filed to the default one.
