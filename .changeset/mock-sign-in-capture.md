---
"@mcpjam/sdk": patch
---

A mock refresh preview (`PlatformMockRefresh`) now has a `signIn` entry for a mock whose sign-in was copied from its real server: each copied setting the real server now answers differently, whether someone edited it, what happens to the lists anonymous callers see, and a warning when applying would change how the mock asks for sign-in. A create's `warnings` can now carry `auth_not_copied` and `auth_rule_not_copied`.
