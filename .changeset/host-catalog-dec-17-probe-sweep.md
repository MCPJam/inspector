---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

The built-in host catalog matches the 2026-12-17 probes of ChatGPT, ChatGPT Desktop, Codex, Le Chat, Claude, Claude Code Desktop, GitHub Copilot Desktop, Goose and Gemini. Each row now says whether a widget can list server resources, whether widget context reaches the model, and whether the host blocks widget calls to model-only tools. Le Chat, Goose and Copilot Desktop record the ui/message content types they accept.

Corrections from the same runs: Claude denies both declared widget permissions and keeps a widget inline when it asks for fullscreen. Claude Code Desktop advertises `downloadFile`. Goose advertises resources and logging and honors every declared CSP origin. Gemini advertises server tools and honors `baseUriDomains`. Le Chat sends safe-area insets and grants microphone. Copilot Desktop hides app-only tools from the model. Claude web and Claude Code Desktop use the new neutral greys, and Le Chat sends 70 style tokens in both themes, up from 15, with seven light colors and three dark colors changed.
