---
"@mcpjam/sdk": patch
---

`parseJUnitXmlArtifact` no longer merges a self-closing `<testcase .../>` with the case after it. The pair parsed as one failed case named after the first.
