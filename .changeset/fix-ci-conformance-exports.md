---
"@mcpjam/inspector": patch
---

Exported Evals and authenticated Conformance workflows now fail instead of skipping on fork and Dependabot pull requests. Authenticated Conformance also fails when `MCP_SERVER_TOKEN` is missing and uses a separate filename and check name. If you previously saved an authenticated workflow as `mcpjam-conformance.yml`, re-export it and delete the old file so it no longer runs without the token check.
