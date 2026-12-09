# Prior art and market: AI review of specs and decisions, and company-specific scoring of agent traces

Research date: 15 December 2026. Evidence labels used below:
- **[Primary]** = I read the original page, paper or source file.
- **[Snippet]** = I only saw it through a search-result summary; check before quoting.
- **[Vendor]** = the claim comes from a company with something to sell.

## Which products review PRDs, specs or designs, or surface contradictions with customer evidence?

### Takeaway
Drafting specs from customer evidence is a crowded, cheap category. Checking a spec against written principles also exists, free, in spec-driven development tools. I found no established product that continuously checks product or company decisions against customer evidence and past decisions and flags contradictions; the nearest examples are a hackathon project and persona-style Claude skills with no published outcome data.

### Cited Findings

**PRD writing and feedback tools (evidence in, draft out)**
- ChatPRD: Free (3 chats), Pro $15/month, Teams $29/seat/month, Enterprise by quote. Pro and Teams include "document scorecards", saved project knowledge, and MCP connectors. The pricing page does not explain how scorecards work, or claim contradiction checks. [Primary, Vendor, read Dec 2026] — [ChatPRD pricing](https://www.chatprd.ai/pricing)
- A vendor guide updated 11 Dec 2026 compares Enterpret, Productboard, ChatPRD, BuildBetter, Dovetail and Productlane for evidence-grounded PRDs. None is described as critiquing a PRD or flagging contradicting evidence. Enterpret wrote it and ranks itself first. [Primary, Vendor] — [Enterpret guide](https://www.enterpret.com/guides/the-6-best-ai-tools-for-writing-a-prd-grounded-in-customer-evidence-in-2026-fgpsr)
- Productboard Spark generates specs from strategy docs, personas and feedback already in Productboard, and was in public beta from October 2025. [Snippet, Vendor] — [Productboard Spark](https://www.productboard.com/product/spark/), [launch post](https://www.productboard.com/blog/introducing-spark-ai-product-management-agent/)
- Spark pricing is reported inconsistently. One third-party roundup gives $15 to $19 per maker per month; another says Spark is now included in every Productboard plan. Treat as unverified. [Snippet] — [Rework roundup](https://resources.rework.com/ja/tools/ai-tools/best-ai-tools-for-product-managers-2026)

**Persona-style PRD reviewers (closest to "automatic decision review", all do-it-yourself)**
- Hustle Badger teaches a roughly one-hour Claude Code "PRD reviewer". Inputs: the document, a reviewer-persona file, and a context file with company, product, team and OKR information. Output: scores out of 10 on five criteria (clarity, specificity, strategic connection, feasibility, completeness), a one-line verdict, the top three fixes, and a rewrite of the weakest section. It publishes no usage or outcome data. Updated 9 Dec 2026. [Primary] — [Hustle Badger](https://www.hustlebadger.com/what-do-product-teams-do/project-prd-reviewer/)
- Public skill registries carry several free equivalents, including a seven-persona "PRD Review Panel" with an executive persona that checks strategic alignment. These are listings with no results data. [Snippet] — [MCP Market](https://mcpmarket.com/tools/skills/prd-review-panel), [Tessl registry](https://tessl.io/registry/skills/github/ddehart/claude-code-plugins/prd-evaluation)

**Spec-driven development tools (most mature principle checking)**
- GitHub Spec Kit's `analyze` command is the clearest precedent for "bring your own principles". It reads a project "constitution", extracts MUST/SHOULD statements, and compares the spec, plan and tasks against them. It is strictly read-only. Any conflict with a constitution MUST is automatically CRITICAL. Output is a table (ID, category, severity, location, summary, recommendation) capped at 50 findings. Free and open source. [Primary source file, read Dec 2026] — [Spec Kit analyze.md](https://raw.githubusercontent.com/github/spec-kit/main/templates/commands/analyze.md)
- AWS Kiro added Requirements Analysis in IDE 0.12 (about May 2026). It translates requirements to formal logic and uses a solver to find contradictions, ambiguities and gaps, then asks the author a two-option question about intent. [Snippet, Vendor] — [Kiro changelog](https://kiro.dev/changelog/ide/0-12/), [Kiro blog](https://kiro.dev/blog/faster-smarter-specs/)
- AWS reports that about 60% of draft requirements across 35 internal Kiro projects needed refinement. This is AWS's own figure, reported in trade press and not independently checked. [Snippet, Vendor] — [The Letter Two](https://thelettertwo.com/2026/05/12/aws-kiro-neurosymbolic-ai-reliable-coding/), [The New Stack](https://thenewstack.io/kiro-requirements-analysis-automated-reasoning/)
- Independent criticism: Birgitta Böckeler (Thoughtworks, 15 Oct 2025) found Spec Kit's output verbose and tedious to review, saw Kiro turn a small bug into 4 user stories with 16 acceptance criteria, and frequently saw agents fail to follow all instructions despite the checklists. This predates the 2026 versions. [Primary, Independent] — [martinfowler.com](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html)

**Contradiction detection, company brain, decision intelligence**
- Slack Compass is an open-source Slack agent for forgotten decisions and cross-team contradictions, built for a hackathon (the Slack Agent Builder Challenge). It matches the idea closely but is not a company or product with users. [Snippet] — [GitHub](https://github.com/nag-gude/slack-compass)
- Unblocked reconciles conflicting code, PR, Slack and doc context for engineering answers. It resolves conflicts for question answering rather than reviewing decisions. [Snippet, Vendor] — [Unblocked](https://getunblocked.com/blog/conflicting-context-tools/)
- "Context graph" (stored decision traces: inputs, policies, exceptions, approvers, rationale) is a funded thesis from Foundation Capital, December 2025. — [Foundation Capital](https://foundationcapital.com/ideas/context-graphs-one-month-in). Interloom reportedly raised a $16.5M seed in March 2026 for this in regulated industries. [Snippet; the source I have is a secondary explainer] — [Atlan explainer](https://atlan.com/know/what-is-a-context-graph/)
- Cloverpop (decision intelligence) structures and logs enterprise decisions with AI assistants. Pricing is by quote, and Gartner Peer Insights shows 23 reviews averaging 4.7. It targets large-enterprise commercial decisions, not product specs. [Snippet] — [Cloverpop](https://www.cloverpop.com/decision-platform), [Gartner reviews](https://www.gartner.com/reviews/vendor/cloverpop)
- General workplace agents can be prompted to do this. Notion Custom Agents are reported at $10 per 1,000 credits since 4 May 2026. Glean publishes no price. I found no documented spec-versus-strategy review feature for Notion, Rovo or Glean. [Snippet] — [credit pricing overview](https://heimin.app/en/blog/credit-metered-ai-pricing-pm-tools), [Glean alternatives](https://resources.rework.com/tools/productivity/best-glean-alternatives)

### Inferences
- For internal use, build rather than buy. The building blocks (an agent, a principles file, a severity table) are free, and no vendor product found does the customer-evidence-contradiction part.
- The lack of an established product is ambiguous. It may be an open gap, or a sign that buyers treat it as a prompt rather than a product. Nothing found settles which.
- Spec Kit's design choices are worth copying: read-only, MUST versus SHOULD, capped findings, a location for every finding.

### Gaps
- No verified information on spec review in Linear, Dovetail, Figma AI critique, or meeting-note tools. I did not search Figma, Linear or meeting-note tools specifically.
- No independent quality test of any PRD reviewer was found.
- Notion, Rovo and Glean were covered by one search only, so a missed feature is possible.

## What do published accounts of internal AI review of specs, design docs, RFCs or strategy show?

### Takeaway
Cloudflare is the only named company I found with concrete numbers, and it reviews engineering designs against governed engineering standards, not product strategy. It does not report false positives or whether authors acted on spec findings. I found no published account of AI review of strategy or company decisions with results.

### Cited Findings

**Cloudflare, "How Cloudflare enforces engineering standards using AI", 4 Aug 2026 [Primary, self-reported]**
- Volume: since the beginning of May 2026, almost 600 unique open specs reviewed, with over 3,200 review invocations including reruns (roughly 5 runs per spec). — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Inputs: the "Codex", 60+ RFCs using MUST and SHOULD, each domain with a named owner. An extraction agent turns statements into structured JSON with stable identifiers; the reviewer sees only the sections relevant to specs. — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Output: findings with severity, plus general quality advice, on a dashboard linked from a note on the spec. Severity split: 65% major, 29% minor, 6% critical. — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Staged enforcement: an approved RFC produces non-blocking findings; only "enforced" RFCs can block, and only on MUST statements. The post describes blocking for code review, not for specs. — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Changed along the way: extraction moved from Markdown to JSON to allow filtering, because loading the whole Codex strains context and hurts results. Planned: inline comments on specs and flagging high-impact proposals for human review. — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Code review for comparison: the post's introduction says "nearly a quarter of a million" violations over four months and 16,000 blocked merges; its body says "close to 230,000" since the Codex began and almost 16,000 withheld approvals. The post is internally inconsistent on the total, so cite "roughly 230,000 to 250,000". — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- Not reported: false-positive rate, author acceptance, overrides, or downstream outcome. — [Cloudflare](https://blog.cloudflare.com/engineering-standards-enforcement/)
- A companion post (5 Aug 2026) says a curated, canonical context layer matters more than model choice, and does not mention review of PRDs or product specs. [Primary] — [Cloudflare OS](https://blog.cloudflare.com/how-we-use-ai-with-cloudflare-os/)

**Adjacent evidence on whether people act on AI review comments (code, not specs)**
- Across 22,000+ review comments in 178 repositories and 16 AI review actions, valid human comments were addressed 60% of the time, versus 0.9% to 19.2% for AI comments depending on the tool. Concise comments were addressed more often. Observational; first posted August 2025, revised April 2026. [Snippet of paper, Independent] — [arXiv 2508.18771](https://arxiv.org/abs/2508.18771v1)
- Roblox says acceptance of AI suggestions rose from about 30% to over 60% on a 10,000-PR set after using historical review data. [Snippet, self-reported, January 2026] — [Roblox](https://about.roblox.com/newsroom/2026/01/doubled-ai-code-acceptance-teaching-models-think-like-roblox-engineers)

### Inferences
- The pattern with evidence behind it is: governed written rules with owners, filtered to what is relevant, severity-ranked, advisory first, blocking later and only for MUST rules.
- Being ignored is the main adoption risk. The code-review data suggests low action rates are normal unless the reviewer is tuned on what people accepted or rejected. Transferring this to product specs is an assumption.
- Any pilot should track "share of findings that changed the document", because the best public case does not report it.

### Gaps
- Targeted searches for Uber, Google, Amazon, LinkedIn and Shopify found no published case study of AI review of design docs or PRDs. Absence from search is not proof that none exists.
- I found no public account of an abandoned spec-review system. Failures are probably under-reported.

## Which evaluation vendors already offer multi-dimensional, custom-rubric or decision-model scoring of agent traces, and what is missing for MCP?

### Takeaway
Custom rubrics and multi-score trace evaluation are table stakes, and decision models now make many questions per trace nearly free. Google published a worked "encode your business rules" example on 14 December 2026. What remains thin is MCP-specific: behaviour across client hosts, rendered MCP Apps UI, and evidence about whether the server or the agent caused a failure.

### Cited Findings

**Custom rubrics and multi-dimensional trace scoring**
- Independent survey (3 Dec 2026, Sapienza, UC Berkeley, Intesa Sanpaolo, Syllotips) maps 93 public evaluation frameworks. Of the 11 compared in detail, 9 fully support custom rubrics, 9 ship planning metrics, 8 fully score runs they did not start, but only 2 ship enterprise-oriented metrics. The authors also ship their own tool, Syllo-Eval, so they have an interest in the gap. [Primary] — [arXiv 2612.05459](https://arxiv.org/pdf/2612.05459)
- Google (14 Dec 2026) describes tuning agent metrics to a domain: Python checks for exact trace rules, fixed yes/no rubrics, and two-step judges for per-request goals, registered as shared metrics. In a travel-booking example the built-in rater flagged a split-booking business-rule violation in only 1 of 21 gradings, so the team wrote 4 custom checks. Sessions passing all checks rose from 21% (8 of 38) to 72% (28 of 39) after fixes. The authors call the sample small and directional. [Primary, Vendor] — [Google Developers Blog](https://developers.googleblog.com/tuning-evaluation-metrics-to-your-agents-domain/)
- LangSmith supports LLM judge, code, pairwise, decision-model and composite evaluators; composites combine scores by weighted average or sum, for example 70% accuracy, 20% clarity, 10% conciseness. [Primary, Vendor] — [LangSmith docs](https://docs.langchain.com/langsmith/evaluation-types)
- Braintrust supports custom code scorers, LLM judges and classifiers, on spans or whole traces. Pro is $249/month. [Primary, Vendor, 30 Aug 2026] — [Braintrust MCP article](https://www.braintrust.dev/articles/best-mcp-testing-tools-agent-evals-2026), [scorers docs](https://docs.braintrust.dev/guides/scorers)
- Datadog supports custom LLM-judge evaluations with boolean, score, categorical or JSON output, and advises one evaluation goal per judge. [Snippet, Vendor] — [Datadog docs](https://docs.datadoghq.com/llm_observability/investigate/evaluations/llm_as_a_judge_evaluations/)
- AWS Bedrock AgentCore Evaluations has been generally available since 31 March 2026, with built-in and custom judges over OpenTelemetry traces. Its separate Policy product blocks disallowed tool calls at the gateway, with rules written directly or generated from natural language. [Snippet] — [DEV overview](https://dev.to/shubhampalriwala/amazon-bedrock-agentcore-evaluations-what-it-measures-what-it-costs-and-the-alternatives-2026-d91), [AWS governance guide](https://aperion.ai/blog/aws-bedrock-agentcore-governance-guide/)

**Decision models: availability**
- What they are: models that answer typed questions (yes/no, choice, ordinal score) with probabilities in one pass and no generated text. — [arXiv 2611.00505](https://arxiv.org/pdf/2611.00505)
- Gemini Decision 2 (December 2026; news coverage dates it 15 Dec): up to 1,000 independent questions per request, 262,144 input tokens, $0.10 per 1M input tokens, with shared input billed once regardless of question count. Google lists "policy checks across many rules" and scoring against a rubric as recommended uses. [Primary, Vendor] — [Gemini API docs](https://aistudio.google.com/docs/models/gemini-decision-2); release date [Snippet] — [NewsBytes](https://www.newsbytesapp.com/news/science/google-launches-gemini-decision-2-with-faster-ai-decision-making/story)
- Gemini Decision 1 was announced in November 2026 at the same price. [Snippet] — [MarkTechPost, 11 Nov 2026](https://www.marktechpost.com/2026/11/11/google-gemini-decisions-api-gemini-decision-1/)

**Decision models: who has adopted them as evaluators**

| Vendor | Status | Source |
|---|---|---|
| Langfuse | Shipped 22 Sep 2026, Jev only; $0.042 per 1M input tokens; questions run in parallel. Says it gives no written reasoning and does not replace LLM judges | [Changelog](https://langfuse.com/changelog/2026-09-22-jev-as-a-judge) [Primary] |
| LangSmith | In docs, UI only; SDK not supported yet. Supported models not stated | [Docs](https://docs.langchain.com/langsmith/evaluation-types) [Primary] |
| Arize Phoenix | Pull request for Python classification evaluators, following a TypeScript one; merge status not confirmed | [PR 16953](https://github.com/Arize-ai/phoenix/pull/16953) [Snippet] |
| Future AGI | Docs change covers decision models in the evaluator picker | [PR 1147](https://github.com/future-agi/docs/pull/1147) [Snippet] |
| AWS AgentCore | Sample code only | [PR 2164](https://github.com/awslabs/agentcore-samples/pull/2164) [Snippet] |
| Braintrust, Datadog, Galileo | No mention found in the docs or searches checked | Absence of evidence only |

**Decision models: how good they are (independent or semi-independent)**
- A Scale AI author (31 Oct 2026) tested 14 decision models against 4 generative judges on 11 benchmarks. Five of the 14 were statistically indistinguishable from GPT-5.6 without reasoning on all five pairwise and best-of-4 sets. Given a reference answer, eleven reached 90.3% to 93.4% on JudgeBench, level with reasoning judges, at about one-sixteenth of the cost per prompt for Jev. Without a reference, a correctness gap remains (Jev scored 82.3% on JudgeBench). [Primary] — [arXiv 2611.00505](https://arxiv.org/pdf/2611.00505)
- In the same study, splitting a judgment into a checklist helped only the weaker models, and instructions injected into the judged text reversed 16.7% to 49.0% of correct verdicts for nine of the 14 models (Jev 23.3%). Results are single runs on pilot-scale sets. [Primary] — [arXiv 2611.00505](https://arxiv.org/pdf/2611.00505)
- On 5,219 agent traces judged for security risk (28 Sep 2026), Jev averaged F1 of 77.8 versus 74.1 for the best generative judge, with 0.99 s median latency and about $0.0002 per judgment. Each led on two of the four datasets. The authors call it an economical screening signal. [Primary] — [arXiv 2609.34862](https://arxiv.org/pdf/2609.34862)

**Market consolidation in 2026**
- Dynatrace announced its acquisition of Arize on 13 Aug 2026 for $915M and has since completed it. [Snippet of primary] — [Dynatrace IR](https://ir.dynatrace.com/news-events/press-releases/detail/435/dynatrace-to-acquire-ai-observability-leader-arize), [completion post](https://www.dynatrace.com/news/blog/dynatrace-completes-acquisition-of-arize/)
- OpenAI's hosted Evals dashboard grading workflow and hosted graders shut down on 30 Nov 2026. [Primary] — [OpenAI trace grading docs](https://developers.openai.com/api/docs/guides/trace-grading.md), [graders docs](https://developers.openai.com/api/docs/guides/graders.md)
- Patronus retired its LLM evaluation platform and now describes itself as a research lab for training data and simulated environments. [Primary] — [Patronus docs](https://docs.patronus.ai/)
- Galileo is reported to be part of Splunk after Cisco completed its acquisition on 22 May 2026. [Snippet, secondary] — [DEV post](https://dev.to/shubhampalriwala/galileo-ai-alternatives-2026-options-now-that-galileo-is-splunk-agent-observability-ahd)

**What is missing for MCP servers and MCP Apps**
- Braintrust's comparison (30 Aug 2026) is a competitor's view and ranks Braintrust first. It credits MCPJam with cross-client runs (Claude, ChatGPT, Cursor, Copilot, Codex), OAuth conformance, and MCP Apps and ChatGPT apps. It says MCPJam lacks scoring of live production traffic and needs a separate evaluator for final answers and system state. It says Braintrust itself needs a separate inspector for protocol conformance and OAuth debugging. [Primary, Vendor] — [Braintrust](https://www.braintrust.dev/articles/best-mcp-testing-tools-agent-evals-2026)
- In that article MCP Apps are mentioned only for MCPJam and MCP Inspector, and MCP Inspector has no scoring layer. [Primary, Vendor] — [Braintrust](https://www.braintrust.dev/articles/best-mcp-testing-tools-agent-evals-2026)
- sunpeak offers unit, end-to-end, visual regression and multi-model eval testing for MCP Apps, ChatGPT apps and Claude connectors, so MCP Apps testing is not uncontested. [Snippet, Vendor] — [sunpeak](https://sunpeak.ai/blogs/e2e-testing-mcp-apps/)
- Husain and Shankar note a structural problem: when your plugin or MCP server runs inside someone else's client, your logs may show the tool calls but not what the user asked. [Primary, Independent, updated 28 Nov 2026] — [Evals FAQ](https://hamel.dev/blog/posts/evals-faq/)
- Langfuse (10 Dec 2026) lets agents create and test trace evaluation rules through its own MCP server, in beta. That is evaluation controlled through MCP, not evaluation of MCP servers. [Snippet, Vendor] — [Langfuse changelog](https://langfuse.com/changelog/2026-12-10-trace-evaluations-api-mcp)

### Inferences
- **"Bring your own business rules and score traces on many dimensions" is not differentiated on its own.** Most serious frameworks have custom rubrics, Google is teaching the exact workflow, and decision models take the marginal cost of an extra criterion close to zero.
- Because extra criteria are nearly free to run, the scarce parts are choosing the right criteria, proving the grader agrees with people, and having traces nobody else has.
- A defensible version for an MCP evaluation company would be narrower: rules checked on traces from real client hosts, including what the rendered app showed, with failures attributed to server, client or model. No source directly tests demand for this; it is reasoning from the gaps above.
- Consolidation cuts both ways. Displaced OpenAI Evals and Patronus users are looking for tools, while Dynatrace and Cisco/Splunk can bundle evaluation into observability contracts.

### Gaps
- Not checked directly: W&B Weave, Atla, Judgment Labs, Scorecard. One search covering Judgment Labs and Scorecard returned nothing usable.
- Whether Braintrust, Datadog or Galileo support decision models is unknown; their changelogs were not read in full.
- No independent benchmark of MCP evaluation platforms was found.

## What is the buyer demand evidence for company-specific policy or business-rule grading of agents?

### Takeaway
There is good evidence of the problem (agents pass evaluations and then fail customers; judges miss policy violations) and little direct evidence that buyers will pay for business-rule grading as a product. The same research shows the capability is hard: giving a judge the policy document barely helps.

### Cited Findings

**Problem evidence**
- VentureBeat Research (fielded June 2026, published 24 July 2026; 157 respondents on the evaluation survey, organizations of 100+ employees, self-selected): half shipped an agent that passed internal evaluations and then caused a customer-facing failure in the past year, and only 5% fully trust automated evaluations. [Primary, Independent media] — [VentureBeat](https://venturebeat.com/technology/venturebeat-research-where-enterprise-ai-agent-governance-hasnt-caught-up)
- In the same research programme, 57% traced a confident wrong agent answer in the past six months to missing or inconsistent business context. The article does not state this question's base separately; the context-layer survey had 101 respondents. 57% to 68% of enterprises plan to switch or add vendors in each control layer within 12 months. [Primary] — [VentureBeat](https://venturebeat.com/technology/venturebeat-research-where-enterprise-ai-agent-governance-hasnt-caught-up)
- The most-cited evaluation weakness was poor alignment with real-world outcomes, named by 29%. [Snippet; the article URL returned 404 when fetched] — [VentureBeat evaluation gap article](https://venturebeat.com/ai/the-agent-evaluation-gap-enterprise-ai-organizations-have-a-reality-alignment-problem-not-a-coverage-problem-and-most-are-shipping-to-production-anyway)
- 74% of production agents are still evaluated primarily by hand, according to a practitioner study cited in the enterprise trace paper. [Primary for the citation; original study not read] — [arXiv 2612.05459](https://arxiv.org/pdf/2612.05459)

**Revealed interest: companies spending research effort on it**
- Cresta (contact-centre AI) co-authored CompliBench on detecting violations of business guidelines. [Primary] — [arXiv 2604.12312](https://arxiv.org/pdf/2604.12312)
- Amadeus published on policy loopholes in agent evaluation. [Primary] — [arXiv 2609.14400](https://arxiv.org/pdf/2609.14400)
- Intesa Sanpaolo, a bank, co-authored the enterprise trace-evaluation paper, which says frameworks should offer business-oriented metrics and customization through rubrics. [Primary] — [arXiv 2612.05459](https://arxiv.org/pdf/2612.05459)

**The capability is hard**
- tau2-bench study (v2 dated 15 Dec 2026; 2,160 episodes, 120 labelled by two people): on policy compliance, no evaluator beat the trivial rule "always compliant" (0.595 to 0.672 versus 0.688). Adding the full policy document changed the weaker judge little and made the stronger one worse (0.460). Human annotators also agreed least on this axis. The author notes that none of these was a dedicated compliance evaluator and suggests clause-level checks as future work. [Primary, single-author preprint] — [arXiv 2611.14581](https://arxiv.org/pdf/2611.14581)
- In that study a simple rule-based check (was a database write expected, and did one occur) caught 24 of 53 wrong commitments. The four LLM-judge configurations caught 6 to 9. [Primary] — [arXiv 2611.14581](https://arxiv.org/pdf/2611.14581)
- CompliBench: leading LLM judges struggle to detect and localize guideline violations. GPT-5 got 28.44% conversation-level accuracy on Healthcare, versus 65.14% for a small fine-tuned judge. GPT-5 is not the newest model, so the gap may have narrowed. [Primary] — [arXiv 2604.12312](https://arxiv.org/pdf/2604.12312)
- Policies themselves are ambiguous. An audit of two tau2-bench domains found 17 loopholes where the text is silent, ambiguous or contradictory, which makes scores unreliable. 12 of the 17 could be found by reading the policy alone. [Primary] — [arXiv 2609.14400](https://arxiv.org/pdf/2609.14400)

### Inferences
- "Upload your policy and get a score" is likely to disappoint. The approach supported by evidence is to split policy into clauses, check what can be checked in code against tool calls and state, use a judge for the rest, and calibrate on labelled traces.
- Auditing the customer's policy for contradictions before grading is a plausible product step that few vendors appear to emphasize. It is also where the internal "decision review" idea and the customer product overlap.
- Demand should be tested with paying customers, not inferred from these surveys.

### Gaps
- I found no survey, deal data or pricing evidence specific to business-rule grading.
- I found no G2 or Hacker News evidence on this question; neither was searched specifically.

## What does practitioner guidance say about rubric libraries: how many criteria, and how are they chosen?

### Takeaway
Credible guidance agrees on error analysis first, then a small number of specific pass/fail checks, each judged separately. No authoritative source gives a number for how many criteria mature teams run, so any figure such as "50 dimensions" or "5 dimensions" lacks published support.

### Cited Findings
- Husain and Shankar (FAQ published 18 Sep 2026, updated 28 Nov 2026) call error analysis "the most important activity in evals". They say generic evaluations "waste time and create false confidence" when used as quality measures. [Primary, Independent; both teach paid courses on this] — [Evals FAQ](https://hamel.dev/blog/posts/evals-faq/)
- They warn against framework-first work: writing a rubric before reviewing examples can get in the way, because reviewers overlook problems outside it. Rubric items should come from what the traces show. [Primary] — [Evals FAQ](https://hamel.dev/blog/posts/evals-faq/)
- Their working quantities: start with about 100 diverse traces and annotate at least the first 30 yourself; label 100 to 200 examples per failure mode for an LLM judge; use one judge per failure type; use binary labels; build expensive evaluators only for problems you will iterate on repeatedly. [Primary] — [Evals FAQ](https://hamel.dev/blog/posts/evals-faq/)
- They say evaluators that always pass can be retired or run less often unless the error is high-stakes, so a library should shrink as well as grow. [Primary] — [Evals FAQ](https://hamel.dev/blog/posts/evals-faq/)
- Anthropic (9 Jan 2026): "20-50 simple tasks drawn from real failures is a great start." Grade each dimension with an isolated LLM judge rather than one judge for all, calibrate against human experts, and read transcripts. No recommended number of graders. [Primary] — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- OpenAI's best-practices page recommends task-specific evals, pairwise or pass/fail judging for reliability, and human calibration, and lists overly generic metrics as an anti-pattern. [Primary] — [OpenAI](https://developers.openai.com/api/docs/guides/evaluation-best-practices)
- Google's December 2026 worked example ended with 4 checks for one booking flow: 2 in Python, and 2 judges holding 2 and 3 yes/no rubrics. It kept the generic rater running because that caught a skipped confirmation the custom checks missed. [Primary, Vendor] — [Google Developers Blog](https://developers.googleblog.com/tuning-evaluation-metrics-to-your-agents-domain/)
- Packing criteria into one LLM judge call hurts on agent traces. RuVerBench (EMNLP 2026; 2,458 instances) found that with four or five rubrics per call, every tested model lost score on agentic coding, often by double digits. The effect was small and mixed for deep research. [Primary] — [arXiv 2606.29920](https://arxiv.org/pdf/2606.29920)

### Inferences
- A starter set of about 3 to 8 checks per workflow fits Google's example and the labelling cost above. This range is my judgment, not a published benchmark. At 100 to 200 labels per LLM-judged failure mode, 20 calibrated judges would need 2,000 to 4,000 labels.
- There is a real tension. Decision models make 1,000 questions per trace technically cheap, while validation cost still grows with each criterion. A sensible split is many cheap questions used for exploration and triage, and only a few validated ones used as gates or headline scores.
- The batching result was measured on generative judges. Decision models answer questions separately over shared input, so it may not apply to them; I found no test of this.
- For a product, "here are the criteria your own traces suggest, with agreement against your labels" matches expert guidance better than a large pre-built dimension library.

### Gaps
- No named company has published how many evaluators it runs in production, as far as I could find. One search aimed at DoorDash, Intercom, Airbnb, Ramp and Klarna returned only academic papers.
- I found no controlled comparison of error-analysis-first and framework-first approaches. The consensus rests on practitioner experience.
