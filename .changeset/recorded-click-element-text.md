---
"@mcpjam/widget-react": patch
"@mcpjam/inspector": patch
---

A "Text visible" check added by clicking an element in an app starts with that element's text instead of an empty field, so you confirm or edit it rather than retype it. `MCPAppsRenderer`'s `onRecorderStep` now also receives the clicked element's text as its second argument.
