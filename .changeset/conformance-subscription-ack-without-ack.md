---
"@mcpjam/sdk": patch
---

Subscription Acknowledgement Ordering now fails a stream that carries a message tagged with the subscription but no acknowledgement, instead of reporting that it could not run: the acknowledgement can no longer be the first such message. The subscription checks also no longer throw on a malformed subscription tag.
