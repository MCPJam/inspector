---
"@mcpjam/widget-react": patch
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

MCP Apps widgets no longer receive `hostContext.safeAreaInsets` on emulated hosts whose MCP Apps capabilities say `safeAreaInsets: false`, such as Slackbot, Cursor, VS Code, Le Chat, Gemini and now Copilot, unless a device preset or custom insets are picked in the playground. They no longer receive `hostContext.deviceCapabilities` when the host config's `hostContext` does not declare it and the playground touch/hover toggles are on the desktop default. Both keys used to arrive filled with zeros and "hover on, touch off". The built-in Copilot capabilities now say `safeAreaInsets: false`.
