---
"@mcpjam/inspector": patch
---

Test cases created in the steps editor from a saved session now keep a reference to that session and the selected prompt, if any.

Suite settings stays disabled while a session draft is saving, so a successful save doesn't leave an unsaved copy open.
