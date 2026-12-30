---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Events screens say "Webhook URL" for the address that receives the events, instead of "Callback" and "Callback URL". Their help and error texts, the check "A plain HTTP webhook URL is refused" and the results of the Events rule checks use the same words. The CLI shows the same error texts for a wrong URL.
