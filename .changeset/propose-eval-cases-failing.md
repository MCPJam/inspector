---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
---

`propose_eval_cases` proposes a `failing` case for a goal no session passed, when every client of its goal run has a finished session and each one failed. It replays the replayable failure with the fewest tool calls. A goal with a client that has no finished session, or no pass or fail, is skipped as `not_failed_on_every_client` and the message says to regrade with `request_swarm_run_judge`. A goal whose failures can't be replayed is skipped as `no_usable_failure`.
