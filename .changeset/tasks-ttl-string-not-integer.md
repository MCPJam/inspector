---
"@mcpjam/sdk": patch
---

TTL And Poll Interval Are Integers (`tasks-ttl-integer-shape`) now fails a 2026-07-28 task whose `ttlMs` or `pollIntervalMs` is sent as a string, such as `"60000"`. The check also rejects a null pollIntervalMs. Only ttlMs may be null. Legacy grading is unchanged.
