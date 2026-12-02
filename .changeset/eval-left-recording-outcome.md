---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

An eval iteration that fails after its run met a question no saved reply fit, or a tool call no approval rule covered, now ends as `left_recording` rather than as a failure: the journey changed, so the failure says nothing comparable about the server. One that passes stays completed, and one whose Interact target never appeared stays a failure. Each step's result lists where the run left its recording, and the trace names why an approval was denied. Each iteration reports its effort: the questions, approvals and app clicks it took and the time spent on them. Results read "Left the recording" and leave such iterations out of pass rates. In the SDK, gates evaluated from a hosted run's iterations leave their scores out and report how many (`GateReport.leftRecording`), a hosted suite gate's comparative rules carry the same count (`leftRecording` on a condition), and a decision summary tells the reader to update the case.
