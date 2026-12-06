---
name: review-an-mcp-run
description: Help a person review a finished MCPJam eval run of an MCP server. Read a queue of its sessions as files, note what went wrong in each, group the notes into proposed findings, and leave every accept or dismiss to the person. Use when connected to MCPJam and asked to review a run, find what is wrong with a server from its sessions, or turn failures into findings.
---

# review-an-mcp-run

A review turns one finished eval run into findings a person accepted. You do the reading and the grouping. The person decides. You never accept or dismiss a finding: no tool lets you, and the person's decision is what a climb aims at next.

## Tools and commands

| Step | MCP tool | CLI |
|---|---|---|
| Get the queue | `get_review_queue` | `mcpjam cloud review queue --run <run>` |
| Export the sessions | `request_session_export`, then `get_session_export` | `mcpjam cloud sessions export --eval-run <run> --out <file>.jsonl` |
| Read each check's result | `list_eval_run_iterations` | `mcpjam cloud eval iterations --run <run> --limit 200`, then `--cursor <nextCursor>` until it is empty |
| Read what a case checks | `get_eval_case` | `mcpjam cloud eval cases get --suite <suite> --case <case>`, or `mcpjam cloud eval cases list --suite <suite>` for every case at once |
| Read the run and MCPJam's analysis of it | `get_eval_run` | `mcpjam cloud eval status --run <run>` |
| Write a note | `add_session_note` | `mcpjam cloud review note --session <session> --body <text> [--anchor <json>]`, or `--kind nothing_to_note` (no `--run`: a note belongs to its session) |
| Read notes | `list_session_notes` | `mcpjam cloud review notes --run <run>` |
| Fix a note you wrote | `update_session_note`, `remove_session_note` | `mcpjam cloud review edit-note --note <id> --body <text>`, `mcpjam cloud review remove-note --note <id>` |
| Propose findings | `propose_findings` | `mcpjam cloud review propose --run <run> --findings-file <file>` |
| Read findings | `list_review_findings` | `mcpjam cloud review findings --run <run>`, or `--accepted` alone for the project's accepted findings |

Add `--format json` to read CLI output as JSON, and parse stdout on its own: the line naming the account goes to stderr. When you sign in with an API key in the environment rather than `mcpjam cloud login`, the CLI's help leaves the review commands out. They still run, and the stderr line names the key rather than an account. Pass `--project <project>` to every command: without it the CLI uses your most recently updated project, and `review findings --accepted`, which names no run, reads that project's findings.

## The loop

1. **Read what is already there.** List the run's notes and findings first, then the project's accepted findings (`review findings --accepted`): a finding accepted on an earlier run of the same suite applies to this run too. Each finding names its cases in `caseKeys`, and the queue gives each session's `caseKey` (`eval cases get` does not show it). A person or another agent may have reviewed the run already. Do not propose a finding that repeats one already there. Notes written in the app have kind `note` or `nothing_to_note`. Every note written through MCP or the CLI is stored as `suggested` until a member keeps it, yours included, whichever kind you pass (`note` or `nothing_to_note`), and an empty one means that agent read the session and found nothing to note. `review findings` also lists MCPJam's own `suggestions`, when its analysis made any. Its analysis of the whole run is in `mcpjam cloud eval status --run <run> --format json`, under `run.insights.unifiedFindings.findingsView.problems`. Both are guesses.
2. **Get the queue.** First check that MCPJam's own analysis of the run has finished: `run.insights.status` is `completed` in `mcpjam cloud eval status --run <run> --format json`. The queue picks failures from the analysis's groups, so a queue read while it runs picks them by `spread` and changes once it finishes. The queue returns up to 30 sessions chosen to cover the run, each with its `sessionId`, `iterationId`, `caseKey`, a digest and why it was picked. The digest holds the request, its tokens and the names of the tools called in order, and the iteration's `error` when the iteration itself errored. A tool that answered with an error does not show there: read it in the session or in step 4. A run of 30 sessions or fewer queues every one:
   - `group`: a typical failure from a group of similar failures.
   - `spread`: a failure picked across cases and environments, when the run has no failure groups yet.
   - `same_case`: a passing session of a failing case, for contrast.
   - `random`: picked at random.
3. **Read the sessions as files.** Export the run's sessions: one JSON line per session, with `session.id` (the id notes use), `source` (the case title and result), `messages` and `toolCalls`. Each message has a `role` and `parts`: `text` (its `content`), `tool_call` (`name`, `arguments`) and `tool_call_response` (`response`). `toolCalls` lists each call's `name` and `isError`, without its arguments or result. To read one session:
   ```bash
   jq -c 'select(.session.id == "<session>") | .messages[] | {role, parts: [.parts[] | {type, content, name, arguments, response}]}' <file>.jsonl
   ```
   Agents that read sessions as files read every one of them; agents that read through tools one call at a time skipped most. Read each queued session in full before you write about it. A tool result can be too long to read whole, such as a wiki of about 1 MB, and can carry its text twice, in `content` and in `structuredContent`. Measure each one first, then read the start and end of a long one:
   ```bash
   jq -c 'select(.session.id == "<session>") | .messages[].parts[] | select(.type == "tool_call_response") | {id, chars: (.response | tostring | length)}' <file>.jsonl
   ```
4. **Read why each failed iteration failed.** `mcpjam cloud eval iterations --run <run> --limit 200 --format json` lists the iterations under `items`. A page holds 50 unless you pass `--limit` (at most 200); while `nextCursor` is set there are more, so read them with `--cursor <nextCursor>`. Iterations carry no session id: join them to sessions by `testCaseId` and iteration number, or through the queue's `iterationId`. Each has its `result`, `error`, `failureCategory` and `stageResults`: one row per stage (`connection`, `discovery`, `selection`, `call`, `response`, `userValue`), with its `state` and `reason`. A failed check's reasons are under `evidence.predicateReasons`, such as `tool "ask_question" was never called`. Read them before you name a cause: a session can look right and still fail a check.
   - An iteration counts as failed unless MCPJam's own infrastructure lost it (a provider outage, a rate limit, running out of credits) or it was cancelled or skipped; a server error, a timeout and a model that ran out of context all count as failed. Those left out are not in the run's rates or a climb's, and say nothing about the server.
   - A tool that answered with an error fails the `response` stage with the reason `toolError`. When that is the only failed stage of a failed iteration, the tool error failed it, even if the answer was right.
   - Each iteration's `scores` lists every check that decided it, with `passed` and a `rationale`: the case's own checks (`predicate:...`) and MCPJam's, which every case gets whatever it authored. `platform:toolExecution` fails an iteration when any tool call answered with an error ("1 tool call failed: get_project_server"), even after the model recovered, and `platform:iterationError` when the iteration itself errored. Both gate unless the run sets `failOnToolError: false`, so a case whose right answer is a tool error, such as a not-found, fails on them. That finding's fix belongs to the test.
   - An iteration whose model ran out of context has an `error` ("This chat is too long for the model's context window..."), `failureCategory` `setup` and `tokensUsed` 0, and every stage reads `passed`: its checks never ran. Name it after the error, which is often a server finding, such as a tool that returns more text than a model can read.
   - To see what a case checks, such as a tool it must call, read the case's `steps` with `mcpjam cloud eval cases get --suite <suite> --case <testCaseId>`: each `assert` step names one check. Each iteration and each exported session gives its `testCaseId`. An iteration's `expectedToolCalls` can be empty even when its case checks a tool. A fix that ends one failure can still leave a check the model has not met.
5. **Write one note per thing you saw.** Anchor it where it happened: `{"kind":"session"}`, `{"kind":"turn","promptIndex":0}` (prompts count from 0, so this is Turn 1), `{"kind":"tool","toolName":"search"}`, or `{"kind":"missing","expected":"search"}` for something that should have happened and did not. Say what happened, not why. A passing session can have a note too, for example a correct answer that cost five tool calls. Use the kind `nothing_to_note`, with no body, for a session you read that needs no note. The app shows your notes with an Agent label, apart from the person's own. `review note` prints the new note's id. If it prints nothing, list the run's notes (each with its kind) before you write it again, so it is not saved twice. If you wrote a wrong note, fix it with `update_session_note` (`mcpjam cloud review edit-note --note <id> --body <text>`) or delete it with `remove_session_note` (`mcpjam cloud review remove-note --note <id>`). Only notes written through an agent can change this way; a note the person wrote in the app changes only there.
6. **Group the notes.** Put notes that show the same failure together. Name each group in a few words and define it in one sentence a person could check against a new session. Prefer a few groups that hold up over many small ones. A group that matches a finding already there, on this run or accepted on another, is not a new finding: name that finding in your hand-over instead, with any extra sessions your notes cover. Match by case first (a finding's `caseKeys`), then by what failed. A finding written in the app can have no definition: judge it by its title. No command adds a note to an existing finding, so do not propose it again. If every group is already there, propose nothing.
7. **Propose.** Send the groups as findings: `[{"title":"...","definition":"...","noteIds":[...],"sessionIds":[...]}]`. A note can support more than one finding. A finding's `caseKeys` come from the sessions you name, so name at least one session of each case it covers. Name each finding after the cause the checks show, not after what the transcript seems to say. They show up in the run's Review tab as proposed by an agent.
8. **Hand over.** Tell the person how many sessions you read, the findings you proposed and how many sessions each covers, which existing findings your notes support, and which of MCPJam's own suggestions and problems you think are wrong and why. Then stop. In the app, the person accepts or dismisses each one and says where its fix belongs: the server, the client, the test, or not known. Until then a finding is `proposed` and has no `fixIn`, and a climb cannot aim at it.

## What a session cannot show you

- A failure that leaves nothing in a session: a tool that answers for the wrong project, a filter it ignores. If you suspect one, say so and suggest a test that calls the tool with a wrong input.
- The JSON-RPC messages. A transcript that says "Request timed out" does not say whether the server was still working or the client gave up. Do not guess; say it is unknown.
- What the project held when the case ran. A case about "the most recent run" reads the suite's own run while it runs, and a run that ended early has no pass rate. Read the suite's other runs (`eval status`, `eval iterations`) before you blame the server, and say so in the finding.

## Rules

- Never decide. Never write that a finding is accepted.
- MCPJam's suggestions are guesses. Check each against the sessions before you agree with it.
- A case that is too strict is a real finding, but its fix belongs to the test. Say so in its definition.
- Keep notes short and factual. One note, one thing.
