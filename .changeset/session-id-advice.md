---
"@mcpjam/sdk": patch
---

Retire `modern-no-session-id` from the protocol score. Its replacement, `readiness-no-session-id`, sends a discovery request with a session ID and warns if a 2026-07-28 response echoes or mints an ID. Existing check selections run the replacement advice. The protocol scoring profile is now `2026-11-28.1`.
