---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
"@mcpjam/inspector": patch
---

New `propose_eval_case` operation (SDK, platform MCP, agent API, and `mcpjam cloud sessions propose-case --session <id>`): turns a Playground chat or goal-run session into a proposed eval case. The prompts become prompt steps that keep the tool calls they made; answers to a server's questions become saved replies matched by server and tool; approvals become `toolApprovals` rules, an approve rule capped at every call to its tool the recording let run (approved, or run before Tool Approval was on) and a deny rule at the denials made; recorded app clicks and typing become Interact steps; and loose checks the recording satisfies (`toolCalledWith` with partial arguments, `serverAsked`, `approvalDecided`) are included as assert steps. It returns `{ case, proposals, notes }`, where notes say what couldn't be compiled. It is read-only; save the case with `create_eval_case`. The compiler is the pure `compileSessionCase` in `@mcpjam/sdk/contract`.
