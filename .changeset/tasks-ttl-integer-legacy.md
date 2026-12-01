---
"@mcpjam/sdk": patch
---

TTL And Poll Interval Are Integers (`tasks-ttl-integer-shape`) now grades 2025-11-25 servers instead of skipping them as not applicable. That revision's schema types `Task.ttl` as an integer or null and `Task.pollInterval` as an integer, so a fractional value, a value sent as a string, or a null `pollInterval` on the creation result or any `tasks/get` answer fails the check.
