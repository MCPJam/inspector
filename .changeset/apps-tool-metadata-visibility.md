---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Apps metadata check now passes tools with different valid resource URIs in the current and deprecated fields. The deprecated field triggers its existing advisory when both fields are present.
