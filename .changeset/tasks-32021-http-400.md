---
"@mcpjam/sdk": patch
---

Undeclared Creation Refused (`tasks-undeclared-creation-refused`) and Undeclared Capability Rejected (`tasks-undeclared-capability-rejected`) now check the HTTP status of a `-32021` refusal. 2026-07-28 says that on HTTP the response status MUST be `400 Bad Request`. A `-32021` on any other status fails, and the message names the status, also when Undeclared Creation Refused fails the same refusal for not naming the tasks extension. The Tasks suite records the status of each response for this. A refusal off HTTP is not judged on status.
