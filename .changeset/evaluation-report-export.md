---
"@mcpjam/inspector": patch
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
---

Add `export_report` and `mcpjam cloud reports export`, behind the `evaluation-reports` flag. It exports a published report version as a PDF, the newest one or `--report-version <n>`, and returns a signed link to the file. The first export prints the version and stores the file on it; later exports return the same file.
