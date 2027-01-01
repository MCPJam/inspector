---
"@mcpjam/sdk": minor
---

OAuth conformance adds `oauth_token_audience_rejected`: it asks for a token issued for another server, sends it to the server under test, and checks that the server rejects it, as the MCP authorization spec requires from 2025-06-18. The other server is never contacted. The check is unscored for now (`alwaysUnscored`): its row is reported pending, so a Fail does not change the run's outcome or score.
