---
"@mcpjam/sdk": patch
---

Allow OAuth `client_credentials` conformance and state-machine flows to accept authorization-server metadata that omits `authorization_endpoint`, `"code"` in `response_types_supported`, and PKCE `code_challenge_methods_supported` (including during protocol-version renegotiation), while keeping those requirements enforced for authorization-code flows.
