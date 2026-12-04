---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
"@mcpjam/inspector": minor
---

`propose_eval_cases` (`cloud sessions propose-cases`) turns a finished goal run, or up to 20 sessions, into proposed eval cases. A goal's case replays its replayable passing session with the fewest tool calls. It expects the goal as the run launched it, then its judge note, and carries the rubric's forbidden-write checks and `failOnToolError: false`. Each case body saves unchanged through `create_eval_cases` and `create_eval_suite`. A page ends after 25 seconds or 20,000 characters and returns `nextCursor`.
