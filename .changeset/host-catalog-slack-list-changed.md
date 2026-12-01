---
"@mcpjam/sdk": patch
---

The built-in Slackbot client no longer listens for `tools/list_changed`, matching the Slack 4.53.292 probe: Slack opens no `subscriptions/listen` stream.
