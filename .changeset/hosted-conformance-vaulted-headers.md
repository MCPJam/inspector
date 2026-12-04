---
"@mcpjam/inspector": patch
---

Hosted Conformance runs now send a saved server's stored headers, such as an `Authorization` token, to the server. Before, protocol selection and every suite reached a protected server without them and failed with 401. The headers are only sent to the origins they were saved for.
