---
"@mcpjam/sdk": patch
---

OAuth conformance: Metadata Advertises iss in Authorization Responses (`oauth_iss_advertised_when_sent`) now grades a sign-in callback that comes back with an error, with no code, or with the wrong `state`, when that callback has `iss`. It passes when the authorization server metadata sets `authorization_response_iss_parameter_supported` to `true`, and fails otherwise. Before, these callbacks got a warning that said sign-in never reached the callback. Sign-in itself still fails on them, as before.
