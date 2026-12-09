# Executive JTBD: Engineering, Product, Marketing

Synthesized from `normalized_JTBD_evidence_ledger.md` (427 normalized claims across three source reports, research cutoff August 2026).

**How to read this.** Each persona gets a one-liner, a job statement that never names a product, the three job dimensions, and the four forces. Switching happens only when Push + Pull beats Anxiety + Habit, so the right-hand forces are where most of the unclaimed positioning work sits.

---

## The shared job

> **"Help me prove my function can move faster because of AI without becoming less trustworthy."**

The object of trust differs by persona: code and systems for engineering, decisions and customer outcomes for product, brand and growth for marketing. What each protects while accelerating is the real differentiator: engineering protects reliability, product protects judgment, marketing protects differentiation.

| | Engineering | Product | Marketing |
|---|---|---|---|
| **Surface job** | AI coding | Roadmap management | AI content generation |
| **Actual job** | Safe leverage | Decision leverage | Differentiated growth under abundance |
| **Existential threat** | Blamed for AI spend with no ROI | Becoming a feature factory, or superfluous | Shortest tenure in the C-suite |
| **Shared trigger** | A status-threatening board or exec moment |||
| **Shared alternative** | Gut feel and legacy measurement that collapses under CFO scrutiny |||

---

## Engineering leader

**One-liner:** *Turn AI speed into leverage you can defend, without gambling reliability or your technical credibility.*

**Job statement:** When AI has changed how my team builds software and leadership expects more output without proportional headcount, I want to see and improve the whole path from idea to reliable production, so I can answer "how much faster are we?" with evidence instead of vibes.

### Three dimensions

- **Functional.** Prove AI's real impact with defensible numbers. Raise throughput across the whole lifecycle (review, test, QA, debugging), not code volume. Hold the production quality bar. Keep token spend explainable.
- **Emotional.** Control without stagnation. Feel prepared rather than exposed in the room. The specific fear is learning too late that nominal productivity created quality debt.
- **Social.** Be accountable "like any other department." Keep hands-on credibility with engineers while showing the CEO leverage. The job in their words: *my engineers need to believe I understand the technology I am asking them to adopt, while my CEO needs evidence I am converting it into leverage.*

### Four forces

| Toward change | Against change |
|---|---|
| **Push.** The CEO/board asks for AI timelines and ROI. DX's longitudinal study of 400 companies found AI usage up ~65% while median PR throughput rose 7.76%. Token bills climbing. Roughly two-thirds of the ~20 engineering leaders Orosz interviewed were on their way out, the leading cause "unrealistic expectations, including about AI." | **Anxiety.** Metrics get gamed and drive the wrong behavior. Engineers read it as surveillance. Another dashboard that shows activity rose but not whether architecture is decaying or reviews are overloaded. Measurement becomes its own overhead. |
| **Pull.** A defensible executive narrative: how we perform, whether AI is helping, what we do next. One view that ties cycle time, review burden, quality, adoption, and business delivery together. | **Habit.** Manual Jira exports, custom Grafana/ELK dashboards, spreadsheets, hiring a TPM to track it by hand, vanity metrics (PR count, lines of code), 1:1 vibes and ad-hoc retros. |

**Non-obvious competition:** the executive dashboard itself, a TPM hire, and passive observation with no measurement at all.

**Triggers:** quarterly review or board meeting on headcount cost; a visible quality incident or delayed launch; rising token bills and peer CTO conversations; review and testing becoming the new bottleneck; a founder shipping a 60,000-line AI PR; post-layoff reorg.

### Evidence anchors

- Laura Tacho, CTO, DX: *"Your board wants the numbers, your CEO is asking you for timelines, and your engineers just want tools that work and don't feel gimmicky."* (vendor source)
- Rob Zuber, CTO, CircleCI: *"I'm building more. I have more throughput, but am I delivering more customer value?"* (vendor source)
- Farhan Thawar, VP Engineering, Shopify: *"I'm seeing a concerning trend in talking to CTOs and CEOs about the cost of tokens."*
- Keith Ballinger, Google VP/GM, former GitHub SVP Engineering: *"Leaders need to use the software that their teams create."*
- Craig Federighi, Apple: *"This work [on Siri] needed more time to reach our high-quality bar."*

### Lines that work

- Name the push: "Your board read that 90% of code is AI-written. Your throughput moved 8%."
- State the pull: "Walk into the quarterly with three answers: how we perform, what AI changed, what happens next."
- Kill the anxiety: "No per-developer leaderboards. Team-level signal only, and your engineers can see exactly what it measures."

---

## Product leader

**One-liner:** *Get from noisy signals to a confident decision as fast as engineering now ships, so you are the source of clarity instead of the documentation layer.*

**Job statement:** When engineering can build almost as fast as we can think and every stakeholder arrives with an AI feature already decided, I want to shorten the loop from evidence to decision to testable experience, so I am trusted for judgment rather than for producing documents.

### Three dimensions

- **Functional.** Find the right problems, not ship the wrong ones faster. Win alignment when an entire industry backs the stakeholder's hunch. Move up from process work to strategy and taste. Own business impact like a GM. Control AI economics without blocking useful adoption.
- **Emotional.** Decisive without reckless. Prepared for high-stakes conversations. The specific fear is being commoditized: AI has collapsed the "process" and "knowledge" legs of the PM confidence stool.
- **Social.** Be the person who brings information, not opinions. A builder and clarifier, not a documentation layer. High-agency without becoming the single point of failure the product cannot run without.

### Four forces

| Toward change | Against change |
|---|---|
| **Push.** Build cost collapsed, so judgment is now the visible bottleneck (Ng). Process value is being automated away (Clowes). Every exec arrives with a solution instead of a problem. AI spend erupting through decentralized usage. Users and teams complaining about the release treadmill. | **Anxiety.** Becoming a feature factory that ships the wrong stuff faster. An agreeable tool that confirms the view you already had. Prototypes getting read as commitments. Being cast as the executive who blocks innovation. |
| **Pull.** Working prototypes at high fidelity replacing static artifacts. A thinking partner that pressure-tests an idea and invites pushback before the difficult meeting. Usage governance with ROI visibility instead of a blunt spending cap. | **Habit.** PRDs and Figma mockups, Jira boards, static quarterly planning decks, Notion feedback dossiers, manual backlog scrubbing, and the meeting where it gets negotiated anyway. |

**Non-obvious competition:** meetings, gut instinct, executive heroics, research too slow to matter, and customers left to self-educate on X and release notes.

**Triggers:** an exec arrives with a solution, not a problem; engineering cycle time compresses and exposes slow research; a launch where teams disagree on what "done" means; runaway AI spend and a finance ROI request; complaints about feature overload; taking a Head of Product role at a company with no product process.

### Evidence anchors

- Teresa Torres: *"We are reverting back to a feature factory... all we are doing is shipping the wrong stuff faster."*
- Teresa Torres: *"In a normal opinion battle, a stakeholder has a hunch. In the AI moment, they have an entire industry backing up that hunch."*
- Shaun Clowes, CPO, Confluent: *"One of the other legs of the product management confidence stool is process value... And you're seeing that collapse too."*
- Dianne Penn, Anthropic: *"How do I actually go a bit deeper faster, build trust faster, be more direct?"*
- Gerrit Kazmaier, Workday: *"It's not just Figma anymore or a [Product Requirements Document]."*
- Angela Jiang, Anthropic: *"What you don't want to do is stop AI usage. That's kind of the wrong move."*
- Cat Wu, Anthropic: *"There's more we can do to help people feel less like they're on this ever increasingly fast treadmill."*

### Lines that work

- Name the push: "Engineering got 5x faster. Your discovery loop did not."
- State the pull: "Walk in with a working prototype instead of a document nobody read the same way."
- Kill the anxiety: "It argues with you. If it only agrees, it is not doing the job."

---

## Marketing leader

**One-liner:** *Turn what you know about customers into demand you can defend in a board deck, in a market where content is free and discovery runs through LLMs.*

**Job statement:** When AI makes content abundant and buyers get answers from LLMs, communities, and creators instead of search, I want to convert our customer knowledge and point of view into differentiated, measurable demand, so I am read as a growth system rather than a cost center, and mine is not the only head that turns when pipeline misses.

### Three dimensions

- **Functional.** Generate pipeline and revenue, not vanity leads. Build attribution the board will actually trust. Speak ROI and CAC to defend budget. Win visibility in AI answer engines as organic search erodes. Rebuild a working function after headcount cuts.
- **Emotional.** Be a revenue driver, not a lead-volume vending machine. Stop being the default scapegoat. Feel proud the work is distinctive rather than uneasy about flooding the market with interchangeable material.
- **Social.** CRO-peer status, not a service desk or creative shop. A trusted expert people can bring a question to. A bold business builder, not the person who manages the advertising calendar.

### Four forces

| Toward change | Against change |
|---|---|
| **Push.** S&P 500 CMO tenure is 4.1 years, the shortest seat at the table, and 31% of the Fortune 500 now run without a traditional CMO. Budgets sit at 7.8% of revenue, 18% below four years ago, with 56% saying they lack the budget for their 2026 strategy. Multi-touch attribution signal has degraded to an estimated 30-60% of its 2020 level. 37% report competitors are cited more often than their brand in AI search. And there is the moment when pipeline drops and every head in the room turns. | **Anxiety.** Telling the CEO "more content, cheaper" positions the function as the next thing to automate. Blandness and sameness at scale. A new measurement model that still will not survive CFO scrutiny. Being invisible or misrepresented in AI answers with no way to fix it. |
| **Pull.** Unified attribution and board-ready reporting that redistributes accountability across the full funnel instead of parking it on marketing. A shared context library so humans and AI systems work from the same brand, persona, and customer knowledge. High-authority owned content, podcasts, communities, and Reddit as machine-mediated discovery, not just brand spend. | **Habit.** MQL targets and purchased lead lists, last-click, two attribution tools that disagree, agency retainers, campaign-by-campaign execution, brand guidelines in one place and personas in another and call transcripts inside the sales stack, and traditional SEO. |

**Non-obvious competition:** buying a lead list and reporting the number, doing nothing about AI-search visibility, the sales team's own version of the attribution story, and the AI assistant that answers the buyer's underlying question before your brand ever appears.

**Triggers:** board-report prep; a pipeline miss with the blame landing by default; a first-CMO hire after a funding round or a move upmarket; organic traffic decline; a CEO asking for more after a headcount reduction.

### Evidence anchors

- Kyle Coleman, CMO, Copy.ai: *"I could go buy a lead list of 10,000 leads and then go to the Caribbean. Is that what you want me to do?"*
- Anonymous Head of Marketing: *"I don't believe in the way we're measuring marketing or how we're presenting it. And I'm not sure anyone else does either."* (anonymous source)
- MarketingHQ, first-person: *"Pipeline is down 30% quarter over quarter. Then every head in the room turned toward me... The part that still bothers me isn't that it happened. It's that I accepted it."*
- Sarah Scharf, CMO, Vanta: *"We want to be seen as trusted experts, someone you can come to with a question."*
- Alanna Gregory, CMO, Fora: *"Completely unafraid to take big, bold bets."*
- Krithika Shankarraman, former OpenAI VP Marketing: *"Taste is going to become a distinguishing factor in the age of AI."*

### Lines that work

- Name the push: "Pipeline missed. Every head turned to you. Nothing in your deck could redirect it."
- State the pull: "One number the CFO accepts, and a funnel view that shows where it actually broke."
- Kill the anxiety: "This is not more content. It is the reason a model cites you instead of your competitor."

---

## What this means if you are selling

| Persona | Lead with | Trigger to catch | Threshold that changes the pitch |
|---|---|---|---|
| **Engineering** | Defensible AI-ROI measurement in CEO and board language, not developer-only metrics | The quarterly where they must answer "how much faster are we with AI?" | If they already run an exec reporting framework such as DX Core 4, shift from measurement to workflow optimization and token-cost control |
| **Product** | Protecting judgment and discovery rigor, and showing your work to stakeholders | A stakeholder-driven AI feature push | If they have abandoned continuous discovery, sell the discovery system. If they already have it, sell speed with confidence and boardroom impact storytelling |
| **Marketing** | Revenue attribution and board-ready reporting that redirects accountability to the full funnel | Board-report prep and the post-miss blame moment | If they still present last-click and MQLs, sell the measurement model. If attribution is already unified, sell AI-search visibility |

**Cross-cutting.** Frame every offering as *"helps you keep control in the room where you are judged."* Reducing the risk of being blindsided in a board or exec meeting is the highest-leverage message across all three, because that moment recurs as the top trigger for every persona.

---

## Diagnostic: 7/10

| Check | Status |
|---|---|
| Job stated in one sentence without naming a product | Pass |
| All four forces mapped | Pass |
| Emotional and social dimensions evidenced | Pass |
| Non-obvious competition identified, including non-consumption | Pass |
| Little Hire tracked separately from Big Hire | **Fail.** The ledger has no usage or retention data, only purchase-intent signals |
| Team can explain how each feature serves the job | **Fail.** Not yet mapped to a product surface |
| Customers interviewed on their purchase timeline | **Fail.** All evidence is secondary: podcasts, conference talks, published interviews |

**To reach 10/10:** run timeline interviews with 10 or more leaders who recently bought or abandoned a tool in this space, then split first-use from repeat-use metrics so acquisition problems are distinguishable from retention problems.

## Caveats carried from the ledger

- Two engineering quotes (Tacho/DX, Zuber/CircleCI) come from vendors that sell productivity-measurement tooling, so there is a commercial interest in the "measure AI ROI" framing. The Shopify example provides a non-vendor balance.
- The most candid quotes (the "AI psychosis" CTO, the "I don't believe in the way we're measuring marketing" Head of Marketing) are anonymous or pseudonymous in their sources.
- Conference-summary items (ProductCon "prove impact in the boardroom," HubSpot's Bodnar on AI visibility) are paraphrases of secondary write-ups and should be verified before verbatim use.
- Statistics on CMO tenure, AI productivity gains, budgets, and attribution decay come from vendor and analyst reports (Gartner, Forrester, DX, Spencer Stuart) and reflect their methodologies.
- Evidence prioritized English-language US B2B SaaS sources. Jobs may differ by geography, in B2C, and by company stage.
