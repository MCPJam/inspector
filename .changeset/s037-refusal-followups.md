---
"@mcpjam/sdk": patch
---

Notification POST Accepted no longer fails a notification the server refused with a JSON-RPC error on HTTP 200: the server did not accept it, so the check could not run, and Notification Refusal Uses HTTP Error grades that answer. Notification Refusal Uses HTTP Error now treats a 429, 502, 503 or 504 whose body is JSON but not JSON-RPC as an answer from in front of the server (could not run) instead of a pass.
