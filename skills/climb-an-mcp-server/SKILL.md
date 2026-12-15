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
| Find the server and its mocks | `list_project_servers` | `mcpjam cloud projects servers` |
| Read what a case checks | `get_eval_case` | `mcpjam cloud eval cases get --suite <suite> --case <case>` |
| List the project's climbs | `list_climbs` | `mcpjam cloud climbs list` |
| Start a climb | `start_climb` | `mcpjam cloud climbs start --run <run> --server <server name or ID>`, with `--target finding:<finding>` only to name targets yourself |
| Make the climb's mock | `create_mock_server` | `mcpjam cloud mocks create --name <name> --server <server name or ID> --definition '{}'` |
| Check the mock may call the real server | `get_mock_forwarding_policy` | `mcpjam cloud mocks policy get --mock <mock>` |
| Check whether the mock asks for sign-in | `get_climb` with `mock` | `mcpjam cloud climbs get --climb <climb> --mock <mock>` |
| Read a mock version | `get_mock_server` | `mcpjam cloud mocks get --mock <mock> [--mock-version <n>]` |
| Save a change | `update_mock_server` | `mcpjam cloud mocks update --mock <mock> --expected-version <n> --definition-file <file>` |
| Change or undo one path | `patch_mock_server` | `mcpjam cloud mocks patch --mock <mock> --expected-version <n> --family tools --name <tool> --path <path> --value-text <text>`, or `--value-file <file>`, or `--remove` |
| Run a round | `submit_climb_round` | `mcpjam cloud climbs round --climb <climb> --mock <mock> --summary <text> --baseline`, or `--aim <key>` |
| Read the rounds | `get_climb` | `mcpjam cloud climbs get --climb <climb>` |
| Read what a round changed on the mock | `get_climb_changes` with `round` | `mcpjam cloud climbs changes --climb <climb> --round <n>` |
| Hand over the kept changes | `get_climb_changes` | `mcpjam cloud climbs changes --climb <climb>`, with `--format human` for the prompt alone |
| Stop | `stop_climb` | `mcpjam cloud climbs stop --climb <climb>` |

Add `--format json` to read CLI output as JSON, and parse stdout on its own: the line naming the account goes to stderr. When you sign in with an API key in the environment rather than `mcpjam cloud login`, the CLI's help leaves these beta commands out, and `mcpjam cloud climbs --help` lists only `help`. They still run, with the flags in this table. `projects servers` lists mocks too: a mock has `lifecycleScope` `mock`, and its server and latest version in `mock.baseServerId` and `mock.headVersion`. Each round in `get_climb` names its mock in `mockServerId` and the version it ran in `mockVersion`.

A target's key is its kind (`pass_rate`, `goal`, `tokens`, `tool_calls`) or `finding:<id>` for a finding. Repeat `--target` for each finding you name.

## The loop

1. **Start.** Start a climb with the run and the server, and leave `--target` out: the climb adds as targets the project's accepted findings it can aim at, those whose fix belongs to the server or is not known yet (`fixIn` `server` or `unknown`) and whose cases failed more than 2 iterations in this run, including findings accepted on an earlier run of the same suite. `climbs get` lists the accepted findings it left out in `leftOutFindings`, each with its `reason`, and the climb page shows them too: tell the person which were left out and why. Name targets only to aim at fewer. Naming any target replaces that set: `--target tokens` alone gives a climb that watches the pass rate and tokens and no finding, so repeat `--target finding:<id>` for each finding you want as well. `mcpjam cloud review findings --accepted` lists the project's accepted findings, each with its cases in `caseKeys` (the review queue gives each session's `caseKey`), and `review findings --run <run>` lists this run's. An accepted finding carries `fixIn` (`server`, `client`, `test` or `unknown`); a proposed one has no `fixIn` until a person accepts it. The climb always watches the pass rate, and the goal whenever the run has goal grades and the suite grades every run's goal by itself (so each round's run gets a grade too), even when you add targets; a `goal` target is refused otherwise, with `CLIMB_GOAL_NOT_AVAILABLE`. It refuses a finding that is not accepted or whose fix belongs to the client or the test, and one that failed fewer than 3 iterations in the run, with a `VALIDATION_ERROR` whose `details.code` is `CLIMB_FINDING_NOT_USABLE`. The rule keeps a change only when a finding's failures fall by more than 2, so a change aimed at a finding with 2 failures or fewer could never be kept. If you name targets, pick them from `review findings`, so the start is not refused. With no finding to aim at, the climb watches the pass rate: aim rounds at `pass_rate`. Count the iterations of client and test findings' cases: they fail on any mock, so they cap the pass rate. Every round runs on the baseline run's client and models (`runContext`). Its `progressiveTools` says how that client gives the model the tools: `off` sends every tool's definition on every step, and `climbs start` then returns a `warning`. Many clients, such as Claude Code, Cursor and ChatGPT, load tools only as the model looks for them, so a gain in tokens, or from a description, measured on such a client may not hold for their users: tell the person before the first round, and name the setting in the hand-over. If `climbs start` returns no `runContext`, read the climb with `climbs get`; if it has none either, tell the person the client's setting is unknown.
2. **Make this climb's own mock and run the baseline round on it.** Create a new mock of the server with an empty definition, named after the climb as the climb page names it (`<server> (climb <the climb ID's last 6 characters>)`), even when the project already has a mock of that server: another climb's mock carries that climb's changes, and `mocks create` refuses a name that is taken with `CONFLICT`. The platform refuses a baseline round on a mock whose definition changes the server (`CLIMB_BASELINE_MOCK_CHANGED`) or that another climb, not stopped, runs its rounds on (`CLIMB_MOCK_IN_USE`), and a change round on any mock but the baseline round's (`CLIMB_MOCK_NOT_THE_BASELINES`). Check that the mock's policy's `forwarding` is `allow`. Under `block`, every call the mock would pass to the real server is refused, so the baseline would measure the block: tell the person, as only a workspace admin can change it. Read the climb with the mock (`get_climb` with `mock`): when `mock.signIn` is present, the mock asks for sign-in, as it copied the server's, and every round runs as the person's own sign-in to it (see Sign-in below). Then submit a round with `kind: "baseline"` (CLI `--baseline`). The climb refuses change rounds until this one settles. Its run is what every change is compared with, mock against mock, and how far it landed from the real run is the noise the rule allows for. The baseline is round 0: its moves compare the unchanged mock's run with the real run, while a change round's moves compare with the best run. Once it settles, its run is the best run so far, and the climb's `noise` holds how far each target moved between the real run and the unchanged mock: `passIterations` for the pass rate, `byTarget` for each target. A target's own noise is the margin its moves must beat. It is the difference in counts, not in rates (a round's moves compare rates; see Reading a round): 9 of 15 iterations passing on the real run and 8 of 15 on the mock is a pass rate noise of 1, and a goal of 11 of 12 on the real run and 11 of 11 on the mock is a goal noise of 0. A finding that failed 3 of 3 on both runs has a noise of 0, however far the pass rate moved. When a target moved between the real run and round 0, read why before you aim: `mcpjam cloud eval iterations --run <run> --format json` gives each failed check's reason, for the real run and for round 0's run. A failure on one side only that the mock passes through untouched, such as a timeout of the real tool, is the server's variance, not something the mock does. The goal is graded by MCPJam's judge, one grade an iteration, and `eval iterations` has no goal data: read it in `mcpjam cloud eval status --run <run> --format json`, under `run.judges.goalCompletion.cases` (each with `status`, `passed`, `score` and the judge's `reason`). An iteration the judge could not grade (`status` `error`, such as `judge_context_limit` for an answer too long to grade) is left out of the goal's total. The judge also varies on cases no server change affects, such as arithmetic a model answers without a tool, so a goal move within its noise means nothing.
3. **Pick one change.** Read the failed sessions behind the target you aim at: `mcpjam cloud sessions export --eval-run <run> --out <file>.jsonl` gives each session's messages and tool results. `eval iterations` names a failed tool in the `platform:toolExecution` score's rationale ("1 tool call failed: show_servers") but not its error, so read the error in the session. A finding names its cases by `caseKey`, which `eval cases` and `eval iterations` do not show: take each case's title from the review queue's sessions with that `caseKey` (`mcpjam cloud review queue --run <run>`), and match iterations by `title`. Choose the smallest server change that would have avoided the failure. Make one change per round, so a result means one thing. Aim only at a target that can still get better: a finding with no failures left cannot move, and the round is reverted. When the change helps only if the model then calls a tool the mock passes through, first count that real tool's failures, such as timeouts, in round 0's sessions: a case run 3 times moves the pass rate beyond the 2-iteration margin only when all 3 iterations pass. Compare with the best run, not the real run. Its numbers are the `after` of the best round's moves, which is round 0 until a round is kept (`bestRound` is null until then):

   ```bash
   mcpjam cloud climbs get --climb <climb> --format json 2>/dev/null |
     jq -c '(.climb.bestRound // 0) as $b | .rounds[] | select(.number == $b) | .moves[] | {key, after, afterTotal}'
   ```

4. **Save it as the mock's next version.** Start from the definition the best round ran (empty until a round is kept), add the one change, and save it with the version you read as the expected version. One change is usually one path, and `mocks patch` sets it against the current version in one call; `mocks update` saves a whole definition from a file. The value of `--path answer` is the answer itself, `{ "from": "saved", "cases": [...] }`, not an object wrapping it in `answer`. After a revert, first undo the reverted path with `mocks patch --remove`, or set it back to the best round's value if that round set it too, so the mock matches the best round's definition again. After the last round there is nothing to undo: the hand-over names the best round's version. Each save, a remove included, adds a version, so the latest version can hold a reverted change. Keep a copy of each kept definition. `get_climb` gives each round's mock version, and `get_mock_server` reads one field of any version (CLI `--mock-version <n> --path <path>`; with `--format json` the field is under `value`). A read shortens long strings to `{"$omitted": "string", "length": <n>, "path": [...]}`: read that path to get the string itself, in chunks continued with `--cursor`, or keep the file you saved from.
5. **Submit the round** with the mock, what you changed in one sentence, and the key of the target it aims at (`pass_rate`, or `finding:<id>`). Leave the version out, though `climbs round` offers `--mock-version`: a round runs the mock as it is, so a version other than the current one is refused. The call starts the run and returns at once. It makes about 20 API calls, more than the burst of 10 an API key gets at once, and waits out a short `Retry-After` itself, so it can take half a minute. If it still fails with `RATE_LIMITED`, wait the seconds it names and submit again: it registered no round, and it cancelled any run it had started for one. Once it is registered, `climbs changes --climb <climb> --round <n>` lists what the round changed compared with the round it was measured against, each field with its value before and after (the real server's where the mock stated none). It should list your one change. Anything else it lists, such as a reverted round's path you did not undo, is in this round's verdict too: undo it before the next round. A timeout is different: the round may have started its run without registering, and that run spends credits until it ends. Before you submit again, with the same `--project`, read the climb and list its suite's runs (`eval runs --suite <suite id>`). A run that started when you submitted and that no round has is the round's: cancel it with `eval cancel --run <id>` first. Another run of the suite can start in that time, so if you can't tell which run is the round's, ask the person before you cancel one.
6. **Wait for it to settle.** A round takes as long as the suite's run, a few minutes for 15 iterations. When the climb watches the goal, the round then stays `running` with `waiting_for_goal_grade` in its reasons while MCPJam's judge grades the run, for up to about 10 minutes. Submitting returns the round's number (`round`; the baseline is 0). Read `get_climb` about once a minute, until that round's `status` is `settled` or `failed`. If you have to stop before then, hand over the round's number, what it changes and the command that reads it. From a shell:

   ```bash
   until mcpjam cloud climbs get --climb <climb> --format json 2>/dev/null |
     jq -e --argjson n <round> '.rounds[] | select(.number == $n) | .status != "running"' >/dev/null
   do sleep 60; done
   ```

   Where your shell refuses a long foreground `sleep`, run the loop in the background. Do not save a new version while a round runs: the run reads the mock at each tool call, so a mid-run change would mix two versions in one round.
7. **Read the verdict** (next section), then repeat from step 3 or stop with `stop_climb`: no more rounds can run, and a person can still keep or revert any settled change round in the app. Stop when no target the server can fix is left to improve. A climb takes at most 10 change rounds that were kept or reverted, and refuses the next with `CLIMB_ROUND_LIMIT`: every extra round is another chance for noise to be kept. Once the aimed findings are cleared and the failures left belong to the test or are the real server's variance, such as its timeouts, stop and hand over rather than aim more rounds at the pass rate.
8. **Hand over** the kept changes with `get_climb_changes` (CLI `climbs changes --climb <climb>`). It compares the best round's mock version (`toVersion`, not the latest version) with round 0's and lists each change in `changes` as an `instruction` for the server's code, with the real server's value `now` and the value to change it `to`. `prompt` is one message for a coding agent that holds every change, the rounds they came from, the client and models they were measured with, and the command to rerun the suite on the built server: give the developer that, or `--format human`, which prints it alone. A change marked `standIn` (a saved answer, records the mock kept, or a tool the mock answered by itself) stands in for code: say what the code should do in general, not only for the cases it matched. `revertedInside` lists rounds a person reverted after later rounds were built on them, so the best mock still carries their change: point those out. `keptElsewhere` lists kept rounds the best mock does not carry, as they were kept on another line of rounds: they were never measured together with the best. When `listing` is `private`, another member saved the real server's listing with their own credentials, so `now` is missing and the prompt says so. A kept round is kept on a mock: the change held for the client and models in the climb's `runContext`, on this suite's cases. Ask the developer to build each change into the server and rerun the suite on the built server before calling it an improvement. List a reverted round whose aim cleared completely, such as a finding's failures going to 0, or whose failed sessions show the change working and the failures left coming from the real server, such as a timeout on a call the mock passed through. Give the reason the rule gave: a person can keep it in the app, with their own reason. Do not submit it again.

## Reading a round

`get_climb` returns the climb (its `targets`, `noise`, `bestRound` and `bestRunId`), `baseline` (the real run's number for each target) and `rounds`. Each round has a `status` (`running`, `settled` or `failed`), a `verdict` (`kept`, `reverted` or `not_decided`; the baseline round has none), its `reasons` (a list: a round can have more than one), its aim (`aimKey`) and its `moves`: one per target, with `before` out of `beforeTotal`, `after` out of `afterTotal`, and `change`. A finding's number counts the failed iterations of its cases, so for a finding lower is better. A total below the run's iterations, such as 11 of 14, means some were left out: MCPJam lost them, or they were cancelled or skipped. A settled round also lists in `cases` each case whose numbers changed, by `caseKey` and `title`: its passed iterations, `before` of `beforeTotal` in the run it was compared with and `after` of `afterTotal` in its own, and `change`, compared as rates. Read them to see which cases a change fixed and which it broke. Round 0's `cases` are where the unchanged mock differs from the real run, so a change round's case that moved there too may have moved by chance.

Each target shows its move against the best run so far: `better`, `worse`, `same`, or not compared. Rates (pass rate, goal, a finding) are compared as rates, so iterations left out cannot flatter a run. A rate's move is the change in rate times the smaller run's iterations: 8 of 15 to 10 of 12 is a move of 3.6. It counts only when it is larger than both the target's own noise and 2 iterations, so with a noise of 1, 12 to 10 of 15 is `same` and 12 to 9 is `worse`. Costs (tokens, tool calls) are averaged over passing iterations and count only when they move by more than 10%.

A round that is not decided still shows moves, but they are not a verdict: its run stopped early or lost iterations, so do not build on them.

| Reason | Verdict | Means | Next |
|---|---|---|---|
| `waiting_for_goal_grade` | none yet: still `running` | The run finished and MCPJam's judge is still grading its goal | Keep waiting |
| `baseline_recorded` | none | The unchanged mock's run is the starting point, with its noise | Make the first change |
| `kept_aim_better` | kept | The aim got better beyond the noise and nothing else got worse | Build the next change on this one |
| `aim_did_not_move` | reverted | The aim stayed within the noise | Try a different change, or aim at a target that can still get better |
| `aim_worse` | reverted | The aim got worse beyond the noise | The change went the wrong way. Read the round's failed sessions |
| `other_target_worse` | reverted | Another watched target got worse than in the best run. When the aim got worse too, the round lists both this and `aim_worse` | Find a change that does not cost the other target |
| `drifted_from_baseline` | reverted | Another target is now worse than at the climb's start | Same |
| `run_not_completed`, `run_did_not_finish` | not decided | The run failed or ran out of time | Read why with `mcpjam cloud eval status --run <runId>` (its `notes`), then submit the same change again. A run out of MCPJam credits needs the person to add credits: tell them. No command shows how many are left |
| `lost_iterations` | not decided | More than 1 iteration in 10 was left out | Submit the same change again. If MCPJam credits ran out, tell the person |
| `goal_not_graded` | not decided | The climb watches the goal and the round's run has no goal grade | Submit the same change again. If it happens again, tell the person: the suite may no longer grade goals by itself |
| `not_comparable` | not decided | The run did not cover the same cases and iterations | Submit through the climb, not by hand |

A person can overrule a round in the app, and keeping one needs their reason: the round then has `decidedBy` `member`, with `decisionReason` and `decidedAt`. You cannot.

An iteration counts as failed unless MCPJam's own infrastructure lost it (a provider outage, a rate limit, running out of credits) or it was cancelled or skipped, or it left its recording (`left_recording`: the run met a question or approval its recording didn't cover, so its `result` reads `failed`, but nothing counts it); a server error, a timeout and a model that ran out of context all count as failed. Those left out are not in the rates, and more than 1 in 10 leave the round not decided.

## Sign-in

When the server asks for sign-in, so does its mock, and each round's run signs in to the mock as the person who runs the climb. They sign in once, on the climb page, and MCPJam keeps and renews the sign-in. You cannot sign in for them. `get_climb` with `mock` shows it under `mock.signIn`: how the mock asks, `faultsOn`, `differsFromBaseline`, and `yours`, the person's own sign-in (`state` `live`, `none` or `ended`, `missingScopes`, and the real-server account its live calls use).

When a round is refused for the person's sign-in, no run started and nothing was spent. The error's `details.signInUrl` opens the climb page with the mock's sign-in in front. Give the person that link, wait until they say they're done, then submit the same round again. Do not poll or resubmit while you wait.

| Code (`details.code`) | Means | Next |
|---|---|---|
| `MOCK_SIGN_IN_REQUIRED` | The person has not signed in to the mock, or their sign-in ended | Give them the link and wait |
| `MOCK_SIGN_IN_SCOPES_MISSING` | Their sign-in lacks scopes this version needs (`details.missing`) | Give them the link to sign in again, and wait |
| `MOCK_REAL_ACCOUNT_UNAVAILABLE` | The mock makes live calls to the real server (`details.serverName`), and the account they use is missing, removed or needs reconnecting (`details.account`: `none`, `removed` or `needs-reconnect`) | Give them the link to fix the account, and wait |
| `CLIMB_MOCK_FAULTS_ON` | A sign-in fault is on in the mock (`details.faults`). Refused before the run starts | Faults break rounds for reasons other than your change. Tell the person, and save a version with `auth.faults` empty only if they agree |
| `CLIMB_SIGN_IN_CHANGED` | This version's `auth` section differs from the baseline round's version's. Refused before the run starts | Save the baseline round's `auth` section back, then submit again |

## Writing a change

Definitions name tools by their real names. A tool's description:

```json
{ "tools": { "ask_wiki_question": { "description": "Ask a question about a public GitHub repository. ..." } } }
```

Set it with `mcpjam cloud mocks patch --mock <mock> --expected-version <n> --family tools --name ask_wiki_question --path description --value-text "<new description>"`.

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

A saved answer matches only the arguments its `when` lists, usually the test's own. It shows what the code change would return for that input, not that the change works for others. When you hand it over, describe the general behavior (for example, answer plainly for any repository DeepWiki has not indexed), not the one case. The suite has no held-back cases, so a climb cannot show that a change holds beyond the cases it ran.

When the tool declares an output schema, a saved result must carry a `structuredContent` that matches it, or the save is refused with the case's path. Read the schema first: `mcpjam cloud mocks get --mock <mock> --family tools --name <tool> --path outputSchema` (with `--format json`, under `value`). A mock's definition holds only what it changed, so on a fresh mock that read is `NOT_FOUND`: read the real tool with `mcpjam tools list --url <server url>` instead. For a server that asks for sign-in, that command signs in only with what you give it (`--access-token`, or `--credentials-file` from `mcpjam oauth login`); MCP's `list_server_tools` reads the saved server with its saved credentials.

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
- `read_wiki_contents` returns a whole wiki: for the TypeScript SDK, about 508,000 characters, sent twice (in `content` and in `structuredContent`). It overflowed the model's context in 1 to 3 of that case's 3 iterations, run to run. That is a server finding: return less, or return it in pages. The case also checks that `ask_wiki_question` is called (`eval cases get`), so a smaller answer helps only if the model then asks.
- An agent working from these skills alone ran a baseline and three rounds on a fresh climb. The same saved "not indexed" answer was kept (8 of 15 to 12 of 15; the finding's failures 3 to 0). Rewording `read_wiki_contents` to send specific questions elsewhere was reverted: for the unindexed repository the model then called `read_wiki_structure`, which fails the same way, and the finding's failures went back to 3. When a change fixes one tool, check whether the model can reach the same failure through another.
- Its third round gave `read_wiki_structure` the same saved answer, aimed at the finding that was already at 0 failures. It could not move and was reverted. A change for a route the model does not take in the best run cannot be measured: mention it in the hand-over as not measured.
- A second agent, given the skills with these lessons, made the same change in its first round (kept: 7 of 15 to 11 of 14, the finding's failures 3 to 0) and then stopped, because the failures left belonged to the test.
- A third agent made the same change; its first try ran out of credits and was not decided, and the same change submitted again was kept (8 of 15 to 12 of 15). Its next change, rewording `read_wiki_contents`, was reverted at 12 to 10 of 15.
- A fourth agent's saved "not indexed" answer took the finding from 3 failures to 0, and the round was reverted. Timeouts in the real run only had put the pass rate 3 apart from the unchanged mock's, and every target then used that noise of 3. Each target now has its own noise; this finding failed 3 of 3 on both runs, so its noise is 0, and the same numbers give a kept round.
- DeepWiki answers a repository it has not indexed with an error from all three tools, so a saved answer on one tool moves only the route the model takes. To see what another tool returns, `mcpjam tools call --url <server URL> --tool-name <tool> --tool-args <json> --format json` calls the real server from your machine, at no MCPJam cost. It exits 1 when the tool answers with an error, and still prints the answer.
- A fifth agent, with no accepted finding to aim at, aimed every round at the pass rate. Capping what `read_wiki_contents` returns for the TypeScript SDK fixed 2 of that case's 3 iterations; the third failed on a timeout of the real `ask_wiki_question`, a call the mock passed through. A move of 2 is within the rule's margin, so the round was reverted. A case run 3 times needs all 3 to move the pass rate. A seventh agent's same change gave the same result (9 to 11 of 15): across its four runs, the real `ask_wiki_question` timed out on 5 of 16 calls. Whole-wiki answers also use up credits: one model request carrying one needed about 96 MCPJam credits, and the agent's third round ran out.
- A sixth agent, and then a seventh, aimed at a finding accepted on an earlier run and kept the same saved answer (6 to 9 of 15 both times; the finding's failures 3 to 0). In the sixth agent's round the goal fell from 11 to 9 of 11, within the 2-iteration margin, so it read `same`.
- A case that names a tool the server does not have fails every time. Its fix belongs to the test, not the server: do not aim a round at it.

## What a mock cannot prove

- **Waiting.** A saved answer is the same on every call, so a mock cannot show a call that takes time or a result that becomes ready later. A change like "start the export, then fetch it" passes on a mock and can fail when built. Mark such a kept change "not proven on a mock" when you hand it over.
- **Speed.** A saved answer that returns the real tool's own result instantly only makes the server look faster. Do not submit it.

## Rules

- One change per round. Never batch.
- Never change the mock's sign-in (its `auth` section) or turn on a fault during a climb. A round measures what the server lists or returns, and a sign-in change or a fault is refused.
- Never resubmit a reverted change hoping for a better draw.
- A round that is not decided is not a loss: read its reason and fix that.
- Costs (tokens, tool calls) are averaged over passing iterations only, because a failing session is cheap when it fails fast. Do not aim at a cost while the pass rate is low.
- A finding about size or cost whose cases all pass has no failures to remove, so it is not a target. Climb it with `tokens`, and only with a large change: the 10% margin is fixed, round 0 measures no noise for it, and one case whose cost swings from run to run can hide a real saving or fake one. Compare that case's iterations on their own before you trust the average.
