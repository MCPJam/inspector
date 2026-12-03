---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

Write saved ChatGPT listing answers into the exported plugin.zip. Before, an imported plugin kept its original listing values in plugin.zip while the publishing report showed the saved answers. A saved answer that changes the package now also bumps its version, the same way an explicit edit does.
