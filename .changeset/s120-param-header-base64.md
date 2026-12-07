---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-param-header-base64-decoded`
(S120): a server must decode a Base64 `Mcp-Param` header (`=?base64?…?=`)
before comparing it with the body. It sends the first `toolCalls` fixture
whose `x-mcp-header` argument holds a value a client must encode (a non-ASCII
letter, a control character, leading or trailing spaces). It first sends a
control with a plain header value that does not match the body. Any refusal
of the control (a JSON-RPC error with any code, or a bare 400) shows the
server compares the header, so the encoded value is sent next; a server that
accepts the control does not compare, and the check does not apply. The
`-32020` code for a mismatch is graded by `modern-param-header-mismatch`, not
here. The encoded call passes on a JSON-RPC result and fails on a `-32020`
refusal; any other error could come from the body, so the check could not
run. Without such a fixture it is not applicable. The scored profile moves
to v2026-12-06.6.
