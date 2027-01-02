---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Stage analyzer 13: a failed tool call whose span records a non-empty `invalidArguments` (the arguments broke the tool's input schema) fails the `call` stage with the new reason `invalidArguments` and failure category `arguments`, instead of failing `response` as a tool error. An empty list means checked and clean and changes nothing: a call the server refused with `-32602` stays a `call` failure with `protocolError`, and a domain error stays a `response` failure with `toolError`. An authored argument mismatch is checked first and still gives `argumentMismatch`. Such a call also makes `call` apply on a case that authored nothing about tools. `StageSpanLike` gains `invalidArguments`, and the reason has a label and a remedy.
