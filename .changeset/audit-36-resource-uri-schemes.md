---
"@mcpjam/sdk": patch
---

Validate RFC 3986 schemes on listed resource URIs and resource templates in MCP
conformance checks, and score the check in the conformance profile. A server
that answers `resources/templates/list` with "method not found" now counts as
having no templates instead of a failed listing.
