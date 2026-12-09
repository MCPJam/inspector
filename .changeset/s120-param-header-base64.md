---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-param-header-base64-decoded`
(S120): a server must decode a Base64 `Mcp-Param` header (`=?base64?…?=`)
before comparing it with the body. It sends the first `toolCalls` fixture
whose `x-mcp-header` argument holds a value a client must encode (a non-ASCII
letter, a control character, leading or trailing spaces). It first runs
`modern-param-header-mismatch` (S123) on that same tool call: only when the
server refuses a mismatched header with HTTP 400 and `-32020` does it
provably compare the header with the body, so only then is the encoded value
sent. When S123 fails, S120 does not apply (S123 already grades it); when
S123 could not run, neither can S120. It then sends an encoded value that
decodes to something else than the body, which the server must refuse with
`-32020`: a server that lets every encoded value through unchecked fails. The
right encoded call passes on a JSON-RPC result and fails on a `-32020`
refusal; any other error could come from the body, so the check could not
run, at no cost when the tool call's arguments do not fit the tool's schema.
A tool call that does not answer in time could not run either. Without such a fixture it is not
applicable. The scored profile moves to v2026-12-08.4.
