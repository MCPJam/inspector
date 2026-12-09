# MCPJam Procurement Questionnaire — Filled Draft

**For:** Kem Ozbek (Asana Procurement) and John Baldo (Asana, requester of record)
**Prepared by:** MCPJam, 19 Aug 2026
**Direction of the deal:** Asana, Inc. is the **buyer**. MCPJam Inc. is the **vendor**. This form is Asana's internal intake form; John Baldo submits it as the internal requester, and the answers below are MCPJam's supplied inputs so John does not have to chase us for any of them.

> **Assumptions used where the answer wasn't settled.** Flagged inline as **[ASSUMPTION]** — confirm or correct before submission. Anything MCPJam cannot verify is marked **[TO CONFIRM]** rather than guessed.

---

## Part 1 — Form-ready answers

### Vendor Name
**MCPJam Inc.** (DBA "MCPJam") — **[TO CONFIRM: state of incorporation, for the contract signature block]**

### Supplier contact name
**Prathmesh Patel**, Chief Executive Officer, MCPJam Inc.
Secondary: **Sophie Vo**, Head of Go-to-Market (day-to-day procurement counterpart)

### Supplier contact email
**prathmesh@mcpjam.com**
Secondary: **sophie@mcpjam.com**

### Supplier contact phone
**[TO CONFIRM — supply before submission]**

### Contract start date
**November 1, 2026** **[ASSUMPTION]**

Rationale for the date, in case procurement asks: the form notes ~4 weeks of review lead time, and the mutual action plan puts the security and compliance review in October 2026. November 1 clears both with margin. It is deliberately not earlier — a start date the process cannot hit gets the form returned and restarts the clock.

### Contract end date
**October 31, 2027** — an initial 12-month term.

### Total contract spend
**Up to $95,000 for the initial 12-month term.** Structure: a **$40,000 committed annual floor** plus consumption above the floor, billed against actual usage.

State the figure as an estimated not-to-exceed, not as the committed amount. The two numbers are different and procurement needs both:

| Component | Amount | Nature |
|---|---|---|
| Committed annual floor | $40,000 | Contractual minimum Asana commits to |
| Usage above floor | $0 – ~$55,000 | Variable, only if executions exceed the baseline |
| **Estimated total, year 1** | **Up to ~$95,000** | Upper bound for approval purposes |

The upper bound is derived from MCPJam's usage model for Asana's current profile (BYOK inference, 25 suite runs/week, 50 test cases per suite, 8 iterations, 3 clients). Approving to the ceiling rather than the floor means a mid-year usage ramp does not require a second trip through procurement.

### Description of purchase

MCPJam is a continuous reliability platform for MCP servers and agent-facing software. Asana's engineering team uses it to evaluate its ~50-tool MCP server across the AI clients Asana's users actually run (ChatGPT, Claude, Gemini, Cursor, Copilot and others), so client-specific failures surface in local development and CI/CD instead of in production.

**Business justification.** Asana currently ships an MCP server into AI clients that Asana does not control and that change roughly weekly. Without cross-client evaluation, regressions surface after release. The alternative to buying is building and maintaining a per-client test harness in-house and keeping it current as each client ships updates — recurring engineering cost against a moving target, with no coverage in the interim. Asana has been a founding design partner on the free tier since 2025; this purchase converts existing, proven internal usage to paid rather than introducing a new tool.

**License counts / expected users.** **22 signed-in Asana users** today. Pricing is **not seat-based** — seats are unlimited under the consumption model, so user growth carries no incremental license cost. Estimate ~30 users within the term as CI/CD adoption widens.

**Pricing model.** Hybrid: a **fixed platform fee** plus **usage-based consumption** over a committed annual floor. Two meters: *executions* (one test case, on one client, for one turn) and *AI credits* (Swarm, Triage Insights, test generation). Alerts fire at 75 / 90 / 100% of allowance; nothing stops mid-run.

**Inference is BYOK.** Asana supplies its own model provider keys. MCPJam does not bill for tokens and applies no markup on model usage. This is materially relevant to security review: eval inference stays inside Asana's own provider boundary.

**Services included.** No paid professional services, implementation fees, or integration services. Onboarding, CI/CD integration support, a shared Slack channel, and working syncs are included in the platform fee.

**Pre-negotiated terms.** Asana receives **founding design-partner pricing**. The $40,000 floor is below MCPJam's standard enterprise entry point, reflecting Asana's design-partner contribution since 2025.

### What country is the vendor located in?
**United States.** MCPJam is a remote-first US company; all processing occurs in US-based cloud infrastructure. **[TO CONFIRM: registered headquarters address for the contract — needed for the order form regardless.]**

### To what extent does this software incorporate or use artificial intelligence?
**[X] AI is a core functionality of the service**

Do not soften this. AI model calls execute evaluations, judge scoring, the chat playground, Swarm agent personas, and Triage Insights. Understating it here and having security discover it in the risk assessment costs more time than the honest answer does. Two facts that de-risk the AI review, worth stating on the form:

- **BYOK:** Asana brings its own provider keys; inference runs against Asana's own model accounts.
- **No training on Asana data:** MCPJam does not use Asana data to train models. Asana data is disclosed only to named subprocessors to deliver the service.

### Will these licenses be purchased through a reseller?
**No.** Direct from MCPJam Inc.

### How will users authenticate into the software?
**[X] Okta / SSO** — SAML 2.0, via WorkOS AuthKit. Role separation is supported: organization roles (owner / admin / member / guest) plus workspace- and project-scoped roles.

**Flag for IT review — read this before answering the IT section.** Asana's IT baseline for SaaS requires four things. MCPJam's position on each:

| Asana IT requirement | MCPJam status |
|---|---|
| SSO via SAML 2.0 | **Yes** — supported today through WorkOS AuthKit |
| SCIM provisioning / deprovisioning | **[TO CONFIRM]** — listed as an Enterprise-tier capability; JIT provisioning is Asana's stated acceptable substitute. Confirm which MCPJam ships today before this answer goes in |
| Admin vs. standard role separation | **Yes** — six authorization tiers across organization, workspace, and project scopes |
| Okta Integration Network (OIN) listing | **[TO CONFIRM]** — likely not listed today. OIN submission and review is a multi-week external process |

The OIN item is the one most likely to become the long pole. See Part 2.

### Will this software send email on behalf of Asana?
**No.** MCPJam sends its own transactional email (invitations, notifications) from MCPJam-owned domains via Resend. MCPJam does not send from, or authenticate against, any asana.com domain, and requests no SPF/DKIM delegation.

### What type of agreement do you need reviewed/drafted?
- **Master Agreement / Online Terms & Conditions** — on **Asana's paper**. MCPJam will work from Asana's standard MSA rather than proposing its own.
- **Order Form / Quote** — commercial terms, floor, and usage rates.
- **DPA** — see the data section below; personal data is in scope, so this should be launched in Ironclad in parallel rather than after the MSA.
- **NDA** — **[TO CONFIRM]** whether one is already executed between the parties from the 2025 design-partner period. If not, one is needed to share the SOC 2 report and pentest results.

Not required: SOW (no professional services), Insertion Order, BAA (no PHI).

### Will the vendor create or provide any Intellectual Property (IP) to Asana?
**No.** This is a subscription to a hosted platform; MCPJam delivers no bespoke code, reports, or work product created for Asana.

Worth stating affirmatively on the form so legal does not have to ask: eval suites, test cases, and configurations that Asana authors in the platform are **Asana's content**, not MCPJam's. MCPJam's open-source components (the Inspector client and evals SDK) are separately licensed under their published open-source licenses.

### Will any of the vendor's products or services be used in a customer-facing way?
**No.** **[ASSUMPTION — year-one scope]**

MCPJam sits in Asana's pre-production stack: local development and CI/CD. It does not run against Asana production data and is not embedded in any Asana product surface or public property.

**Caveat to confirm with John before submitting.** MCPJam's Chatbox feature can be shared with external beta users to capture real sessions. If Asana intends to use Chatbox with external testers **in year one**, this answer changes to yes and pulls customer data into scope, which expands both the security and the privacy review. Recommendation: scope year one to the 22 internal engineers, answer no, and add Chatbox by amendment later.

### What system(s) will this software/service/vendor need access to or integrate with?
- **[X] Asana** — specifically **Asana's own MCP server**, which is the system under test. Note the distinction for the reviewer: this is Asana's MCP product surface, not the Asana workspace application, and not Asana customer workspaces.
- **[X] GitHub** — CI/CD integration; MCPJam runs eval suites as PR checks.
- **[X] G Suite (Google Apps)** — via Okta/SSO identity only.
- **[X] Other** — **Slack** (optional MCPJam Slack app for eval notifications and the shared support channel); **Ironclad/DocuSign** for signature routing.

Not applicable: Salesforce, Snaplogic, Bizneyland/Oplandia/Asanapedia, Otto, Marketo/Pardot, Static Site, Coupa/Navan/Netsuite/HostAnalytics, Workday/Greenhouse/Sapling, Zendesk/Livechat.

### What kind of data will Asana share with the vendor or give access to, if any?
- **[X] Asana data (business records, codebase or engineering data)** — MCP server configuration and endpoint details, tool definitions and schemas, eval test cases and expected outputs, execution results and logs, organization/workspace/project metadata.
- **[X] Employee data** — names and work email addresses of Asana personnel using the platform; IP addresses; device and browser metadata (analytics and error logs); authentication identifiers.

Not selected: Customer data, Prospective customer data, Website visitor data — **conditional on the Chatbox scoping decision above.**

**DPA is required.** Asana employee personal data is in scope, so a DPA will be needed. MCPJam has a DPA ready to execute. Two items to raise with the Commercial Legal reviewer at the same time, rather than late:

- **No SCCs executed today.** MCPJam has no EU establishment and no Article 27 representative. If EU or UK personal data is in scope — i.e. if any Asana personnel using the platform are EU/UK-based — SCCs or an equivalent transfer mechanism must be executed as part of the DPA. **[TO CONFIRM with John: are any of the 22 users EU/UK-based?]** This is the kind of item that surfaces in week six and costs three weeks; surfacing it in week one costs nothing.
- **Subprocessors:** Convex Cloud (managed backend/database, on AWS), Railway (application hosting), Cloudflare (edge, Workers, R2 storage), WorkOS (identity/SSO), E2B (sandboxed compute for eval runs), Stripe (billing), PostHog (analytics), Sentry (errors), Axiom (logs), Resend (transactional email). Full list with roles available on request.

### Will Asana receive any data from the vendor?
**Yes.** Eval and execution results, cross-client compatibility reports, regression and CI/CD gate outcomes, AI-generated triage insights and fix suggestions, session traces and latency data, OAuth flow diagnostics, audit logs, and usage/billing reporting. Delivered in-product, via the REST API, via the CLI/SDK, and as CI/CD check output.

No third-party personal data is transferred from MCPJam to Asana.

---

## Part 2 — Internal notes (MCPJam only — do not send)

### The approval threshold is the most important number on this form

Per Asana's own thresholds:

| Band | Approver required |
|---|---|
| Under $1,000 | None |
| Under $10,000 | Finance team |
| Under $100,000 | **Department approval** |
| $100,000 – $500,000 | **CIO and/or CFO** |
| Over $500,000 | CFO |

The $40k floor plus a ~$95k stated ceiling keeps this deal in the **department approval** band. Crossing $100,000 adds the CIO and/or CFO — on a first-time vendor with no completed SOC 2, that is not a rubber stamp, and Yosem's own read is a 1–3 month cycle at best.

Two failure modes to avoid:

1. **Understating the estimate.** If you put $40,000 on the form and usage lands at $70,000, you may need a change order and a second approval. Stating the ceiling up front costs nothing and buys headroom.
2. **Rounding up past $100,000.** There is no version of "let's put $110k to be safe" that is safe. Anything that reads as six figures changes who has to sign.

Consequence for pricing: **usage rates should be set so a realistic year-one ramp lands under ~$95,000.** If the usage review suggests otherwise, the right move is a year-one cap or a not-to-exceed clause rather than a higher stated estimate — Asana's own procurement structure is telling you where the ceiling should be.

### Ranked risks to signature

**1. Okta OIN listing and SCIM — highest risk, longest lead time, and it is external.**
This is the only open item MCPJam cannot resolve unilaterally on its own timeline. OIN submission and Okta's review runs weeks, and it sits outside MCPJam's control entirely. Everything else on the list is a document MCPJam can produce.

Do this now, not after the security review: confirm internally what MCPJam ships today for SCIM, and ask Kem directly whether OIN listing is a hard gate or a documented exception with a committed date. Asana's own language allows JIT provisioning as a substitute for SCIM in some cases — establish whether the same flexibility extends to OIN before assuming it does. If OIN is a hard gate and MCPJam is not listed, that fact determines the contract start date, and you want to know in August rather than October.

**2. No completed SOC 2, no completed pentest.**
Type I is in progress on Oneleet; the first third-party pentest is scoped but not executed, and the scope document still carries two open decisions (staging lockdown access, and whether tunnels/E2B are wired on staging). Both open items are MCPJam's to close.

The evaluation roadmap already frames SOC 2 as a *future* requirement rather than a gate, which is the right framing — do not renegotiate it upward by volunteering more than asked. What closes this fast is having the packet ready before it is requested: the 15 published policies, Oneleet monitoring evidence, the trust center, the pentest scope with a committed completion date, and the DPA. Shreyas's advice was exactly this, and it is right.

**3. Champion concentration.**
Bradley Portnoy was the economic buyer and is leaving for Notion. Coverage now rests on John Baldo (requester), Kem Ozbek (procurement), Shreyas Jayanna, and Yosem Sweet. That is better than single-threaded but the economic buyer seat is functionally vacant.

The open question worth answering this week — Sophie already raised it — is **who signs the department approval**. Not who supports the deal; who has the budget authority to approve it. If that person has not been identified by the time the form is submitted, the form has nowhere to go after Kem's review.

**4. "AI is core functionality" may trigger a separate AI review.**
Many enterprises route core-AI vendors through an additional review track. Worth asking Kem plainly whether Asana has one and what it requires, rather than discovering it as a surprise gate in October. BYOK and no-training-on-customer-data are the two strongest facts to lead with if it exists.

**5. Paper.**
Yosem's guidance was explicit: use Asana's paper, deals have died over this. The answers above commit to Asana's MSA. Hold that line unless something genuinely unacceptable appears in it.

### Open items — owner and by-when

| # | Item | Owner | Needed by |
|---|---|---|---|
| 1 | Supplier contact phone number | Prathmesh | Before submission |
| 2 | Registered HQ address (legal entity) | Prathmesh | Before submission |
| 3 | SCIM: what ships today? JIT acceptable to Asana IT? | Prathmesh / Eng | This week |
| 4 | Okta OIN: listed? If not, is it a hard gate? | Sophie → Kem | This week |
| 5 | Confirm start date and $40k floor with John | Sophie | Before submission |
| 6 | Chatbox external beta in year-one scope? | Sophie → John | Before submission |
| 7 | Any EU/UK-based users among the 22? (drives SCCs) | Sophie → John | Before DPA launch |
| 8 | Existing NDA in place from design-partner period? | Prathmesh | Before sharing SOC 2 / pentest |
| 9 | Identify department approver with budget authority | Sophie → John | This week |
| 10 | Close two open pentest scope decisions | Prathmesh | Before Oct security review |
| 11 | Assemble security packet (policies, Oneleet evidence, trust center, DPA, pentest scope + date) | Prathmesh | Before Oct security review |

### What not to concede yet

Nothing on this form requires a concession, and none should be volunteered in it. Items MCPJam holds as currency for later — when Asana asks for something in return — rather than offering now: multi-year term, annual prepayment, reference participation, case study, logo rights, and executive access. Each of these is cheap for MCPJam and valuable to Asana as a first enterprise logo. Trade them one at a time against specific asks — a faster security review, a waived requirement, a better renewal cap — not as goodwill.

The design-partner discount is already reflected in the $40,000 floor. It has been given. Do not give it twice.
