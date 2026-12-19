---
"@mcpjam/sdk": patch
---

An eval run's `observerErrors` is final when `run()` resolves. An async `onProgress` or `onFailure` callback that rejects after that is no longer added to a result you already hold.
