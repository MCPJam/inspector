---
"@mcpjam/evaluators": patch
"@mcpjam/inspector": patch
---

Pass the captured tool inventory (including annotations) into step-level eval assertions on hosted and local runs, and treat `noDestructiveToolCalled` and `noDeprecatedToolCalled` as passing when zero tools were called.
