---
"@mcpjam/sdk": patch
---

UI Resource Contents Valid (`ui-resource-contents-valid`) now fails a UI resource whose `blob` is not valid standard Base64, such as one with missing padding, a space, or junk characters. Before, the blob was decoded loosely, so a bad blob passed as long as it still decoded to HTML.
