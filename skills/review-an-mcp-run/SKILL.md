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
| Write a note | `add_session_note` | `mcpjam cloud review note --session <session> --body <text> [--anchor <json>]`, or `--kind nothing_to_note` |
| Read notes | `list_session_notes` | `mcpjam cloud review notes --run <run>` |
| Propose findings | `propose_findings` | `mcpjam cloud review propose --run <run> --findings-file <file>` |
| Read findings | `list_review_findings` | `mcpjam cloud review findings --run <run>`, or `--accepted` alone for the project's accepted findings |

Add `--format json` to read CLI output as JSON, and parse stdout on its own: the line naming the account goes to stderr. When you sign in with an API key in the environment rather than `mcpjam cloud login`, the CLI's help leaves the review commands out. They still run.

## The loop

1. **Read what is already there.** List the run's notes and findings first. A person or another agent may have reviewed the run already, and some findings may be accepted. Do not propose a finding that repeats one already there. Notes written in the app have kind `note` or `nothing_to_note`. Every note written through MCP or the CLI is stored as `suggested`, yours included, and an empty one means that agent read the session and found nothing to note. MCPJam's own suggestions are empty until it has analyzed the run.
2. **Get the queue.** It returns up to 30 sessions chosen to cover the run, each with a digest (the request, the tool calls in order, the error) and why it was picked. A run of 30 sessions or fewer queues every one:
   - `group`: a typical failure from a group of similar failures.
   - `spread`: a failure picked across cases and environments, when the run has no failure groups yet.
   - `same_case`: a passing session of a failing case, for contrast.
   - `random`: picked at random.
3. **Read the sessions as files.** Export the run's sessions: one JSON line per session, with `session.id` (the id notes use), `source` (the case title and result), `messages` and `toolCalls`. Agents that read sessions as files read every one of them; agents that read through tools one call at a time skipped most. Read each queued session in full before you write about it.
4. **Write one note per thing you saw.** Anchor it where it happened: `{"kind":"session"}`, `{"kind":"turn","promptIndex":0}` (prompts count from 0, so this is Turn 1), `{"kind":"tool","toolName":"search"}`, or `{"kind":"missing","expected":"search"}` for something that should have happened and did not. Say what happened, not why. A passing session can have a note too, for example a correct answer that cost five tool calls. Use the kind `nothing_to_note`, with no body, for a session you read that needs no note. The app shows your notes with an Agent label, apart from the person's own. MCP and the CLI cannot edit or remove a note: if you wrote a wrong one, add a note that corrects it, and name both in your hand-over.
5. **Group the notes.** Put notes that show the same failure together. Name each group in a few words and define it in one sentence a person could check against a new session. Prefer a few groups that hold up over many small ones. A group that matches a finding already there is not a new finding: name that finding in your hand-over instead. If every group is already there, propose nothing.
6. **Propose.** Send the groups as findings: `[{"title":"...","definition":"...","noteIds":[...],"sessionIds":[...]}]`. They show up in the run's Review tab as proposed by an agent.
7. **Hand over.** Tell the person how many sessions you read, the findings you proposed and how many sessions each covers, which existing findings your notes support, and which of MCPJam's own suggestions, if it made any, you think are wrong and why. Then stop. In the app, the person accepts or dismisses each one and says where its fix belongs: the server, the client, the test, or not known. Until then a finding is `proposed` and has no `fixIn`, and a climb cannot aim at it.

## What a session cannot show you

- A failure that leaves nothing in a session: a tool that answers for the wrong project, a filter it ignores. If you suspect one, say so and suggest a test that calls the tool with a wrong input.
- The JSON-RPC messages. A transcript that says "Request timed out" does not say whether the server was still working or the client gave up. Do not guess; say it is unknown.
- An iteration that errored before its checks ran (a provider error, a prompt that overflowed the model's context) is recorded as an error, not a failure. Note what caused it; it is often a server finding, such as a tool that returns far more text than a model can read.

## Rules

- Never decide. Never write that a finding is accepted.
- MCPJam's suggestions are guesses. Check each against the sessions before you agree with it.
- A case that is too strict is a real finding, but its fix belongs to the test. Say so in its definition.
- Keep notes short and factual. One note, one thing.
