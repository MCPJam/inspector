---
"@mcpjam/sdk": patch
---

`HostRunner`'s recorded context no longer lists a manager tool's call-facts reader (`_mcpCallFacts`), a function. Reporting a prompt result from a runner built on an `MCPClientManager` threw `DataCloneError`, because the context is cloned.
