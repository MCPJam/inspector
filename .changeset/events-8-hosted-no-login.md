---
"@mcpjam/inspector": patch
---

In the hosted app, the Events rule check `events-8` (a caller with no login cannot subscribe or unsubscribe) no longer fails a server that refuses those callers. Once a run had renewed your OAuth token, the token was also added to the requests this check sends without a login.
