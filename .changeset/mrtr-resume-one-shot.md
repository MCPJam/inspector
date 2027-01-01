---
"@mcpjam/inspector": patch
---

Consume hosted MRTR `mrtrResume` descriptors once at the transport boundary so automatic client-tool continuations do not resend them while subsequent independent MRTR resumes continue to work.
