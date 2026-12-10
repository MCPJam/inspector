---
"@mcpjam/inspector": patch
---

Reports beta: a published report version can be exported as a PDF, from the Reports tab or `POST /api/v1/projects/{projectId}/reports/{reportId}/export`. The PDF has a cover with the summary and key facts, a contents page with page numbers and the eleven numbered sections, with page numbers in the footer, fonts embedded and nothing to click. The Inspector prints it in headless Chromium and stores it on the version, so a later export returns the same file. Without Chromium, the export says to run `npx playwright install chromium`.
