---
"@mcpjam/sdk": patch
---

UI Resource Contents Valid (`ui-resource-contents-valid`) now grades content the MCP client refuses instead of skipping it. A `resources/read` answer whose content has neither `text` nor `blob`, or a `blob` that is not base64, fails, with the client's reason. The Apps spec says the content MUST be given as `text` or `blob`. When UI resources exist but none could be read (an error answer, a timeout, a resource the server does not have), the check reports could not run instead of not applicable.
