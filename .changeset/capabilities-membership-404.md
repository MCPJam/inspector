---
"@mcpjam/inspector": patch
---

`GET /api/v1/projects/{projectId}/environments/capabilities` answers 404 when the backend refuses a non-member or a missing project with its shared membership refusal, instead of 403.
