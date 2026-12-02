---
"@mcpjam/sdk": patch
---

Wire Schema Valid (`wire-schema-valid`) no longer fails two answers the spec allows. On 2026-07-28, an `input_required` answer to `prompts/get`, `resources/read` or `tools/call` is graded as `InputRequiredResult` instead of the method's own result. An `input_required` answer to any other method still fails. An HTTP error answer to GET or DELETE whose JSON body is not JSON-RPC, such as `{"detail": "Method Not Allowed"}` on a 405, is no longer graded as a JSON-RPC message.
