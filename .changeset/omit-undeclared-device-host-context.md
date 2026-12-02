---
"@mcpjam/widget-react": patch
"@mcpjam/inspector": patch
---

MCP Apps widgets no longer receive `hostContext.safeAreaInsets` on emulated hosts whose MCP Apps capabilities say `safeAreaInsets: false`, such as Slackbot, Cursor, VS Code, Le Chat and Gemini, unless a device preset or custom insets are picked in the playground. They no longer receive `hostContext.deviceCapabilities` when the host config's `hostContext` does not declare it and the playground touch/hover toggles are on the desktop default. Both keys used to arrive filled with zeros and "hover on, touch off".
