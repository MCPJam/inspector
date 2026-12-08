---
"@mcpjam/inspector": patch
---

Authenticated Conformance workflows now fail on fork and Dependabot pull requests or when `MCP_SERVER_TOKEN` is missing. They use a separate filename and check name. If you previously saved an authenticated workflow as `mcpjam-conformance.yml`, re-export it and delete the old file so it no longer runs without the token check.
