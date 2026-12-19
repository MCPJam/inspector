---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

`mcpjam cloud tunnel` now reaches MCPJam's tunnel relay through the proxy in `HTTPS_PROXY` (or `HTTP_PROXY`), honoring `NO_PROXY`, as the Inspector already did, and gives up a dial that a proxy never answers after 10 seconds. A private certificate authority still comes from `NODE_EXTRA_CA_CERTS`.
