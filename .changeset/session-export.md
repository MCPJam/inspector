---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
---

Export the full, uncut transcripts of a finished swarm run, a finished eval run or up to 500 listed sessions as JSON Lines files, one session per line: OpenTelemetry GenAI messages plus a `toolCalls` index, with each tool result whole and `isError` as a field. The API adds `POST /projects/{projectId}/session-exports` and `GET /projects/{projectId}/session-exports/{exportId}`, both able to wait up to 25 seconds for the export to finish; the SDK and the MCP server add `request_session_export` and `get_session_export`. `mcpjam cloud sessions export --out <file>` waits for the export and downloads every part into one file, and `cloud sessions export-status <exportId>` reads it. Part links work without credentials for about an hour, and exports are private to the person who requested them and deleted after 24 hours.
