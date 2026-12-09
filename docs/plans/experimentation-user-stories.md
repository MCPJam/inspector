# Tool-design experimentation: user stories

Source: customer research in `Box_Asana_Tool_Design_Comparison.md` (Asana, Box, ForeFlight, LawVu, Evergreen, NextBillion, Composio, Temporal, Salesforce, Workato).

Two terms are used the same way throughout:

- **Version:** the current tools, or an edited set of them.
- **Trial:** one run of one test case against one version.

## The job

> When I'm about to change how my tools are named, described or grouped, and real users already depend on the server, I want to know whether the change helps or hurts in the clients my customers use, so I can ship it or drop it without guessing.

| Dimension | What the calls show |
|---|---|
| Functional | Decide whether to keep or revert a tool-surface change. |
| Emotional | Confidence to ship without breaking production. Alvin (Box): "we don't want to degrade the experience for our users". Atlas (ForeFlight): "To tell if I've gone in the right direction, even if I can think it's better in every way." |
| Social | Defend the call to others. James (Asana) needs a basis for adding tools. Sumit (Salesforce) and Fernando (Workato) used comparisons to persuade buyers. |

A second job, from Evergreen: when a coding agent is changing my server, I want it to check its own tool changes, so I'm not the human in the loop.

**Forces of progress**

- **Push:** commenting tools out in code (ForeFlight); a CLI harness that doesn't represent browser or desktop use (Box); no way to test every client by hand (LawVu); can't tell a bad description from a weak model (Composio).
- **Pull:** one verdict per client and model, from versions that are safe to run.
- **Anxiety:** the cost of repeated runs and whether graders can be trusted (Box); suites going stale while the schema changes (ForeFlight); destructive writes on a real account (Box).
- **Habit:** Braintrust plus a homegrown CLI harness (Box); gut feel (ForeFlight launched with 5 of 8 tests failing).

**Competition, including doing nothing:** shipping on gut feel and watching production; chatting by hand in Claude Desktop; toggling tools in code; a homegrown harness; asking a model to review descriptions.

**Big Hire and Little Hire:** the Big Hire is an enterprise pilot to evaluate tool designs. The Little Hire is each time someone edits a description: if checking costs more than editing and clicking once, "just ship it" wins. Track the share of tool-metadata changes that got a verdict before deploy.

## Riskiest assumptions

| Assumption | Type | Cheapest test | Passes if |
|---|---|---|---|
| Teams run experiments repeatedly, not once | Desirability | PostHog: orgs that started a description experiment and started a second within 30 days | At least 30% repeat |
| A knockout report changes a design decision | Desirability | Run a knockout by hand for Box and Asana and send a one-page result | Either team removes, merges or renames a tool, or books a follow-up |
| An overlay behaves like a deploy | Feasibility | On 3 servers, compare a deployed description change with the same change via overlay, 30 trials each | Pass rates within noise |
| Agents will call experiment tools | Desirability | Count MCP calls to experiment tools after story 6 ships | Calls from orgs other than Evergreen |
| Customers pay for verdicts | Viability | Ask Box, Asana and LawVu what is acceptable, expensive and prohibitive for a verdict across 3 clients | A range that covers trial cost plus margin |

## Stories

Already shipped: the two-version description experiment (`mcpjam eval description-experiment`, added Sep 5 2026 in #4711). It is in the CLI and in the Evaluate view, which sits behind the `evaluate-enabled` flag. The MCP server and SDK do not expose it.

| # | Story | Surface | Status |
|---|---|---|---|
| 1 | Test a description edit in the Playground | Playground | Draft |
| 2 | Run a suite against edited tools without deploying | Evals, CLI, SDK | Draft |
| 3 | Show cost up front, stop when the answer is clear | Evals, CLI | Draft |
| 4 | Fake destructive tool calls during evals | Evals, CLI, SDK | Draft |
| 5 | Hide tools one at a time (knockout) | Evals, CLI | Draft, test by hand first |
| 6 | Description experiments over MCP and SDK | MCP, SDK | Draft |
| 7 | Split pass rate by model and client | Evals, CLI | Draft |
| 8 | Check what a new tool takes from existing ones | Evals, CLI | Draft |
| 9 | Reset test data and scope tokens per case | SDK, CLI, Evals | Draft |
| 10 | Compare two versions with Swarm personas | Swarm, CLI | Draft |

---

## 1. Test a description edit in the Playground before shipping it

**Surface:** Playground (GUI) · **Priority:** High

**As an** engineer who owns an MCP server people already use,
**I want** to edit a tool description in the Playground and send the same prompt 10 times to the old and new text,
**so that** I can see whether the model picks the right tool more often before I change any code.

**Why:** Atlas (ForeFlight) tests whether a tool is needed by commenting it out in code. He launched with 5 of 8 tests failing because setting up evals felt too heavy while the schema kept changing. The check has to be cheaper than skipping it.

- [ ] In the Playground tool list, I can rename a tool, edit its description, or hide it. The edit applies only to my Playground session; the server does not change.
- [ ] A "Run 10×" button sends the prompt 10 times with the current tools and 10 times with my edited tools, in the selected client and model.
- [ ] The result counts which tool was called each time, e.g. "Current: `upload_file` 4/10, `upload_file_version` 6/10. Edited: `upload_file` 9/10."
- [ ] "Export edit" gives me the changed tool definition to paste into my code.
- [ ] "Save as eval case" turns the prompt and the expected tool into an eval case.

**Out of scope:** editing input schemas; keeping edits between sessions.

## 2. Run an eval suite against edited tools without deploying

**Surface:** Evals suite run dialog (GUI), `mcpjam eval run --tools-patch` (CLI), SDK

**As an** engineer whose server is in production,
**I want** to run my suite against an edited copy of my tool list,
**so that** I can compare a shorter description or a hidden tool with production without a branch or a deploy.

**Why:** Alvin (Box) wanted to compare description versions "across ephemeral branches" because users rely on the production server. MCPJam can apply the edits when it lists tools and still send tool calls to the real server.

- [ ] A patch file can rename a tool, replace its description, or hide it. MCPJam rejects a patch that names a tool the server doesn't have.
- [ ] The run page and `eval runs` output show which patch a run used.
- [ ] Tool calls from a patched run reach the real server unchanged.
- [ ] A run without a patch behaves exactly as today.

**Out of scope:** merging two tools into one (needs a real code change); schema edits.

**Before we promote it:** check on 3 servers that a patched description gets the same pass rate as the same description deployed (30 trials each).

## 3. Show the cost up front, and stop when more trials won't change the answer

**Surface:** Evals run dialog (GUI), `mcpjam eval description-experiment start` (CLI)

Today you pick a fixed number of trials. Instead, MCPJam runs 5 trials per case on each version and compares the scores. If one version is far ahead (18 of 20 against 9 of 20), more trials won't change the winner, so it stops. If the scores are close (14 of 20 against 15 of 20), it runs another 5. If they stay close after several rounds, it stops and reports no real difference. It never goes past the budget you set.

**As a** PM or engineer comparing two versions,
**I want** to see the cost before I start and have MCPJam stop when extra trials won't change the result,
**so that** I don't pay for 10 rounds when 3 answered the question.

**Why:** Alvin: "how much confidence you can actually have in one single eval run as opposed to running a suite of 10 ... balance cost as well." James (Asana) asked why pass rates vary between runs.

- [ ] Before starting, the dialog shows the lowest and highest trial count and credit cost (behind the existing `credit-estimate-enabled` flag).
- [ ] The result is one sentence: "The new version is better", "The new version is worse" or "No real difference", followed by both versions' pass counts.
- [ ] If the budget runs out first, the result says "Budget ran out before the result was clear" and shows the counts so far.
- [ ] The CLI prints the same result. `--fail-on-worse` exits with an error when the new version is worse.

**Out of scope:** letting users pick the statistical method. Engineering picks one and documents it.

## 4. Fake destructive tool calls during evals

**Surface:** Evals suite settings (GUI), CLI, SDK

**As an** engineer whose server has delete and overwrite tools,
**I want** evals to check which tool the model picked and with which arguments, without the call reaching my account,
**so that** I can test tool choice without resetting test data after every run.

**Why:** Alvin: "we offer a lot of write tools and like destructive write tools ... we need some way to like reset the state." Many cases only need to know the model called `delete_file` with the right `file_id`.

- [ ] Suite setting "Fake destructive calls", off by default. When on, calls to tools marked `destructiveHint: true` get a fake success response and never reach the server.
- [ ] I can fake extra tools, or exempt a tool.
- [ ] The trace view labels each faked call "faked".
- [ ] Tool-choice and argument checks pass or fail on faked calls as they do on real ones.

**Out of scope:** cases that read back data they just wrote (see story 9).

## 5. See which tools matter by hiding them one at a time

**Surface:** Evals "Tool knockout" action on a suite (GUI), `mcpjam eval knockout` (CLI)

**As a** PM deciding which tools a server should keep,
**I want** MCPJam to rerun my suite with each tool hidden in turn,
**so that** I can see which tools my cases need, which no case uses, and which make results worse by confusing the model.

**Why:** Atlas: "It'd be cool if I could just disable it." Box wants to merge tools without losing accuracy. Temporal asked what a good tool set looks like.

- [ ] Each tool gets a row: pass rate with the tool hidden next to the pass rate with all tools, plus the cases that changed.
- [ ] Tools are grouped as **Needed** (pass rate drops), **Unused** (no case calls it and nothing changes) or **Hurting** (pass rate rises when hidden).
- [ ] Each "Hurting" row links to the cases where the model called that tool instead of the expected one.
- [ ] Before starting, MCPJam shows the trial count (tools × cases × trials) and cost, and refuses above the org's limit. Today's experiment cap is 400 trials; a server with 40 tools and 30 cases at 3 trials needs 3,600.

**Out of scope:** hiding combinations of tools.

**Before we build:** run a knockout by hand for Box and Asana. Build it only if either team changes a tool because of the result.

## 6. Let coding agents run description experiments through MCP and the SDK

**Surface:** MCPJam MCP server, SDK (the CLI already has it)

**As an** engineer whose coding agent edits my MCP server,
**I want** the agent to start a description experiment and read the result through MCPJam's MCP server,
**so that** it can keep or undo its own change without me copying prompts between tools.

**Why:** Bryan (Evergreen): "Cursor should be able to invoke you guys and run these comparisons itself." The description experiment has existed since Sep 5 in the CLI and the flagged Evaluate view; the MCP server has no matching tool.

- [ ] MCP tools `propose_description_experiment`, `start_description_experiment` and `get_description_experiment`, with the same inputs and limits as the CLI commands.
- [ ] `start_description_experiment` requires a maximum trial count and refuses above the org's limit.
- [ ] `get_description_experiment` returns one of the three results from story 3, plus the proposed description text.
- [ ] The SDK exposes the same three calls.

**Out of scope:** applying the change to the server code. That stays with the agent.

## 7. Split pass rate by model and client

**Surface:** Evals run page (GUI), `mcpjam eval status` (CLI)

**As an** engineer who changes descriptions and tracks accuracy,
**I want** each tool's pass rate split by model and client,
**so that** I can tell "this description fails on every model" from "Haiku struggles with this tool whatever the description says".

**Why:** Abir (Composio) runs description A/B tests but can't tell whether Haiku or the description caused a drop. Brendan (LawVu) needs a baseline per client because his team can't test every client by hand.

- [ ] The run page has a table with tools as rows and model × client as columns. Each cell shows passes and trials.
- [ ] A tool that fails in most columns is marked "Likely the description". A tool that fails in only one column is marked "Likely this model or client".
- [ ] Cells with fewer than 5 trials are greyed out and marked "Too few trials".

**Out of scope:** running new trials to fill empty cells.

## 8. Check what a new tool takes from existing ones

**Surface:** Evals with two server targets (GUI), CLI

**As a** PM deciding whether to add a tool,
**I want** to run my current suite against a preview server that has the new tool,
**so that** I can see which existing cases now call the new tool by mistake.

**Why:** James (Asana): "we have some ambiguity when we're deciding whether to add a new tool or not."

- [ ] I can choose two server targets, current and a preview URL, for one suite run.
- [ ] The result lists cases that passed on current and failed on the preview, with the tool the model called instead.
- [ ] It shows how many tokens the new tool's definition adds to every request.

**Out of scope:** writing cases for the new tool.

## 9. Reset test data and use a different token per case

**Surface:** Evals in the SDK and CLI first; GUI suite settings later

**As an** engineer whose evals write to a shared test account,
**I want** MCPJam to call my reset script before each case and use a different token for each case,
**so that** every case starts from the same data and read-only cases can't write.

**Why:** Alvin asked for "some sort of event ... to trigger that script." On Oct 20 the Box team proposed "a differently scoped token per test case."

- [ ] SDK: `beforeCase` and `afterCase` hooks receive the case ID. If a hook throws, the case is marked "Setup failed", not a model failure.
- [ ] CLI: `--before-case "<command>"` runs a shell command with `MCPJAM_CASE_ID` set. A non-zero exit marks the case "Setup failed".
- [ ] Hosted runs: a suite can set a webhook URL that MCPJam calls before each case, waiting up to a timeout you configure.
- [ ] Each case can name an environment; that environment's token is used for that case only.

**Out of scope:** snapshotting and restoring third-party accounts.

## 10. Compare two versions with Swarm personas instead of a fixed suite

**Surface:** Swarm (GUI), `mcpjam swarms` (CLI)

**As an** engineer whose tool design changes every week,
**I want** to run the same personas and goals against my current tools and an edited version,
**so that** I can compare them without writing and maintaining test cases.

**Why:** Atlas: "I'm still changing the schema design so much that I don't even want to lock it in on an eval."

- [ ] A swarm can run against two versions: current tools and a patch from story 2.
- [ ] The results page shows how many goals each persona completed on each version, side by side.
- [ ] A finding that appears in only one version is labeled "only in current" or "only in edited".

**Out of scope:** turning swarm findings into eval cases.

## Later

- **User testing:** publish a study that gives each tester one version at random, then compare how many finished the task. Needs story 2.
- **Evals:** a shareable one-page summary for PMs: the question, both versions, the result and the decision.
- **Evals:** import Braintrust traces as cases, so teams like Box can keep their current harness.
