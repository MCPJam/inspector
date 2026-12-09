## ❌ MCPJam Evals — Failed

**Excalidraw · Run #3 · Commit `abc1234`**  
9 cases · 54/54 iterations completed · 2 client/model combinations  
**Requirement:** Each case must pass ≥80% of its eligible iterations.

| Client / Model | Result | Cases passed | Iteration pass rate | P50 / P95 |
|---|---|---:|---:|---:|
| Claude / Haiku 4.5 | Failed | 4/9 | 63% (17/27) | 21s / 64s |
| ChatGPT / GPT-5.6-luna | Failed | 7/9 | 85% (23/27) | 16s / 56s |

### Failed cases

Each cell shows **pass rate (passed/eligible iterations)**. With 3 iterations, meeting the 80% requirement needs 3/3 passing.

| Case | Claude / Haiku 4.5 | ChatGPT / GPT-5.6-luna |
|---|---:|---:|
| Create and render a simple diagram | ❌ 0% (0/3) | ❌ 0% (0/3) |
| Build and iterate on a state machine diagram | ❌ 33% (1/3) | ❌ 67% (2/3) |
| Explain capabilities without creating a diagram | ❌ 0% (0/3) | ✅ 100% (3/3) |
| Create a timeline with events and annotations | ❌ 67% (2/3) | ✅ 100% (3/3) |
| Create and refine a class diagram | ❌ 67% (2/3) | ✅ 100% (3/3) |

### What failed

*Illustrative failure details; report links below are placeholders.*

| Case | Failed assertion | Observed |
|---|---|---|
| Simple diagram | Rendered output must contain a diagram | No diagram rendered in all 6 iterations |
| State machine | Requested transitions must appear in the final diagram | Transition missing in 2 Claude iterations and 1 ChatGPT iteration |
| Capabilities question | Must not call diagram-creation tools | Creation tool called in all 3 Claude iterations |
| Timeline | Every supplied event must appear | One event omitted in 1 Claude iteration |
| Class diagram | Refinement must preserve existing relationships | Relationship removed in 1 Claude iteration |

<details>
<summary>4 cases passed on both client/model combinations</summary>

| Case | Claude / Haiku 4.5 | ChatGPT / GPT-5.6-luna |
|---|---:|---:|
| Build a system architecture diagram | 100% (3/3) | 100% (3/3) |
| Create a simple flowchart | 100% (3/3) | 100% (3/3) |
| Draw a basic network topology | 100% (3/3) | 100% (3/3) |
| Draw a user journey map | 100% (3/3) | 100% (3/3) |

</details>

<details>
<summary>Usage and performance</summary>

| Client / Model | P50 latency | P95 latency | Total tokens | Total tool calls |
|---|---:|---:|---:|---:|
| Claude / Haiku 4.5 | 21s | 64s | 980k | 68 |
| ChatGPT / GPT-5.6-luna | 16s | 56s | 762k | 53 |

Latency is measured per iteration. Token and tool-call counts are totals across that combination’s iterations.

</details>

<details>
<summary>Run details</summary>

| Setting | Value |
|---|---|
| Suite | Excalidraw |
| Commit | `abc1234` |
| Repetitions | 3 per case per client/model combination |
| Case pass threshold | ≥80% |
| Completed / eligible iterations | 54 / 54 |
| Execution errors | 0 |
| Skipped / cancelled iterations | 0 / 0 |

Iteration pass rates summarize results. Each case is evaluated separately for each client/model combination; successes elsewhere do not offset a failing case.

</details>

**View full report · Inspect failed iterations · Download JSON / JUnit**
