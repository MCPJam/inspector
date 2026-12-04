---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-param-header-base64-decoded`
(S120): a server must decode a Base64 `Mcp-Param` header (`=?base64?…?=`)
before comparing it with the body. It sends the first `toolCalls` fixture
whose `x-mcp-header` argument holds a value a client must encode (a non-ASCII
letter, a control character, leading or trailing spaces) and fails a `-32020`
refusal. Without such a fixture it is not applicable. The scored profile moves
to v2026-12-04.1.
