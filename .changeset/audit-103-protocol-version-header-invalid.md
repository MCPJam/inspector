---
"@mcpjam/sdk": patch
---

Add the audit-103 conformance check `protocol-version-header-invalid-rejected` for 2025-06-18 and 2025-11-25, behind the `conformance-new-checks` flag and unscored. After the normal handshake it sends one `ping` with `MCP-Protocol-Version: 1999-01-01`. HTTP 400 passes. Serving the request, or refusing it with another status like HTTP 200, fails. 2026-07-28 keeps its own check, `modern-unsupported-version-error`.
