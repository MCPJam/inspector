---
"@mcpjam/inspector": minor
---

Serve evaluation reports on `/api/v1`, behind the `evaluation-reports` flag: start one, read one, list a project's reports and answer the step one waits at. Approving checkpoint 2 records the server's revision, launches the swarm run and the conformance run under the report's keys and records them on the report; a launch that fails keeps its error on the report, and a retry repeats the same keys, so nothing starts twice. The report operations are now available to the agent, behind an approval for starting a report and answering a checkpoint, and in the in-app chat.
