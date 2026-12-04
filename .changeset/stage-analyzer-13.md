---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Stage analyzer 13: a failed tool call whose span records `invalidArguments` (the arguments broke the tool's input schema) fails the `call` stage with the new reason `invalidArguments` and failure category `arguments`, instead of failing `response` as a tool error. Such a call also makes `call` apply on a case that authored nothing about tools. `StageSpanLike` gains `invalidArguments`, and the reason has a label and a remedy.
