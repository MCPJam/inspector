---
"@mcpjam/inspector": patch
---

Connect events to individual chats in Playground Compare. Tools and Events share the same pane picker. Each client can subscribe to the same event independently. A busy chat responds to events after finishing its current reply. Closing one of two client panes keeps the remaining chat connected.
Playground warns before pausing automatic event responses when you leave or replace a client. Responses resume for new events when you return in the same session.
