---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Project environments can name the public web page their evals open (`page`: a start URL, approved page tools written `webmcp:<name>`, and an interaction switch) through `create_project_environment`, `update_project_environment` and the `/v1` environment routes. The capabilities response reports `environmentPage` so a client can check before sending one. Approved page tools are stored but not enforced yet: a run can still call any tool the page offers.
