---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Apps suite now grades the content `resources/read` returns for a UI resource with two checks instead of one, so each requirement gets its own verdict:

- **UI Resource MIME Type Valid** (`ui-resource-mime-type-valid`, new): the content's `mimeType` MUST be `text/html;profile=mcp-app`.
- **UI Resource Contents Valid** (`ui-resource-contents-valid`): exactly one content entry for the URI, carrying a valid HTML5 document as `text` or as a base64 `blob`. It no longer fails on the mimeType.

UI Resource Contents Valid also grades content the MCP client refuses instead of skipping it. A `resources/read` answer whose content has neither `text` nor `blob`, or a `blob` that is not base64, fails, with the client's reason. When UI resources exist but none could be read (an error answer, a timeout, a resource the server does not have), both checks report could not run instead of not applicable.
