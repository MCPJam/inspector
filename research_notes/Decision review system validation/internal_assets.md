# Internal assets audit: what MCPJam already has that a decision-review system would reuse, duplicate or conflict with

As of 2026-12-15. Read-only audit. "Verified" below means I read the named source; "Inferred" means my conclusion. Code was read at fixed refs, not from working files: inspector `origin/main` 03af31f22d (Dec 15), backend `origin/main` 53ac93cf63 (Dec 15). The local backend `main` branch is stale (Oct 21), so backend paths must be opened with `git show origin/main:<path>`. Backend paths below are relative to `/Users/prathmesh/mcpjam-backend`; inspector paths are relative to `/Users/prathmesh/inspector`. Kestral, Granola, Enzo and Attio counts come from capped searches and are floors unless stated.

## 1. How are decision models used in the code today, and is Gemini Decision supported?

### Takeaway

MCPJam already runs Jev in production paths for typed yes/no, choice and score questions, with a Microsoft Decision-1 backup, an LLM fallback, org-key handling and a tested list of what evidence each use sends. Customers can already write their own decision questions. Gemini Decision is not in either repo. No tool compares decision-model answers with human answers: people can calibrate only the goal-completion judge, and "backtest" in the product means draft rubric versus stored judge verdict. All items here are verified by reading code unless marked.

### Cited Findings

**The shared decision layer**
- `askTyped` is the one entry point; three consumers are documented, all in a primary role: session theme classification, customer-written session questions, and eval rubric checks — [docs/typed-decisions.md](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md)
- A grep of `convex/` confirms exactly those three callers, all through `runTypedDecision`, which calls `askTyped` — [convex/lib/typedDecisionMeter.ts:146](/Users/prathmesh/mcpjam-backend/convex/lib/typedDecisionMeter.ts), [rubricCheckPass.ts:184](/Users/prathmesh/mcpjam-backend/convex/lib/rubricChecks/rubricCheckPass.ts), [sessionClassifierPass.ts:159](/Users/prathmesh/mcpjam-backend/convex/lib/usageInsights/sessionClassifierPass.ts), [sessionQuestionPass.ts:61](/Users/prathmesh/mcpjam-backend/convex/lib/usageInsights/sessionQuestionPass.ts)
- Order of models: Jev, then Microsoft Decision-1 if Jev fails or its breaker is open, then the consumer's own LLM fallback. Each answer records who decided — [docs/typed-decisions.md](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md)
- Model ids: `typesafe-ai/jev`, pinned on the wire to `typesafe-ai/jev-1.14.0`, and `microsoft/microsoft-decision-1`. Both are listed at $0.042 per million input tokens with free output. Calls go to Vercel AI Gateway's evaluation-model endpoint — [convex/lib/jevGatewayClient.ts](/Users/prathmesh/mcpjam-backend/convex/lib/jevGatewayClient.ts)
- The version is pinned because the Gateway lists that version as zero-retention and no-training at every provider — [convex/lib/jevGatewayClient.ts](/Users/prathmesh/mcpjam-backend/convex/lib/jevGatewayClient.ts)
- Question types: boolean, choice (1 to 255 options), score (2 to 10 levels). Answers carry a value and probabilities, with no rationale text — [convex/lib/typedDecisionTypes.ts](/Users/prathmesh/mcpjam-backend/convex/lib/typedDecisionTypes.ts)
- Limits: about 60k estimated tokens per request and about 30k for the longest question; 5 s default timeout; no client retries; breaker opens after 5 failures — [docs/typed-decisions.md](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md)
- The doc says not to use it for approvals, permissions or security decisions. It treats confidence as a heuristic, says thresholds do not transfer across question types, and records that live checks had Jev and the LLM fallback giving different answers, so consumers need representative calibration — [docs/typed-decisions.md](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md)
- Organizations on their own keys never use Jev. Their path is OpenAI's Decisions API through the AI SDK, else their default model — [docs/typed-decisions.md](/Users/prathmesh/mcpjam-backend/docs/typed-decisions.md), [convex/lib/aiOrgModels.ts](/Users/prathmesh/mcpjam-backend/convex/lib/aiOrgModels.ts)
- Gemini Decision: no match in either repo for any spelling searched. Only Jev, Decision-1 and OpenAI's Decisions API are wired — [git grep on both refs; convex/lib/jevGatewayClient.ts](/Users/prathmesh/mcpjam-backend/convex/lib/jevGatewayClient.ts)
- A test finds every `askTyped`/`runTypedDecision` call site and requires each to declare its decision, role (shadow or primary) and evidence sent. The file names TypeSafe AI as the vendor behind Jev, says credential redaction is not general PII removal, and notes session insights has no customer-facing disclosure before a run — [convex/lib/typedDecisionSubprocessors.ts](/Users/prathmesh/mcpjam-backend/convex/lib/typedDecisionSubprocessors.ts), [tests/convex/typedDecisionSubprocessors.test.ts](/Users/prathmesh/mcpjam-backend/tests/convex/typedDecisionSubprocessors.test.ts)

**Customer-authored trace grading that already exists**
- Rubric checks: customer-written choice, score or yes/no questions with a pass line, up to 10 questions, 2 to 20 options, 2 to 10 levels, 1,000-character instructions. Always advisory and paid by MCPJam — [convex/lib/judgeConfig.ts](/Users/prathmesh/mcpjam-backend/convex/lib/judgeConfig.ts)
- All of a trial's questions go in one request, with a 2.5 s Jev timeout and a 30 s fallback; failures are stored as skipped — [convex/lib/rubricChecks/rubricCheckPass.ts](/Users/prathmesh/mcpjam-backend/convex/lib/rubricChecks/rubricCheckPass.ts)
- Custom judges: up to 5, each a 4,000-character prompt, pass/fail or score with a threshold, returning a written reason. Advisory, with a $5 cap per job — [convex/lib/customJudges/customJudgeConfig.ts](/Users/prathmesh/mcpjam-backend/convex/lib/customJudges/customJudgeConfig.ts)
- The inspector names Jev as the hosted rubric-check model, and the evaluator library (reusable evaluators) sits behind the `evaluator-library` flag; code evaluators have their own flag — [mcpjam-inspector/shared/hosted-criterion-id.ts:43](/Users/prathmesh/inspector/mcpjam-inspector/shared/hosted-criterion-id.ts), [mcpjam-inspector/shared/client-feature-flags.ts:23,33](/Users/prathmesh/inspector/mcpjam-inspector/shared/client-feature-flags.ts)

**Closest precedent for "grade against an outside framework"**
- Directory readiness asks four fixed policy questions (cross-tool direction, fair play, secret seeking, annotation matches behaviour). Rules pick candidates, a model returns one verdict from an allowed list plus the supporting quote, and "unsure" is an allowed answer — [sdk/src/directory-readiness/decisions/catalog.ts](/Users/prathmesh/inspector/sdk/src/directory-readiness/decisions/catalog.ts), [convex/lib/readinessDecisionCatalog.ts](/Users/prathmesh/mcpjam-backend/convex/lib/readinessDecisionCatalog.ts), [convex/directoryReadinessDecisions.ts](/Users/prathmesh/mcpjam-backend/convex/directoryReadinessDecisions.ts)
- Despite the name, this pass uses an ordinary LLM (`openai/gpt-5.4-mini`) with structured output, not Jev. It sends one question per call because batching would expose one candidate's text to every other verdict — [convex/lib/readinessObservationPrompt.ts:49](/Users/prathmesh/mcpjam-backend/convex/lib/readinessObservationPrompt.ts), [convex/directoryReadinessDecisions.ts](/Users/prathmesh/mcpjam-backend/convex/directoryReadinessDecisions.ts)

**Human review and backtesting: four separate mechanisms**
- Blind human review: a reviewer labels a trial pass, partial or fail; only blind labels count; old labels are superseded, not edited; the result gates nothing. It covers the goal-completion judge only and refuses rubric checks as not yet available — [convex/evalJudgeReviews.ts](/Users/prathmesh/mcpjam-backend/convex/evalJudgeReviews.ts), [client/src/components/evals/trial-judge-review.tsx](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/trial-judge-review.tsx)
- Agreement report: agreement rate, Wilson 95% lower bound and Cohen's kappa. Editing the rubric or judge template retires earlier labels. Reported, never enforced — [convex/lib/judgeGate.ts](/Users/prathmesh/mcpjam-backend/convex/lib/judgeGate.ts)
- Rubric-draft backtest: re-grades a finished run with a draft rubric and shows flips against the stored judge verdict. It does not compare with human labels — [convex/goalCompletion.ts](/Users/prathmesh/mcpjam-backend/convex/goalCompletion.ts), [judge-backtest-panel.tsx](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/judge-backtest-panel.tsx). A second version does the same for deterministic assertions — [server/services/evals/assertion-backtest.ts](/Users/prathmesh/inspector/mcpjam-inspector/server/services/evals/assertion-backtest.ts)
- Offline scripts: `judgeCalibrate.ts` re-judges a fixed corpus and reports verdict flips, as the gate for changing the judge template. `rubricChecksReplay.ts` compares Jev with the goal judge and declines to call that agreement accuracy — [scripts/judgeCalibrate.ts](/Users/prathmesh/mcpjam-backend/scripts/judgeCalibrate.ts), [scripts/rubricChecksReplay.ts](/Users/prathmesh/mcpjam-backend/scripts/rubricChecksReplay.ts)

### Inferences

- Reusable for an internal pilot: the gateway client, the typed question shapes, the Wilson/kappa maths, the blind-label rules and the corpus-replay pattern. The eval UI is bound to eval trials, so it would not take a spec as input without new work.
- 150 to 300 questions is 15 to 30 times the 10-question authoring limit. The limit is product policy, not a Jev limit, so an internal script could exceed it by batching; the 60k-token request cap still applies.
- A decision model alone cannot explain a score, so the proposal's reasoning-model step is needed, not optional.
- Adding Gemini Decision means a new provider path, pricing entry, retention check and subprocessor review. Jev costs none of that. Even at 60k tokens per request, one Jev request costs about $0.0025 at the listed price (60k x $0.042 / 1M), so price is not a reason to switch.

### Gaps

- Whether Vercel AI Gateway offers Gemini Decision 2, and its price and terms, is a web question outside this audit.
- No measured human-versus-Jev accuracy was found in either repo. Production volumes and fallback rates were not queried.
- Flag rollout for `evaluator-library` was not checked in PostHog.

## 2. Which proposed checks already exist as AI or deterministic review gates?

### Takeaway

Spec, plan and PR review are already heavily gated, including a fresh adversarial agent review of plans with recorded findings. What no gate does is score whether a spec is a good product bet against named frameworks, or check after launch whether the bet paid off. Those two are the non-duplicate part of the proposal.

### Cited Findings

**Specs and plans**
- The engineering skill sizes work S/M/L. Large work needs a PRD, a PRD review, design exploration and a launch plan. Two explicit human approvals (spec, then plan) are recorded with version, approver and source, and must not be inferred from an agent review — [backend .agents/skills/engineering/SKILL.md](/Users/prathmesh/mcpjam-backend/.agents/skills/engineering/SKILL.md) and `references/templates.md` beside it
- The same skill requires a fresh adversarial reviewer on the plan, asking whether the design serves the outcome, which assumptions need challenging and what can be simplified, with a disposition for each finding. It also calls for a question-by-question "grilling" of open decisions and a dated industry comparison — [backend .agents/skills/engineering/SKILL.md](/Users/prathmesh/mcpjam-backend/.agents/skills/engineering/SKILL.md)
- This is happening in practice: KES-1276 records three agent reviews with severity counts (BLOCK, CONCERNS, BLOCK), and every finding has a disposition — [Kestral KES-1276 agent context](https://app.kestral.ai/workspace/yhNILB2/documents/1mDsPkTX)

**Customer calls and feature requests**
- `feedback-to-features` already triages calls, Slack and Granola into candidates, checks the product and Kestral for existing work, and scores who asked, pain, fit, cost and reversibility. Verdicts are already exists, quick win, build, park or decline. It has its own evals and writes nothing outward without a yes — [backend .agents/skills/feedback-to-features/SKILL.md](/Users/prathmesh/mcpjam-backend/.agents/skills/feedback-to-features/SKILL.md)

**Pull requests**
- The PR template asks for the Kestral task, spec, plan, a persona user story, 3 to 7 acceptance criteria, deleted and reused code, a production signal and an automated-decision (GDPR Art. 22) section. A check comments when links are blank but does not block — [.github/pull_request_template.md](/Users/prathmesh/inspector/.github/pull_request_template.md), [.github/workflows/pr-links.yml](/Users/prathmesh/inspector/.github/workflows/pr-links.yml)
- UI Copy Review is the same shape as the proposal: Haiku classifies, Sonnet rewrites only flagged strings, and a human waiver label overrides. Script and rubric run from the base branch so a PR cannot change its own grader — [scripts/slop/copy-review.mjs](/Users/prathmesh/inspector/scripts/slop/copy-review.mjs), [.github/workflows/ui-copy-review.yml](/Users/prathmesh/inspector/.github/workflows/ui-copy-review.yml)
- The adversarial PR review runs after CI and quality checks with three personas (saboteur, new hire, security auditor) and returns BLOCK, CONCERNS or CLEAN. Findings are sorted into autofix, suggest or discuss. It covers code risk, not product merit, and is switched by a repo variable or label — [scripts/slop/adversarial-review.md](/Users/prathmesh/inspector/scripts/slop/adversarial-review.md), [.github/workflows/adversarial-review.yml](/Users/prathmesh/inspector/.github/workflows/adversarial-review.yml)
- Deterministic gates include the slop ratchet and PR size in both repos — [.github/workflows](/Users/prathmesh/inspector/.github/workflows), [backend .github/workflows](/Users/prathmesh/mcpjam-backend/.github/workflows)
- CodeRabbit has no tracked config in the inspector repo. There is only an untracked local workflow file — [.github/workflows/coderabbit-major-findings.yml (untracked)](/Users/prathmesh/inspector/.github/workflows/coderabbit-major-findings.yml)

### Inferences

- Grading PRs would be the most duplicative part of the pilot. Grading specs on product merit would be the least.
- The smallest version is one more reference file and reviewer pass inside the existing engineering skill, next to the adversarial plan review, rather than a separate system.
- The local session's skill listing already includes framework skills for jobs-to-be-done, continuous discovery, lean analytics, good strategy, blue ocean and monetizing innovation. These could seed the five pilot frameworks; I did not read them, so their fitness as a question bank is unverified.

### Gaps

- The current value of the `REVIEW_PIPELINE` variable is not confirmed; the query returned nothing, which may mean unset or no access.
- CodeRabbit may be configured in its own app; not checked.
- Backend workflow names were listed but their contents were not read.
- No measurement was found of how often adversarial spec findings were right or useful.

## 3. Which past decisions bear on this?

### Takeaway

Four recorded positions matter most: AI steps default to the Claude API, new checks start advisory, enterprise revenue is the company gate, and evaluators grade one eval iteration. Two earlier automations that read across company sources exist but are switched off.

### Cited Findings

- Anti-slop plan: trade velocity for quality through Q1 2027, with 30/20/10% capacity set aside and tools capped at about $1,350 a month. It records a preference that any AI step default to the Claude API, and advisory or shadow runs before anything is required — [memory: anti-slop-plan.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/anti-slop-plan.md), [anti-slop-layer-1-2-rollout.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/anti-slop-layer-1-2-rollout.md)
- Evaluator library: evaluators grade one iteration; slices 1 to 4 are built; known gaps include conditional gating and learning from human overrides — [memory: evaluator-library-design.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/evaluator-library-design.md)
- CEO daily brief: the `ceo-brief-refresh` task read Slack, Kestral, Gmail, Granola, Attio, Stripe and Sentry. It is disabled, last run 2026-12-05. `use-case-tracker-weekly-sync` is also disabled, last run 2026-12-07 (verified with the scheduled-task list) — [memory: ceo-health-dashboard.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/ceo-health-dashboard.md)
- PostHog to Devin triage: an n8n workflow runs every 15 minutes with a Haiku classifier, takes only a paying flag from Attio and redacts customer names. Kestral's MCP sign-in would not connect from n8n on Oct 12 — [memory: posthog-devin-triage-n8n.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/posthog-devin-triage-n8n.md)
- Series A premise: six-figure enterprise revenue unlocks the round — [memory: series-a-q1-2027-enterprise-revenue-gate.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/series-a-q1-2027-enterprise-revenue-gate.md)
- SOC 2 runs through Oneleet with Type I targeted for Nov 2026 — [memory: oneleet-soc2-platform.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/oneleet-soc2-platform.md). The Dec 14 kickoff says Type 1 is now certified, with GDPR, ISO 27001 and SOC 2 Type 2 in progress — [Granola, Dec 14](https://notes.granola.ai/d/not_81fkdm6we2j8zu)
- Specs are stored in Kestral as interactive HTML — [memory: specs-in-kestral-html.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/specs-in-kestral-html.md)
- An MCP server scorecard with weighted categories was designed in July 2026, an earlier multi-criteria grading design — [memory: mcp-server-scorecard-design.md](/Users/prathmesh/.claude/projects/-Users-prathmesh-inspector/memory/mcp-server-scorecard-design.md)

### Inferences

- Choosing Gemini Decision conflicts with the Claude-API default. Jev is also not Claude, but already has production use and a data-handling review path, so it needs a smaller exception.
- Feeding Granola, Attio and Slack to a new vendor needs a subprocessor and data-inventory check. One paying enterprise customer must not be named or looked up in Attio by automations (project memory), so company-knowledge retrieval needs an exclusion before it runs, not redaction afterwards.
- Two disabled cross-source automations are a warning about upkeep. Ask why they were turned off before building a third.

### Gaps

- The reason both scheduled tasks are off is not recorded where I looked.
- Memory notes can lag reality; the SOC 2 note already did.

## 4. Is the pilot feasible with what is in Kestral?

### Takeaway

Fifteen to 20 past specs with a known decision or build outcome look available. Specs with a known product outcome were not found. That gap changes what the benchmark can prove: agreement with past approvals and review findings, not whether the system predicts good bets. No spec-ready trigger was found, so a scheduled check is the likely route.

### Cited Findings

- Volume: searching product specs for Nov 30 to Dec 6 hit the 50-result cap, covering about 38 tasks, with about 15 titles marked approved. Dec 7 to 15 also hit the cap, with about 23 spec documents across about 20 tasks. Many are successive versions of one spec. Specs go back to at least Oct 18 — Kestral `find_documents`, workspace [yhNILB2](https://app.kestral.ai/workspace/yhNILB2)
- Decision records exist: a search for approval records returned 15 documents. KES-1068 records approver, time, exact versions, choices made, what is not approved, and follow-ups — [KES-1068 approval record](https://app.kestral.ai/workspace/yhNILB2/documents/1g76BZ3w)
- In that record, nine tasks' specs were approved in one message, and about 23 open choices were settled at the spec's own recommended default — [KES-1068 approval record](https://app.kestral.ai/workspace/yhNILB2/documents/1g76BZ3w)
- KES-1276 has a decision table with alternatives and reasons, approvals, and dispositioned review findings. Its recorded outcome is merged and QA'd but not yet in production, with no user or business result — [KES-1276 agent context](https://app.kestral.ai/workspace/yhNILB2/documents/1mDsPkTX)
- A search for post-launch outcome reviews returned zero documents. A search for "outcome" returned 19, almost all infrastructure evidence by title — Kestral `find_documents`, workspace [yhNILB2](https://app.kestral.ai/workspace/yhNILB2)
- Triggers: no saved automation was visible to this identity. Documented types are scheduled or manual commands, feedback pipelines, Gmail triggers, Slack polls and connector integrations. I found no document, status or webhook trigger; a project activity feed can be read — Kestral `search_operations` and `query_automations`, workspace [yhNILB2](https://app.kestral.ai/workspace/yhNILB2)

### Inferences

- Past approval is a weak label. Batch approvals at recommended defaults would teach a grader to agree with the spec's author.
- A better ready-made benchmark is the set of dispositioned agent-review findings: did the new system catch the real blockers without adding noise? This measures review quality, not product judgment.
- For product merit, founders would need to label 15 to 20 specs blind, before seeing any score. For outcome, someone must join specs to PostHog usage by hand. Neither is in the proposal's four-week outline as given to me.
- Documents sampled ran roughly 5k to 22k tokens. One spec fits a Jev request; a spec plus broad company context may not.
- At about 20 distinct spec tasks in nine days, 50 criteria each produces about 1,000 scores. Founders need exceptions only, not full scorecards.

### Gaps

- Exact spec counts per week are unknown because search caps at 50 and returns versions.
- I read two decision records, not 15 to 20. The claim that enough exist with build outcomes is inferred from titles and those two.
- Whether an admin can see Kestral automations that I could not, or whether Kestral offers webhooks outside the MCP tools, is unknown.

## 5. Are the Bullish evidence and the personas claim accurate?

### Takeaway

The Bullish citation is substantively accurate but is one account describing a fallback it has doubts about. It should not be used as evidence that developers prefer this to personas. The claim that every developer must create a persona and a goal overstates the redesign brief, and the Dec 15 product decisions already include both a capability-driven and a goal-driven way in.

### Cited Findings

- Supports the claim: on Dec 8 the Bullish contact described tools built one-to-one with API endpoints. Claude reads the endpoint and front-end code to learn real behaviour, builds the tool, finds suitable accounts and proposes eval cases, including working backwards from an endpoint's payload to a prompt — [Granola, Bullish call, Dec 8](https://notes.granola.ai/d/not_rn8db8z1xtewv5)
- Limits on the claim, from the same call: user-study transcripts are also an input; a person checks answers in the web UI; cases are single-turn regression tests; the contact called it manual, used because real users were hard to reach, and lower quality than real-user prompts; they showed interest in personas and Swarms — [Granola, Bullish call, Dec 8](https://notes.granola.ai/d/not_rn8db8z1xtewv5)
- Other starting points exist: one customer clustered 60 days of real prompts into suites — [Granola](https://notes.granola.ai/d/not_3a3cch12eo1jna); a former HubSpot engineer stressed covering every tool — [Granola](https://notes.granola.ai/d/not_whbffdewktyoxu)
- The redesign brief recommends simulated users first, and offers fixed test cases for people who already have prompts or a dataset. So personas are the default path, not the only one — [/Users/prathmesh/agntcon-talk/evals-11-star/01-brief_claude.md](/Users/prathmesh/agntcon-talk/evals-11-star/01-brief_claude.md)
- The newer KES-1387 product decisions (draft v0.15, Dec 15) say to start in Coverage or a benchmark. Coverage compares the product, API and MCP tools. Existing cases can run without a journey, and direct tool checks, widget checks and SDK tests can run without personas — [KES-1387 product decisions](https://app.kestral.ai/workspace/yhNILB2/documents/1qLa6b6W)
- The same draft keeps custom judges advisory and limits a proposed simulation judge to labelling until it agrees with about 50 hand-reviewed conversations — [KES-1387 product decisions](https://app.kestral.ai/workspace/yhNILB2/documents/1qLa6b6W)
- On Dec 13 the founders agreed on the persona direction. Vignesh asked to validate with real users first, pointing to 660+ recorded conversations — [Granola, founders' Jam, Dec 13](https://notes.granola.ai/d/not_edxato11oslebw)

### Inferences

- If the proposal was written from the brief, its critique is out of date against v0.15. "Add a capability-driven entry" is now a proposal to finish Coverage, not a new idea.
- The "about 50 hand-reviewed conversations" rule is a ready precedent for the pilot: label only until agreement is shown.

### Gaps

- KES-1387 is a draft needing approval, so both entry points are designed, not shipped. Its engineering decisions document was not read — [KES-1387 engineering decisions](https://app.kestral.ai/workspace/yhNILB2/documents/1qLVXzaQ)
- Which file is the official brief is unclear: `01-brief.md` is identical to the `_gemini` version, and the `_claude` version differs.

## 6. Do customers ask to grade agents against their own policies or business rules?

### Takeaway

Demand is thin but real. I found one clear, direct ask for customer-owned evaluators tied to business logic (LSEG, two calls), and it is for plugging in their own evaluators and seeing the judge's reasoning, not for MCPJam to grade against hundreds of supplied rules. About eight other accounts are adjacent. The basic capability already ships, so this is a packaging, trust and explanation question before it is a build question.

### Cited Findings

**Feature-request data (Enzo)**
- The saved feature-request query returned 195 requests across 69 accounts. A keyword filter for policy, business rules, custom judges, rubrics, compliance, guardrails and grading matched 10. On reading them, none asks to grade an agent against the customer's own business rules — Enzo `run_saved_query feature_requests`, read 2026-12-15 (no shareable link)
- LSEG has 8 rows there and none is about custom evaluators, so its ask below appears only in call transcripts. Bullish has 9, none about business-rule grading; the nearest is using its own inference for the judge — Enzo `run_saved_query feature_requests`, read 2026-12-15

**Direct ask**
- LSEG, Sep 24: asked to bring their own evaluators, said anything touching business logic needs their own, and wanted to see the reasoning that led to a judgment. Someone on the call also asked for evidence of how good MCPJam's evaluators are and suggested backtesting — [Granola, LSEG, Sep 24](https://notes.granola.ai/d/not_UxzIs0tIyUw6VR)
- LSEG, Sep 1: scoring touches their business logic and they expect to always build that part themselves, but would use a platform that streamlines the process — [Granola, LSEG, Sep 1](https://notes.granola.ai/d/not_gQBUkyVuQPng0j)
- In the Sep 24 call the customer side described evaluators as a commodity, and Prathmesh answered that custom evaluators are supported while cross-client testing is the value — [Granola, LSEG, Sep 24](https://notes.granola.ai/d/not_UxzIs0tIyUw6VR)

**Adjacent, not the same ask**
- One account built personas-as-judges with several models in-house — [Granola](https://notes.granola.ai/d/not_18iuje5jwe3k4q)
- One wants servers tested automatically against a marketplace's published rules, which is third-party policy — [Granola](https://notes.granola.ai/d/not_9sb54ihqvirdi7)
- One wants safety and permission confirmations tested as evals — [Granola](https://notes.granola.ai/d/not_ifank954r9mwt2)
- One answers governance and compliance questionnaires and said real access-control tests would help as evidence for those — [Granola, Oct 12](https://notes.granola.ai/d/not_3skxms649lxxbl)
- Others discussed LLM judges or rubrics in general: a five-criterion rubric in their own framework — [Granola](https://notes.granola.ai/d/not_whbffdewktyoxu); judge-only evals with interest in deterministic checks — [Granola](https://notes.granola.ai/d/not_j1tmseozfmxvs9); weighing an in-house judge — [Granola](https://notes.granola.ai/d/not_07vkpibreg82b8); adding a judge at Prathmesh's suggestion — [Granola](https://notes.granola.ai/d/not_3a3cch12eo1jna)

**Usage and trust**
- Prathmesh said on Dec 14 that over half of new evals last month used decision models as judges. This is a spoken figure I did not check against data — [Granola, Dec 14](https://notes.granola.ai/d/not_1266rvcciyhhqc)
- On Dec 11 the team discussed pulling the "Finding" field from the UI because LLM judge output was unreliable, and holding off on evals for an account until it was fixed. The same call reported that a machine judge combined with human ranking found meaningful differences — [Granola, Dec 11](https://notes.granola.ai/d/not_ewwyrvy1b0v0d2)

### Inferences

- The strongest customer signal is "show me why, and prove the judge is right." Rubric checks fail both today: no rationale and no human calibration. Custom judges return a reason but also have no human calibration.
- Extending blind review to rubric checks and custom judges fits this evidence better than adding more criteria.
- LSEG expects to own its scoring logic, so it is weak evidence for MCPJam-run policy grading.

### Gaps

- Granola searches covered roughly June or August to December with more pages available, so "one direct ask" is a floor across what I searched, not a count of all calls.
- Attio: a semantic search returned 16 notes (about 11 distinct). I opened three; none contained this ask. They covered observability and auth needs, an account with its own eval platform that did not want a pitch, and search-ranking work. The rest were not opened, so Attio gives no demand count.
- One result concerned the customer that automations must not look up. I did not open it.
- No willingness-to-pay evidence for this feature was found.

## 7. What are the Q4 2026 and Q1 2027 priorities, and what would a four-week project displace?

### Takeaway

The timing is poor for a four-week build. This week is a pause on net-new features, the team just lost an engineer, and enterprise revenue and retention are the stated focus. A small version inside the existing spec review could fit; a separate system would compete with committed work.

### Cited Findings

- Dec 14 to 18 is Quality Week, with net-new launches paused. The same kickoff named lack of focus as a problem, reported 12 paid customers lost since Nov 1 with about 40 left, and blamed bugs and poor value discovery — [Granola, sprint kickoff, Dec 14](https://notes.granola.ai/d/not_81fkdm6we2j8zu)
- Dec 13 first priority: directory readiness, self-hosted deployment for Bullish, the evaluator library launch, CanIuse.dev, the server map and account reports. The evals redesign is second priority — [Granola, founders' Jam, Dec 13](https://notes.granola.ai/d/not_edxato11oslebw)
- Nov 30 plan: raise in March or April 2027, about $360K ARR from five enterprise contracts, about $75K committed, burn about $150K a month, runway to July 2027 — [Granola, priorities weekly, Nov 30](https://notes.granola.ai/d/not_0eg6q4cajux8uh)
- Conflict: later December calls give $500K ARR by the end of Q1 2027. I saw these only as search previews — [Granola, Dec 8](https://notes.granola.ai/d/not_kt51ly7so7slxz), [Granola, Dec 11](https://notes.granola.ai/d/not_vmf5mw6jmqbma2)
- About 15 accounts need reports, and a report had turned one cold account into a serious evaluation — [Granola, enterprise check-in, Dec 9](https://notes.granola.ai/d/not_47qofk12j8742t)
- An engineer's last day was Dec 8. Their parting feedback: planning felt too rigid, review speed was the biggest blocker, and splitting focus was a concern. They also said custom internal tooling will matter more over time but is not a deep priority now — [Granola, Dec 8](https://notes.granola.ai/d/not_tmx2mop12rcuxc)
- About 3% of playground users go on to evals, as stated on a Dec 3 call — [Granola, Dec 3](https://notes.granola.ai/d/not_m03jbccwokhcql)

### Inferences

- Starting now, four weeks runs through the holidays to mid-January. It would compete with the evaluator library launch, account reports, the Bullish deployment, the evals redesign, the departed engineer's handoff and the LSEG pilot window.
- Another review layer goes against direct feedback that review speed was the main blocker, unless it replaces a step.
- The overlap worth paying for is calibration of rubric checks and custom judges. It helps the evaluator library launch, answers the judge-trust problem, and gives an internal pilot its measuring tool.
- A lower-cost test is a one-off script over 15 to 20 past specs, using Jev plus Claude for investigation, with blind founder labels, before any Kestral integration. Founder labelling time is the real constraint.

### Gaps

- No written Q1 2027 roadmap or capacity plan turned up in Kestral; two searches returned nothing. Priorities here come from meetings.
- Current headcount and per-person allocation were not verified.
- The churn, ARR and conversion figures are as spoken in meetings and were not checked against Stripe, Attio or PostHog.
