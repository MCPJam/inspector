---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

Raise the hosted `/api/web/chat-v2` POST request body limit from 1 MB to 5 MB (aligned with backend chat ingestion) while keeping the 1 MB cap on ordinary `/api/web/*` routes, classify `request_body_too_large` as `chat/request_too_large` in `@mcpjam/sdk`, and replace Playground's raw `"Request body exceeds 1MB limit"` reset-only banner with a warning `ErrorBox` that preserves the user's draft and offers **Edit message** or **Start new chat**.
