# JTBD Review: Engineering, Product, and Marketing Leaders (2026)

Source: `normalized_JTBD_evidence_ledger.md`. 427 normalized claims (215 atomic JTBD-table claims, 212 narrative) drawn from three reports: Claude (119), Gemini (122), GPT (186). Every claim ID below is traceable to that ledger.

---

## 1. The meta-job

> **"Help me prove that my function can move faster because of AI without becoming less trustworthy."** (C0325)

The object of trust differs by persona:

| Persona | Accelerating | Protecting (C0426) |
|---|---|---|
| Engineering | Code generation across the SDLC | Reliability and technical integrity |
| Product | Build cycles and prototyping | Judgment and customer value |
| Marketing | Content production | Differentiation and trust |

Two cross-persona claims carry the emotional and social spine:

- Emotional: *"I want to feel in control and ahead of the risk, not blamed after the fact."* (C0223)
- Social: *"I need to be seen as a business/revenue driver, not a cost center or order-taker."* (C0224)

The shared trigger is a boardroom or exec-meeting moment (C0218). Across all three personas the dominant competitive alternative is still doing nothing, gut feel, or legacy measurement that collapses under CFO scrutiny (C0219, C0238).

---

## 2. Persona one-liners

| Persona | The one-liner | What they fire |
|---|---|---|
| **Engineering leader** | "Show me the speed is real and that it did not quietly become debt." | Throughput dashboards that count activity but cannot see architectural decay (C0348, C0014) |
| **Product leader** | "Get me from noisy signal to a decision I can defend, as fast as engineering can now build." | The PRD and the static artifact as primary output (C0179, C0363) |
| **Marketing leader** | "Show me our point of view is still distinct, and still findable, now that content is free." | The MQL target and the last-click report (C0054, C0059) |

---

## 3. The three jobs

### Engineering leader

**Job statement (C0421):** *"When AI is changing how my team builds software and leadership expects more output without proportionally more headcount, help me see and improve the entire path from idea to reliable production, so I can move faster without gambling our quality or my technical credibility."*

| Dimension | Job | Evidence |
|---|---|---|
| Functional | Turn AI-assisted engineering into sustained, measurable delivery leverage across the SDLC while preserving reliability, architecture quality, and organizational capability | C0327, C0006, C0156 |
| Emotional | Control without stagnation. Do not become the executive who holds back a fast-moving org, and do not let acceleration create a quality or trust disaster | C0332, C0333, C0012 |
| Social | *"I need my engineers to believe I understand the technology I am asking them to adopt, while my CEO needs evidence that I am converting it into leverage."* | C0337, C0153, C0008 |

The functional job's sharpest supporting number: AI usage rose roughly 65% while median PR throughput rose 7.76%, with most organizations landing in a 5 to 15% range (C0226). 92.6% of developers use an AI coding assistant monthly and roughly 27% of production code is AI-written, "yet productivity gains haven't budged past 10%" (C0227). That is the disappointment gap the leader has to manage upward.

### Product leader

**Job statement (C0422):** *"When engineering can build almost as fast as we can think, help me get from noisy customer signals to a high-confidence decision and testable experience faster, so I can be the person who creates clarity and trust rather than the bottleneck generating documents and meetings."*

| Dimension | Job | Evidence |
|---|---|---|
| Functional | Increase the speed and quality of product decisions, customer learning, and alignment at least as fast as engineering has increased the speed of implementation | C0356, C0366, C0026 |
| Emotional | Feel decisive without becoming reckless. Feel prepared, direct, and able to build trust quickly under high stakes | C0358, C0172, C0027 |
| Social | Be seen as the source of judgment, clarity, customer empathy, and decision speed, not as the person who manufactures PRDs | C0363, C0028, C0178 |

Build cost used to be the limit on product ambition. AI compressed build cycles enough that product judgment is now the bottleneck (C0353, C0321). C0037 names the fear underneath it, that the "process" leg of the PM confidence stool has collapsed because LLMs and agents can execute it.

### Marketing leader

**Job statement (C0423):** *"When AI makes content abundant and buyer discovery is fragmenting across LLMs, communities, creators, and traditional channels, help me turn our customer knowledge and brand point of view into differentiated, measurable demand, so my CEO sees marketing as a growth system rather than a content factory."*

| Dimension | Job | Evidence |
|---|---|---|
| Functional | Build differentiated trust and demand while redesigning the marketing system so people, data, brand context, channels, and measurement work together, and so the company stays discoverable when buyers ask LLMs instead of search | C0379, C0196, C0051 |
| Emotional | Feel creatively differentiated rather than commoditized by automation. Feel confident the numbers reflect reality | C0386, C0207, C0057 |
| Social | Be seen as running a growth system that converts customer understanding, data, brand, and distribution into business outcomes, not a campaigns-and-media function | C0402, C0053, C0068 |

The job security math sharpens all three (C0229 to C0233): CMO tenure at 4.1 years is the shortest seat in the C-suite against roughly 5 years overall, 31% of Fortune 500 companies now run without a traditional CMO, budgets sit at 7.8% of revenue and 56% say that is not enough to deliver their 2026 strategy, and multi-touch attribution signal has degraded to an estimated 30 to 60% of its 2020 level.

---

## 4. Four Forces

The ledger has no Forces column. Push maps to its `trigger` rows, Pull to `functional_job`, Habit to `competitive_alternative`. **Anxiety had to be reconstructed** from emotional-job rows, because no source report treated fear-of-the-new as a separate dimension. Row 2 of the review scores that gap.

### Engineering leader

| Force | Content |
|---|---|
| **Push** | CEO or board asking how much faster we are with AI (C0005, C0350). Usage up 65%, throughput up 7.76% (C0226). A founder ships a 60,000-line AI pull request "gleaming with joy" (C0025). An outage caused by technical debt (C0080). Review and testing becoming the new bottleneck (C0160). |
| **Pull** | See and improve the whole path from idea to reliable production, in language the exec team accepts (C0421, C0006). A step-change in velocity across coding, review, test, QA, and debugging, not autocomplete (C0339, C0408). |
| **Anxiety** | Rigid surveillance platforms that incentivize metric gaming and trigger unwanted developer behaviors (C0273, C0091). The dashboard that reports rising activity but cannot say whether architecture is degrading or AI changes are creating latent risk (C0348). Runaway token cost (C0016, C0020). Being seen as the "Debbie Downer" blocking founder-shipped AI code (C0023). |
| **Habit** | Gut feel and vanity metrics such as PR count and lines of code (C0004). Manual Jira exports, custom ELK/Grafana dashboards, spreadsheet tracking, or hiring TPMs (C0079, C0099). Qualitative 1:1s, informal team vibes, ad-hoc retrospectives (C0084, C0094). Passive data observation or no measurement at all (C0009). |

### Product leader

| Force | Content |
|---|---|
| **Push** | An exec arrives with a solution, not a problem (C0035). In the AI moment the stakeholder hunch has an entire industry backing it up (C0031). A CEO or VP Sales overrules the roadmap to chase one deal (C0105, C0278). Build cycles compress until decision latency becomes the constraint (C0321, C0377). Taking the fall for slipped sprints driven by engineering under-estimation (C0120, C0279). |
| **Pull** | Reduce latency between idea, evidence, decision, prototype, customer reaction, revised decision (C0366). Present working interactions instead of a mockup or requirements document (C0364, C0176). Get structured pushback before a high-stakes conversation rather than agreement (C0171, C0174). |
| **Anxiety** | Being the executive who blocks innovation while trying to control AI spend, where a blanket cap can stop the very usage producing the return (C0182, C0374). Becoming a single point of failure whose personal presence is required for every decision (C0188, C0376). Being commoditized as the documentation and process layer (C0037, C0038). |
| **Habit** | Figma and PRDs as the incumbent artifacts (C0179). Spreadsheets, slide decks, Notion documents, manual feedback dossiers (C0104). Jira boards, sticky-note walls, static quarterly planning decks (C0114). Meetings, gut instinct, executive heroics, slow research (C0412, C0375). |

### Marketing leader

| Force | Content |
|---|---|
| **Push** | "Pipeline is down 30% quarter over quarter." Then every head in the room turns toward the CMO (C0061, C0065). The CFO asking how many leads (C0055). Organic traffic decline, with 37% of marketers reporting competitors are mentioned more often than their brand in AI search (C0075, C0249). Budget and tenure math (C0230 to C0232). A new CMO mandate after a funding event (C0403). |
| **Pull** | Turn customer knowledge and brand point of view into differentiated, measurable demand (C0423). A centralized context library holding brand messaging, personas, and sales-call material so both teams and AI systems operate from shared context (C0385, C0394). High-authority owned content and channels that surface in LLM answers (C0382, C0398). |
| **Anxiety** | If "more content more cheaply" becomes the story told to the CEO, marketing positions its own function as a cost center ripe for further automation (C0401). Flooding the market with interchangeable machine-generated material (C0207). Presenting fiction in board packs (C0058). Becoming bland, fear-based, or overly corporate while chasing credibility (C0197). |
| **Habit** | Last-click attribution, or two attribution tools that disagree (C0059). Buying lead lists and chasing MQL targets (C0054). Vanity KPIs such as traffic and CPL in board decks (C0069). Agency retainers and manual multi-touch attribution spreadsheets (C0129). Brand guidelines in one place, personas in another, transcripts inside the sales stack, research in decks, institutional knowledge in employees' heads (C0394). |

**Force balance.** Push is overwhelming and well evidenced in all three personas. Habit is unusually well mapped, non-obvious alternatives included. Pull is credible. Anxiety is thin, and every anxiety the ledger does record is about status: being seen as the blocker (C0023, C0182), being seen as a single point of failure (C0188), being seen as running a cost center ripe for automation (C0401). None of them is about whether the tool performs. All of them surfaced incidentally inside emotional-job rows, because no source report asked about anxiety directly.

---

## 5. Review

**Score: 5 / 10**, in the 5 to 6 band. The job is named, the competition is well mapped, and four of seven diagnostic rows fail.

| # | Diagnostic question | Verdict | Why |
|---|---|---|---|
| 1 | Job stated in one sentence without naming your product? | **Pass** | C0421 to C0423 are clean job statements. No product or category named. |
| 2 | All four forces mapped? | **Fail** | Push, Pull, and Habit are structurally present as `trigger`, `functional_job`, `competitive_alternative`. Anxiety has no column and had to be reconstructed from emotional-job rows. |
| 3 | Emotional and social dimensions known? | **Pass, with a flag** | Named for every bundle. But see the evidence math below. |
| 4 | Non-obvious competitors identified? | **Pass** | The strongest part of the ledger. Meetings, gut instinct, executive heroics (C0412), quitting or a career break (C0024), hiring TPMs (C0099), the executive dashboard itself (C0348), customers self-educating on X and in communities (C0194). Non-consumption is explicit (C0219, C0074, C0009). |
| 5 | Little Hire tracked separately from Big Hire? | **Fail** | Zero Little Hire evidence in 427 claims. The one explicit switching story (Nvidia moving off internal and other external AI tools, C0159, C0408) is a Big Hire. The nearest Little Hire signal is Shopify's "We don't have a quota, but it's a cool proxy for value" (C0016), where usage is read as value. |
| 6 | Each feature explained against the job? | **Fail** | Out of scope for the source reports. C0242 to C0250 give go-to-market recommendations by persona, but nothing maps a capability to a job dimension. |
| 7 | Purchase-timeline interviews run? | **Fail** | No first-party interviews at all. The corpus is podcasts, conference talks, newsletters, LinkedIn and X posts, and analyst reports. Nobody reconstructed a first-thought-to-usage timeline with a real buyer. |

**Depth points:** +1 job statements avoid any product name. +1 competition includes non-consumption. **0** for all three dimensions evidenced. The numbers below are why the third point is withheld.

### The evidence math behind row 3

| Cut | Count | Share |
|---|---:|---:|
| Total claims | 427 | 100% |
| Grade A (named quote or near-direct support) | 36 | 8% |
| `direct_or_near_direct` | 43 | 10% |
| `dimension_is_inferred` flag | 86 | |
| `support_is_contextual_or_inferred` flag | 86 | |
| `synthesis_not_primary_evidence` flag | 41 | |

**All 36 grade-A claims are `functional_job`. Not one emotional or social claim anywhere in the ledger reaches grade A.** Of 129 emotional and social claims, 88 are grade B, 15 are C, and 22 are D. 86 of them carry `dimension_is_inferred`, meaning the emotional or social job was read off a quote that was actually about the functional job.

The ledger is honest about this. Its own normalization rule says a quote attached to a bundled row does not automatically count as direct support for every dimension. The consequence is that **the emotional and social jobs in this research are hypotheses presented in the shape of findings.** Three independent reports converged on them, which counts for something. Convergence across three desk-research reports is still not primary evidence.

A further 23 claims rest on anonymous or community sources, 15 come from commercial vendors with a stake in the framing (C0253 flags that two engineering quotes come from vendors selling productivity-measurement tooling), and 11 are paraphrases of secondary write-ups rather than verbatim quotes (C0256).

### What moves the score

| Fix | Rows it clears | Effort |
|---|---|---|
| Run 10 or more switching interviews reconstructing first thought to usage, and ask directly about feelings and social context | 7, 3, and the withheld depth point | Highest cost, highest payoff. Clears three of five failures. |
| Add an Anxiety column and probe it as status anxiety: "what would adopting this make you look like?" | 2 | Cheap. Can be folded into the same interviews. |
| Split acquisition from repeated use. Ask what made them keep using it in month three | 5 | Cheap once interviews are running. |
| Map each capability to a named job dimension before it ships | 6 | Internal, no research needed. |

Rows 2, 5, and 7 plus the withheld depth point are worth four points between them. One interview round reaches all four.

---

## 6. Where the three reports disagree

The ledger preserves rather than reconciles, so the divergences stay visible.

**Engineering is two different personas depending on the report.** Claude and GPT describe a leader whose entire world is AI adoption, token cost, and the throughput-versus-value gap. Gemini describes a leader doing legacy monolith modernization, platform engineering, DevEx frameworks, and TPM-driven cross-team tracking (C0076, C0081, C0086, C0096), with AI barely present. Both are recognizable. They are not the same buyer, and no claim in the ledger reconciles them.

**Marketing splits the same way.** Gemini's marketing leader runs classic demand gen: CAC payback, ABM, SQL acceptance criteria, field events, segment-tiered GTM (C0126 to C0145). GPT's marketing leader is fighting content abundance and LLM discoverability (C0196 to C0210). Claude's sits between them on attribution and blame.

**Evidence character differs sharply by report.** GPT carries 68 grade-D claims out of 186, mostly narrative synthesis, and its citations use non-portable `turn...` references that do not survive outside the original session. Gemini carries 47 grade-D out of 122 with numbered citations and no verbatim emotional or social quotes. Claude has the highest density of named verbatim quotes but also the most flags at 55, driven by vendor sources and anonymous venting.

**One date anomaly survives into the ledger.** The GPT report states a research cutoff of August 23, 2026, while normalization ran on August 22, 2026.

---

## 7. Fewer unpleasant surprises

Across every persona, the recurring trigger is a public, status-threatening moment in a room where the leader is judged (C0225, C0237). C0250 draws the conclusion:

> Frame every offering as "helps you keep control in the room where you're judged."

C0416 puts the same thing in customer language. The emotional value of an executive solution is fewer unpleasant surprises. Engineering fears learning too late that nominal productivity created quality debt. Product fears learning too late that rapid shipping solved the wrong problem. Marketing fears learning too late that enormous activity produced neither distinctiveness nor discoverability.

C0416 is grade B. C0417 and C0418 are grade D. The most quotable line in the ledger is also one of its least evidenced.
