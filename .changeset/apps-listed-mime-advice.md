---
"@mcpjam/sdk": patch
---

Listed UI Resources Valid (`ui-listed-resources-valid`) no longer fails a UI resource listed with a mimeType other than `text/html;profile=mcp-app`, or with none. The Apps spec says the listed mimeType SHOULD be that value; the MUST is on the content `resources/read` returns, which `ui-resource-contents-valid` still grades. The listed mimeType is now the new `apps-readiness-listed-ui-mime-type` advice, which costs no points. A listed UI resource without a `ui://` URI still fails.
