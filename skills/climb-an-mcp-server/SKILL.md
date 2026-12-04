---
name: climb-an-mcp-server
description: Improve a saved MCP server from a reviewed MCPJam eval run, one change a round on a mock of the server, with a rule that keeps a change only when its aim gets better and nothing else gets worse. Use when connected to MCPJam and asked to improve, fix, tune or hill-climb a server, its tool descriptions, its results or its token use, from an eval run.
---

# climb-an-mcp-server

A climb starts from one finished eval run of a saved server. Each round tries one change on a **mock** of that server and reruns the same eval suite against the mock. A stated rule compares the round's run with the best run so far, then keeps or reverts the change. The real server is never changed. At the end you hand the kept changes to whoever edits the server's code.

## What a mock is for

A mock is a real MCP server MCPJam hosts in front of the saved server. Its definition states only what you change; every other call goes to the real server, including calls to a tool whose saved answers match none of its cases. A mock shows what the server would do after a change, and a saved answer stands in for code you have not written yet. It is not a way to make the server look faster.

## Tools and commands

| Step | MCP tool | CLI |
|---|---|---|
| Start a climb | `start_climb` | `mcpjam cloud climbs start --run <run> --server <server>` |
| Make the climb's mock | `create_mock_server` | `mcpjam cloud mocks create --name <name> --server <server> --definition '{}'` |
| Read a mock version | `get_mock_server` | `mcpjam cloud mocks get --mock <mock> [--mock-version <n>]` |
| Save a change | `update_mock_server` | `mcpjam cloud mocks update --mock <mock> --expected-version <n> --definition-file <file>` |
| Run a round | `submit_climb_round` | `mcpjam cloud climbs round --climb <climb> --mock <mock> --summary <text> --baseline` or `--aim <key>` |
| Read the rounds | `get_climb` | `mcpjam cloud climbs get --climb <climb>` |
| Stop | `stop_climb` | `mcpjam cloud climbs stop --climb <climb>` |

Add `--format json` to read CLI output as JSON. When you sign in with an API key in the environment rather than `mcpjam cloud login`, the CLI's help leaves these beta commands out. They still run.

## The loop

1. **Start.** Start a climb with the run and the server. Add the accepted findings you will aim at as targets. The climb always watches the pass rate, and the goal when the run has goal results. Do not add a finding whose fix belongs to the client or the test: a server change cannot fix it.
2. **Make one mock and run the baseline round on it.** Create a mock of the server with an empty definition, then submit a round with `kind: "baseline"` (CLI `--baseline`). The climb refuses change rounds until this one settles. Its run is what every change is compared with, mock against mock, and how far it landed from the real run is the noise the rule allows for.
3. **Pick one change.** Read the failed sessions behind the target you aim at. Choose the smallest server change that would have avoided the failure. Make one change per round, so a result means one thing.
4. **Save it as the mock's next version.** Start from the definition the best round ran (empty until a round is kept), add the one change, and save the whole definition with the version you read as the expected version. After a revert, start again from the best round's definition, not from the reverted one. `get_climb` gives each round's mock version, and `get_mock_server` reads any version.
5. **Submit the round** with the mock, what you changed in one sentence, and the key of the target it aims at. Leave the version out. A round runs the mock as it is, so a version other than the current one is refused. The call starts the run and returns at once.
6. **Wait for it to settle.** A round takes as long as the suite's run, a few minutes for 15 iterations. Read `get_climb` about once a minute. Do not save a new version while a round runs: the run reads the mock at each tool call, so a mid-run change would mix two versions in one round.
7. **Read the verdict** (next section), then repeat from step 3 or stop.
8. **Hand over** the kept changes: each as its definition change and what a developer should change in the server's code to match it.

## Reading a round

Each target shows its move against the best run so far: better, worse, no change, or not compared. Rates (pass rate, goal, a finding) are compared as rates, so iterations lost to errors cannot flatter a run, and a move counts only when it is larger than both the noise and 2 iterations. Costs (tokens, tool calls) are averaged over passing iterations and count only when they move by more than 10%.

| Reason | Verdict | Means | Next |
|---|---|---|---|
| `baseline_recorded` | none | The unchanged mock's run is the starting point, with its noise | Make the first change |
| `kept_aim_better` | kept | The aim got better beyond the noise and nothing else got worse | Build the next change on this one |
| `aim_did_not_move` | reverted | The aim stayed within the noise | Try a different change |
| `aim_worse` | reverted | The aim got worse beyond the noise | The change went the wrong way. Read the round's failed sessions |
| `other_target_worse` | reverted | Another watched target got worse than in the best run | Find a change that does not cost the other target |
| `drifted_from_baseline` | reverted | Another target is now worse than at the climb's start | Same |
| `run_not_completed`, `run_did_not_finish` | not decided | The run failed or ran out of time | Check the run, then submit again |
| `lost_iterations` | not decided | More than 1 iteration in 10 was lost to errors | Fix the cause, then submit again |
| `not_comparable` | not decided | The run did not cover the same cases and iterations | Submit through the climb, not by hand |

A person can overrule a round in the app. You cannot.

An iteration that errors before its checks run (a provider error, a prompt that overflowed the model's context) is recorded as an error, not as a failure, and is left out of the rates. Too many of them leave the round not decided.

## Writing a change

Definitions name tools by their real names. A tool's description:

```json
{ "tools": { "ask_question": { "description": "Ask a question about a public GitHub repository. ..." } } }
```

A saved answer for one kind of call. Cases are tried in order; `when` matches when every key it lists equals the call's argument. A call that matches no case goes to the real tool.

```json
{
  "tools": {
    "read_wiki_contents": {
      "answer": {
        "from": "saved",
        "cases": [
          {
            "when": { "repoName": "owner/repo" },
            "result": {
              "content": [{ "type": "text", "text": "No documentation exists for owner/repo: the repository is not indexed." }],
              "structuredContent": { "result": "No documentation exists for owner/repo: the repository is not indexed." }
            }
          }
        ]
      }
    }
  }
}
```

When the tool declares an output schema, a saved result must carry a `structuredContent` that matches it. The mock saves an answer without one, then refuses the call. Read the schema first: `mcpjam cloud mocks get --mock <mock> --family tools --name <tool> --path outputSchema`.

## What can change, and who sees it

| Change | Read by | Note |
|---|---|---|
| A tool's description | Every client | The usual first change |
| A parameter's description, hiding or fixing a parameter (`params`) | Every client | Hide a parameter the model keeps getting wrong |
| A tool's input schema | Every client | Replaces the whole schema |
| Hiding (`hidden: true`) or renaming a tool | Every client | When you add tools that replace one, hide or reword the old one. Left untouched, the model kept calling the slow old tool |
| A saved answer for a call | Every client | Stands in for changed code. Fill it with what the changed code would return, never with a copy of the real answer |
| An added tool | Every client | Give it a description, a schema and a saved answer |
| The server's instructions | Most clients, not all | In KES-1064's check, 19 of 23 client templates showed them to the model |
| Titles, annotations, output schemas, icons | No model in KES-1064's check (0 of 23) | A round that changes only these measures nothing |
| Prompts and resources | Not reached in an eval by MCPJam's own client | Do not climb with these on MCPJam's client |

The client's settings (its timeout, its model, which features it supports) are what the users have. Do not change them, and do not aim a round at a finding whose fix belongs to the client.

## What the climbs so far showed

DeepWiki's public server, 5 cases run 3 times each, December 2026:

- An unchanged mock gave the same result per case as the real server in the first trial, with tokens within 1%. In the second, it landed 2 iterations lower (7 of 14 against 9 of 15), because DeepWiki's answers vary between runs. The baseline round measures exactly that.
- One saved answer, a plain "not indexed" result for a repository DeepWiki has not read, took that case from 0 of 3 to 3 of 3. As a round it was kept: 7 of 14 to 11 of 15.
- A wrong saved answer (that the TypeScript SDK is written in Python) was reverted: 11 of 15 to 7 of 14.
- `read_wiki_contents` returns a whole wiki, over 300,000 tokens, which overflowed the model's context in about 1 iteration in 15. That is a server finding: return less, or return it in pages.
- A case that names a tool the server does not have fails every time. Its fix belongs to the test, not the server: do not aim a round at it.

## What a mock cannot prove

- **Waiting.** A saved answer is the same on every call, so a mock cannot show a call that takes time or a result that becomes ready later. A change like "start the export, then fetch it" passes on a mock and can fail when built. Mark such a kept change "not proven on a mock" when you hand it over.
- **Speed.** A saved answer that returns the real tool's own result instantly only makes the server look faster. Do not submit it.

## Rules

- One change per round. Never batch.
- Never resubmit a reverted change hoping for a better draw.
- A round that is not decided is not a loss: read its reason and fix that.
- Costs (tokens, tool calls) are averaged over passing iterations only, because a failing session is cheap when it fails fast. Do not aim at a cost while the pass rate is low.
