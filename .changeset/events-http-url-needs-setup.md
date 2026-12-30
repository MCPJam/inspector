---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Events rule checks for webhooks no longer cost points when the server refuses the run's own webhook URL because it starts with `http://`. The spec tells a server to do that. Such a check now shows "Needs setup" and asks for an HTTPS receiver, as in a run with no receiver. A server that accepts the URL, or refuses it with another code than `-32602`, is judged as before.
