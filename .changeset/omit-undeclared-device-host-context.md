---
"@mcpjam/widget-react": patch
"@mcpjam/inspector": patch
---

MCP Apps widgets now get `hostContext.safeAreaInsets` and `hostContext.deviceCapabilities` only when the host config declares them or the user sets them in the playground (a device preset, custom insets, or a touch/hover toggle moved off hover on, touch off). They used to arrive as four zeros and "hover on, touch off" for every host. Only the touch/hover fields that were set are sent, so setting touch alone no longer adds `hover: true`. Hosts whose MCP Apps capabilities say `safeAreaInsets: false`, such as Slackbot, Cursor, VS Code, Le Chat and Gemini, drop declared insets too, unless a playground preset is picked.
