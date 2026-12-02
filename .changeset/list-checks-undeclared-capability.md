---
"@mcpjam/sdk": patch
---

Tools List, Tool Input Schemas Valid, Prompts List and Resources List are now not applicable when the server does not declare the capability, instead of passing with zero items. The client sends no list request for a capability the server did not declare, so there was nothing to grade. A server that serves the feature anyway is still failed by Capabilities Consistent.
