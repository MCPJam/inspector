# Build a small spec reviewer, not a 300-question grader

**Recommendation: do not build the system as proposed. Run a two-week experiment from 4 January with 8 criteria, one strong model, quoted evidence and a plain-prompt baseline. Fund judge calibration in the product first.** The core idea is sound: check important specs against company evidence, show the weak points and leave the decision to people. The scale is not: 150 to 300 criteria would bury founders in false alarms, and 15 to 20 past specs cannot validate them. No study was found that tests AI grading of product specs against expert product judgment or later results, so usefulness has to be shown in-house. Decision models do not earn a place as a filter in front of spec review, because the filter saves about $14 a month at five specs a week and its misses are silent. They do fit high-volume trace grading, where MCPJam already runs Jev 1.14. Gemini Decision 2 scores better than Jev on the one independent index found, but it is in preview, has weaker data terms on your gateway, and is worse at declining when it does not know. Test it as a challenger to Jev; do not adopt it yet.

*As of 15 December 2026. "I infer" and "my calculation" mark reasoning done for this report or its research notes. Vendor claims are attributed. † marks figures read through a page summarizer or search extract; check them before quoting in public. arXiv papers are mostly preprints. Meeting figures are as spoken and were not checked against source systems. Backend file links refer to `origin/main`; the local backend checkout is out of date.*

## Verdict on each section

| # | Proposal | Verdict | Keep | Change |
|---|---|---|---|---|
| 1 | Decision models change the economics | Partly right | "Humans decide"; cheap scoring at trace volume | At spec volume cost does not matter. Decision models return no reasons or quotes |
| 2 | Spec, context, 100-200 questions, reasoning model on weak scores, human | Change the order | Company context; human at the end | The reasoning model reviews every spec. A low-score trigger never catches a confident wrong pass |
| 3 | 150-300 criteria in six families | Reject the size | Frameworks as a source of questions | Start with 8. Merge questions that detect the same failure |
| 4 | Evals redesign example citing Bullish | Accurate but overused | The citation itself | One account, describing a fallback. The critique predates the 15 December draft |
| 5 | Three knowledge layers, YAML criterion | Good base | Versioned criteria; an "insufficient evidence" answer | Add evidence rules, quotes, counter-evidence, owner, pinned model and audit of passes |
| 6 | Ten triggers, three CEO reports | Reject for now | Spec review | One trigger, started by hand. Several others already have a gate |
| 7 | MCDA, no single total | Half right | No single total | MCDA ranks options. Use pass/fail hurdles and a profile |
| 8 | Benchmark on past decisions | Right instinct, weak labels | Testing before trusting | Planted flaws, blind founder labels, plain-prompt baseline |
| 9 | Four weeks, 50 criteria, 15-20 specs | Too large, badly timed | A pilot before integration | Two weeks in January, 8 criteria, 10 specs, stop rules |
| 10 | Customer rules on MCP traces | Mostly shipped | The direction | Compete on calibration, explanations and MCP-specific traces, not criteria count |

## The main problems are noise, missing evidence and shared mistakes

**Noise grows with every question.** If each check is wrong 5% of the time on a sound spec, 200 checks produce about 10 false alarms per spec (my calculation; the real rate for specs is unknown). Kestral showed roughly 20 distinct spec tasks in nine days, so that could mean about 200 false alarms in that period. Google caps its code-review checks at [10% effective false positives](https://6826.csail.mit.edu/2020/papers/google-analysis-cacm.pdf). The UK government's 2009 MCDA manual gives [six to twenty criteria](https://assets.publishing.service.gov.uk/government/uploads/system/uploads/attachment_data/file/7612/1132618.pdf) as typical.

**Missing evidence does not lower model confidence.** A December preprint found that Jev and other decision models [stay confident when the evidence is removed](https://arxiv.org/abs/2612.07552). In another, Jev chose "I don't know" on only [10.5% of 162 questions](https://arxiv.org/abs/2609.34024) where that was correct, and GPT-6 Sol did no better at 8.6%. One multimodal benchmark found [89% recall on "Unknown"](https://arxiv.org/abs/2611.28924), so the behaviour depends on the task. `allow_insufficient_evidence: true` is therefore not enough by itself.

**Two models agreeing is weak confirmation.** Decision models came close to small LLM judges on public rubric benchmarks. But on Jev's most confident errors, the LLM judges [gave the same wrong answer 96% of the time](https://arxiv.org/pdf/2609.29769), against about 50% expected by chance. Sending uncertain cases to an LLM added at most 2.7 points. None of those benchmarks used specs or strategy.

**AI review misses most subtle flaws.** The closest test planted 42 flaws in six real grant proposals. [Detection was 21% overall](https://arxiv.org/pdf/2603.08281): 29% when reviewing section by section, 17% for a single pass and 17% for a "council of personas". Those were open-weight models. In a separate test on papers, GPT-5 recovered [64% of inserted inconsistencies](https://arxiv.org/abs/2512.18601). Newer models may do better, but "no findings" must never be shown as approval.

**Human agreement is a low ceiling.** Investors scoring the same business plans agreed at only [ICC 0.25](https://arxiv.org/html/2408.08811v1)†. The fair test is whether the reviewer agrees with each founder about as well as the founders agree with each other.

### Where the evidence conflicts

**Yes/no or 0-4?** Use both. Five-point ratings matched human judgment of overall quality better than yes/no breakdowns in [31 of 36 comparisons](https://neurips.cc/virtual/2026/161241)†. Yes/no works better for checkable facts and for saying what is wrong. Use yes, no or cannot tell for five factual checks, and 0-4 for three judgments.

**Is MCDA the right method?** No, for a single spec. HM Treasury says MCDA [should not be confused with simple scoring and weighting](https://www.gov.uk/government/publications/green-book-supplementary-guidance-multi-criteria-decision-analysis/use-of-multi-criteria-decision-analysis-in-options-appraisal-of-economic-cases), and its weights depend on the gap between the best and worst options. One proposal has no such gap. MCDA becomes usable if a spec compares two real alternatives plus "do nothing".

## Where a decision model earns its place

The proposal's split is neat but incomplete. Google itself steers [explanations and multi-step reasoning](https://aistudio.google.com/docs/decisions-api) to generative models. The cost gap has also closed: for a 30,000-token document and 200 questions, Gemini Decision 2 costs about $0.004 and Claude Haiku 5.5 with short reasons about $0.012 (my calculation from list prices). At 36 specs a week, that is about $0.66 against $1.90 a month.

| Job | Use a decision model? | Why |
|---|---|---|
| Filter before spec review | No | A perfect filter that skips half of reviews saves about $14 a month at 5 specs a week, or $100 at 36. A skipped spec gets no review and nobody notices |
| Parallel check on specs | Test only | Log its flags; never let it suppress or soften the main review |
| Grading many traces | Yes, with calibration | Cost and speed matter here, and it already runs in the product |
| Scanning hundreds of calls or tickets a week | Later | Reader attention becomes the limit |
| Detecting prompt injection | Extra signal only | Injected text reversed [23.3% of Jev's correct verdicts](https://arxiv.org/pdf/2611.00505) in one study |

### Gemini Decision 2 against Jev 1.14

Gemini Decision 2 [launched on 15 December](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/). It is listed on Vercel AI Gateway, which MCPJam already uses. Listed does not mean tested: no call was made for this research, and neither repo contains a Gemini Decision integration.

| | Gemini Decision 2 | Jev 1.14 |
|---|---|---|
| Status | [Preview](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions) | [Stable release](https://docs.typesafe.ai/models); [pinned in production](/Users/prathmesh/mcpjam-backend/convex/lib/jevGatewayClient.ts) |
| [Independent index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index) | **78.6** | 66.2 |
| Documents with all 15 answers right | **74.3%** | 35.5% |
| Stability when questions are reworded | **81.5** | 74.5 |
| Avoids answering when it does not know | 20.5% | **47.7%** |
| Input price per 1M tokens; output free | [$0.10](https://ai.google.dev/gemini-api/docs/pricing) | **[$0.042](https://docs.typesafe.ai/models)** |
| Limits | 1,000 questions, 262k tokens | No question cap; 64k tokens per request by default |
| [Gateway data flags](https://ai-gateway.vercel.sh/v1/models) | No training; **no zero retention** | No training; zero retention |
| Work to adopt | Provider path, pricing entry, retention check, subprocessor review | None |

The index measures resumes, invoices, papers and similar tasks, not specs or MCP traces. Google's claim that questions do not affect each other has no independent test yet. Google also makes [no data residency commitment during preview](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions). Its direct Cloud route does not log prompts, and zero retention is possible with text-only input, but that would be a separate integration.

**Decision: keep Jev in production.** Test Gemini on synthetic or cleared data only. Switch if it beats Jev on labelled MCPJam traces, handles missing evidence at least as well, and has acceptable data terms. This follows your recorded preference for [Claude by default in AI steps](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/anti-slop-plan.md): Jev is an existing exception, and Gemini would be a second.

## The improved design: one reviewer, eight criteria, five findings

**Scope.** Review product specs for merit before the existing spec approval. Leave out engineering quality and PRs. The [engineering skill](/Users/prathmesh/mcpjam-backend/.agents/skills/engineering/SKILL.md) already requires two human approvals and an adversarial plan review, PRs have [their own review](/Users/prathmesh/inspector/scripts/slop/adversarial-review.md), and [feedback-to-features](/Users/prathmesh/mcpjam-backend/.agents/skills/feedback-to-features/SKILL.md) triages calls. The gap is judging whether a spec is a good product bet, then checking later whether the bet paid off.

| Criterion | Answer | Covers |
|---|---|---|
| 1. Does dated evidence show the named user has this problem? | Yes / no / cannot tell | Jobs to Be Done, Mom Test, discovery |
| 2. Does company evidence contradict a key claim? | Yes / no / cannot tell | Customer |
| 3. Does it conflict with a recorded decision or principle without saying why? | Yes / no / cannot tell | MCPJam principles |
| 4. Is there a measure, a baseline and a review date? | Yes / no / cannot tell | Lean analytics |
| 5. Is there a cheap test and a result that would stop the work? | Yes / no / cannot tell | Product risk |
| 6. Is this the right problem now, given revenue and retention goals? | 0-4 | Strategy, business |
| 7. Are two real alternatives and "do nothing" compared fairly? | 0-4 | Strategy |
| 8. Is the riskiest assumption named, and does the plan test it? | 0-4 | Product, strategy |

This set is my proposal. Edit it against five decisions you regret and five you would repeat. Tag each spec "exploratory bet" or "committed build". For bets, criterion 1 becomes "what is the cheapest way to find out?", so a new idea is not marked down for lacking proof.

**Output.** One page: a status (ready to decide, needs an answer, or evidence conflicts), at most five findings, a list of what could not be determined, and the sources searched. Each finding gives the spec line, the claim, a verbatim quote, source and date, any counter-evidence, and the smallest fix. Show no total. Founders write their own view first, because physicians shown wrong AI advice scored [14 points lower](https://sciety.org/articles/activity/10.1101/2025.08.23.25334280)† in a small trial.

**Corrected criterion.** Thresholds are starting judgments.

```yaml
id: customer.problem_is_real
version: 1
status: draft                  # draft | advisory | retired
owner: one named founder
applies_to: [committed_build]  # bets use product.cheapest_test
question: Does dated evidence show the named user has this problem today?
answer:
  yes: At least 2 independent accounts describe or show the problem
  no: Relevant evidence was found and does not support the claim
  cannot_tell: Evidence is missing, stale, or from one account only
evidence:
  check_first: Is there any relevant evidence in the input?  # no => cannot_tell
  allowed: [call_transcript, support_thread, usage_query]
  not_evidence: [the_spec_itself, past_approval, ai_summary]
  max_age_days: 180
  must_predate_spec: true      # for historical tests only
  restricted_customer_exclusion: before_retrieval
required_output: [answer, spec_line, quote, source_id, source_date,
                  counter_evidence, smallest_fix]
verify: quote_must_match_source   # code check; drop the finding if it fails
grader:
  model: claude-opus-5-5
  effort: high
shadow_grader:
  model: typesafe-ai/jev-1.14.0
  can_suppress_findings: false
human_audit:
  always: [no, cannot_tell]
  sample_of_yes: 0.2           # replaces review_if_below
retire_if: under 60% of its last 20 findings were useful
```

`review_if_below` is removed because it checks only low scores. The 0-4 scale stays for criteria 6 to 8, with a written example for each level and "cannot tell" as a separate answer, never a zero.

**Evidence handling.** Treat your three knowledge layers as different kinds of source. Frameworks supply questions, company principles supply rules, and calls, usage and decisions supply evidence. Only the third can prove a claim. Skip a vector database: one preprint found keyword-search agents reached [over 90% of vector-search performance](https://arxiv.org/abs/2602.23368), though [another found agentic search inconsistent](https://arxiv.org/abs/2612.14537). Quote matching proves that the text exists, not that it supports the finding.

**Access rules.** A restricted-customer exclusion rule exists and must run before retrieval; redaction afterwards is too late. Use read-only credentials, give the agent no shell, web or posting tools, and exclude direct messages, HR, legal and investor calls. Post findings only where every reader may see the sources. Check customer contracts for limits on AI processing.

**Models and runtime.** Use Claude Opus 5.5 at high effort, at [$4 input and $20 output per 1M tokens](https://platform.claude.com/docs/en/about-claude/pricing). A review should cost about $0.70 to $1.30, an estimate rather than a measurement. Fable 5.2 costs twice as much and [requires 30-day retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention); try it only if Opus misses planted flaws. GPT-6.3 Astra also costs $8 and $40, and Gemini 4 Carbon matches Opus on price, so neither offers a saving.

The notes disagree on runtime: one recommends Claude Managed Agents with n8n, another a one-off script. Start with the script. Kestral's sign-in [would not connect from n8n in October](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/posthog-devin-triage-n8n.md), and no spec-ready trigger was found. If the test passes, add the reviewer to the engineering skill as one combined review. Consider Managed Agents after that; it is in beta and [not eligible for zero retention](https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring) in its hosted form.

**Reuse.** Take the gateway client and typed questions from the [shared decision layer](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md), agreement statistics from [judgeGate.ts](/Users/prathmesh/mcpjam-backend/convex/lib/judgeGate.ts), the [blind-label rules](/Users/prathmesh/mcpjam-backend/convex/evalJudgeReviews.ts) and the [corpus replay pattern](/Users/prathmesh/mcpjam-backend/scripts/judgeCalibrate.ts). The eval UI is tied to eval trials and will not accept specs without new work.

## The experiment: two weeks in January with stop rules

Four weeks from now runs through the holidays into mid-January. This week is [Quality Week, with net-new launches paused](https://notes.granola.ai/d/not_81fkdm6we2j8zu). Directory readiness, the Bullish deployment, the evaluator library and account reports are [first priority](https://notes.granola.ai/d/not_edxato11oslebw). A departing engineer named [review speed as the biggest blocker](https://notes.granola.ai/d/not_tmx2mop12rcuxc). Run this from **4 to 15 January**, and only if it does not delay the evaluator library. I estimate three engineer days, four hours per founder and under $300 in model cost.

**Setup.** Pick 10 past specs, cleared of restricted material. For each, freeze a small pack of evidence dated before the spec, so the test measures judgment rather than search. Make a second copy with six planted flaws: three inside the document and three that contradict the pack. That gives 60 flaws. Each founder writes a go/no-go and top three concerns per original spec before seeing any AI output. They then mark pooled findings, blind to source, as useful, real but minor, or wrong.

**Arms.** (A) Opus 5.5 with a plain prompt: "What are the biggest problems with this spec? Give up to five, with quotes." (B) Opus 5.5 with the eight criteria, applied one at a time. (C) Jev and Gemini Decision 2 answering the same checks, logged separately. All see the same evidence. Run A and B three times; a flaw counts as caught if found in at least two runs.

| Measure (all thresholds are my judgment) | Continue | Stop |
|---|---|---|
| Planted flaws caught by B | At least 36 of 60 | Fewer than 24 |
| B compared with A | At least 12 more flaws caught | Under 12: keep the plain prompt, drop the criteria |
| Findings on original specs marked useful | At least 60% | Under 40% |
| Wrong findings per original spec | 1 or fewer on average | More than 2 |
| Says "cannot tell" in 10 cases with evidence removed | At least 8 | Fewer than 5 |
| Decision model arm | Finds 3 or more flaws A and B both missed, with at most 1 false alarm per spec | Otherwise drop it from spec review |

Results in between get one revision and one retest on five new specs. Stop rules apply to both arms: if A also fails, end the project.

**What this can show.** Catching 36 of 60 gives a 95% range of about 47% to 71%, and 30 useful findings out of 50 gives 46% to 72%. A 12-flaw gap is roughly the smallest that would stand out from chance, and flaws within one spec are related, so real uncertainty is wider. The test cannot validate single criteria: with 20 specs, per-criterion agreement (kappa) is uncertain by about 0.35 either way. These are calculations.

**Why not use past approvals as labels?** In one record, [nine tasks' specs were approved in a single message](https://app.kestral.ai/workspace/yhNILB2/documents/1g76BZ3w), and about 23 open choices went to the spec's own default. That would train a grader to agree with the author. The resolved findings from [earlier agent reviews](https://app.kestral.ai/workspace/yhNILB2/documents/1mDsPkTX) are better material. No post-launch outcome reviews turned up in Kestral, so nothing yet can show that the system predicts good bets. Start recording a prediction, confidence level and review date for each major spec now; this costs minutes and creates the missing data.

**If it passes.** Use it on the next 10 live specs as part of the existing review. Continue if at least 60% of findings are accepted, at least 3 specs change because of something the current review missed, and it adds no more than 15 minutes per spec. These bars are also judgments. The best public precedent, Cloudflare, has reviewed [almost 600 specs](https://blog.cloudflare.com/engineering-standards-enforcement/) against engineering standards but reports neither false positives nor whether authors acted.

**Triggers and reports.** Add a second trigger only after this. Two earlier automations that read across company sources, including the daily CEO brief, are [switched off](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/ceo-health-dashboard.md), and the reason was not recorded where the research looked. Find out why before building daily, weekly and monthly reports.

## The product extension: calibrate before adding criteria

**What ships today.** Customers can write [up to 10 rubric questions](/Users/prathmesh/mcpjam-backend/convex/lib/judgeConfig.ts), graded by Jev with fallbacks, and [up to five custom judges](/Users/prathmesh/mcpjam-backend/convex/lib/customJudges/customJudgeConfig.ts) that return a written reason. Reusable evaluators sit behind a feature flag. Blind human review exists only for the goal-completion judge. Rubric checks have neither a rationale nor human calibration.

**What is not differentiated.** Custom rubrics and many scores per trace are standard. In one survey, [9 of 11 frameworks](https://arxiv.org/pdf/2612.05459) fully supported custom rubrics. [Langfuse shipped Jev as a judge](https://langfuse.com/changelog/2026-09-22-jev-as-a-judge) in September. On 14 December Google published a [worked example of encoding business rules](https://developers.googleblog.com/tuning-evaluation-metrics-to-your-agents-domain/); it ended with four checks, not hundreds.

**What is hard.** In one single-author preprint, no judge beat ["always compliant"](https://arxiv.org/pdf/2611.14581) on policy compliance, and adding the full policy made the stronger judge worse. A simple code check caught 24 of 53 wrong commitments, against 6 to 9 for LLM judges. By contrast, Jev slightly beat the best generative judge at [spotting security risk in traces](https://arxiv.org/pdf/2609.34862), with F1 of 77.8 against 74.1. I infer that decision models suit narrow, visible patterns, and that customer policies should be split into clauses, with code checks wherever possible.

**What looks open.** Traces from real client hosts, what the rendered app showed, and whether the server, client or model caused the failure. A competitor's own comparison [credits MCPJam with cross-client runs](https://www.braintrust.dev/articles/best-mcp-testing-tools-agent-evals-2026) and says it lacks live production scoring. MCP Apps testing is not uncontested: [sunpeak](https://sunpeak.ai/blogs/e2e-testing-mcp-apps/)† offers it.

**Demand is thin.** A keyword filter over 195 feature requests from 69 accounts matched 10 (an internal Enzo query with no shareable link). On reading, none asked to grade agents against the customer's own business rules. Call searches found one clear ask, from LSEG, and it was to [bring their own evaluators and see the reasoning](https://notes.granola.ai/d/not_UxzIs0tIyUw6VR). They [expect to build the scoring logic themselves](https://notes.granola.ai/d/not_gQBUkyVuQPng0j). The search was incomplete, so this is a floor. No evidence of willingness to pay was found. Trust is the stronger signal: on 11 December the team discussed [removing the "Finding" field](https://notes.granola.ai/d/not_ewwyrvy1b0v0d2) because judge output was unreliable.

**What to build first.** Extend blind human review to rubric checks and custom judges, and add a quoted explanation when a rubric check fails. Then label about 200 trials and compare Jev, Gemini Decision 2 and Haiku 5.5 with people and with an "always pass" baseline. At 80% agreement, 200 labels give a range of about 74% to 85%. Show the result to LSEG and two other accounts, and ask for a paid pilot before raising the 10-question limit.

## Factual corrections

| In the proposal | Correction |
|---|---|
| Jev docs at jevtypesafeai.com | Use [docs.typesafe.ai](https://docs.typesafe.ai). The cited site is an [unaffiliated reseller](https://www.jevtypesafeai.com/docs) charging about 2.9 times TypeSafe's price. No malice was found, but do not send it keys or customer data |
| 1,000 questions in one pass | Confirmed as a ceiling, shared with a 262,144-token window. No independent test of hundreds of questions in one call was found |
| "System 1 models" | TypeSafe's term is ["System One"](https://docs.typesafe.ai/concepts/system-one). "Decision models" is the common name |
| Probabilities show how sure the model is | Only roughly. When Gemini Decision 2 averaged 86% confidence it was right [75% of the time](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index). Google tells users to calibrate thresholds on their own data |
| Bullish shows developers start from capabilities | It is one account. The contact called the approach manual, used it because [real users were hard to reach](https://notes.granola.ai/d/not_rn8db8z1xtewv5), rated it below real-user prompts, and showed interest in personas |
| Every developer must create a persona and goal | Overstated. The brief also offers fixed test cases, and the [15 December draft](https://app.kestral.ai/workspace/yhNILB2/documents/1qLa6b6W) adds a Coverage entry and runs without personas. It is designed and awaiting approval, not shipped |
| MCDA covers scoring one proposal | It compares options. See the HM Treasury guidance above |

## Decisions needed from you

1. Approve calibration of rubric checks and custom judges as the first investment.
2. Approve or decline the 4 to 15 January experiment, including four hours from each founder.
3. Name one owner for the eight criteria.
4. Decide whether internal specs may go to Gemini under its current gateway terms. If not, use synthetic specs for that arm.

*This report contains internal information, and the inspector repository is public. Do not commit this file.*
