---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add three Events rule checks for callback safety, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a delivery does not follow a `302` or `307` redirect (`events-16`), no event is sent to a URL that gave a wrong answer to the challenge (`events-17`), and the challenge does not follow a redirect either (`events-18`). The local webhook receiver can now answer a challenge with a redirect (`answerChallenge`) and hand out a second URL that records who follows (`trapUrl`).
