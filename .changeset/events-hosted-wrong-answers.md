---
"@mcpjam/inspector": patch
---

In the hosted app, the Events rule checks `events-11` to `events-16` and `events-18` can now judge a server. They need a webhook URL that answers with an error or a redirect, and `hooks.mcpjam.com` could only accept webhooks, so these checks were warnings for every server. A run now asks for such an answer on a URL that it makes for one check and removes after it. When the receiver does not give that answer, the check still says "could not run".
