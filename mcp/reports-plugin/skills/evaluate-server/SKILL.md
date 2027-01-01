---
name: evaluate-server
description: Work with an MCPJam evaluation report through coverage research, human review of personas and goals, and version-specific publication.
---

Use the connected Reports tools to identify the project, a saved cloud-reachable server and any existing report. Show the reviewer the target and website before opening the research confirmation. Do not interpret a chat reply as platform approval.

Read the current checkpoint with `get_report_summary`. At inventory and goals review, use `get_report_plan` to read the named scope and its planning revision. Page through it when needed. Use the `edits` argument to `update_draft` for specific additions, removals or replacements the reviewer asks to save. Preserve unrelated selections, clients and judge settings. Explain that unsaved form changes stay in this review flow. Ask the reviewer to approve the saved revision in the App. Describe selected personas, goal wording, missing tools, clients, judge, sessions per goal and the total paid sessions. The conformance run is separate. Report an unknown price as unknown. The test-account answer and approval must both be fresh.

Show progress inline. Open the full version in the Reports panel for findings, flagged sessions, exclusions and sampled verdicts. Cite a finding with `get_report_evidence` for that exact version. Ask for a fresh human review after a redraft. Publication and PDF export name a specific version. A closed local connection cannot wake a chat. Hosted notifications require that chat’s explicit subscription and supported delivery.
