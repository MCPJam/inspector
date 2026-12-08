---
"@mcpjam/inspector": patch
---

Approving a pending tool call in a Playground chat you returned to, for example after opening another chat or confirming "I've checked it", now runs the tool instead of failing with "The client or its settings changed". When a pending turn really can't continue because its client or settings changed, the Playground says so and offers Retry to send your message again.
