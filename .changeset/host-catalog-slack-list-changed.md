---
"@mcpjam/sdk": patch
---

The built-in Slackbot client no longer listens for `tools/list_changed`, matching the Slack 4.53.292 probe: Slack opens no `subscriptions/listen` stream. The bundled catalog lists 2026-07-28 among Slackbot's supported protocol versions, the version that probe connected on. The built-in Codex CLI client records that it does not re-fetch `tools/list` after `list_changed` (Codex CLI 0.172.0), and the built-in Copilot CLI client that it does (Copilot CLI 1.0.118). The built-in Copilot client sends the Microsoft 365 Copilot web user agent (`officeweb_fullpage|client=M365ChatClient`) and no longer sends `deviceCapabilities` or `safeAreaInsets`, which the web client omits; the Copilot MCP Apps preset records `safeAreaInsets: false` to match. The built-in Cursor client reports host version 3.32.24. The built-in ChatGPT Work client no longer listens for `tools/list_changed`: ChatGPT Work opens no `subscriptions/listen` stream.
