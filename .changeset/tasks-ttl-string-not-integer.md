---
"@mcpjam/sdk": patch
---

TTL And Poll Interval Are Integers (`tasks-ttl-integer-shape`) now fails a 2026-07-28 task whose `ttlMs` or `pollIntervalMs` is sent as a string, such as `"60000"`. The extension schema types both fields as integer or null, so a string is not integer milliseconds even when it spells a whole number. The check used to skip any value that was not a number and pass. On 2025-11-25 the check stays not applicable, and TTL And Poll Interval Shapes (`tasks-ttl-shape`) still grades the type there.
