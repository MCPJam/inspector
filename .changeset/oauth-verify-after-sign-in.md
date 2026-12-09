---
"@mcpjam/sdk": patch
---

OAuth conformance runs post-auth verification (`--verify-tools`) right after sign-in, before the checks that refresh the token. An authorization server that revokes earlier access tokens on refresh no longer fails verification, and verification's result now shows even when a later check fails.
