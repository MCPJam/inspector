---
"@mcpjam/sdk": patch
---

Keep retrying requests refused with a short Retry-After during rate limit bursts within the original request timeout, unless you set a retry count.
