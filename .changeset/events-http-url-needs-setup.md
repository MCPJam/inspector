---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Events checks for webhooks no longer fail or cost points when the server refuses the run's own webhook URL because it starts with `http://`. The spec tells a server to do that. Such a check now shows "Needs setup" and asks for an HTTPS receiver, as in a run with no receiver. The checks that `mcpjam events conformance` runs did this only when the server's error text named HTTPS. A server that accepts the URL, or refuses it with another code than `-32602`, is judged as before.
