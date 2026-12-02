---
"@mcpjam/inspector": patch
---

Playground and eval tool spans now record how each MCP call was made and, when it failed, why: the protocol revision, the transport, the server's host and port, a hash of the session id, the server's own name and version, a failure cause with the side that produced it, and a 401 or 403 sign-in challenge, including in chat when MCPJam pauses the call or answers the model in the server's place. An eval's connect and tools/list spans carry the same identity and cause. The trace timeline and chat are unchanged; the Raw tab and the public trace API show the new optional keys on stored spans.
