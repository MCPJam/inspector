# MCPJam — Investor Diligence Responses (Working Draft)

> **Internal prep doc — not for the investor as-is.** Everything in **[FILL: …]** needs a
> real number, name, or date only the team has. The *Internal note* callouts and the
> "Deck fixes" section are for us, not for them — strip before sending. The drafts are
> written to be candid first: on the three questions where the honest answer is "less than
> the deck implies" (Q1/Q2, Q5, Q12), volunteer the weak spot before it's pulled out of us.
>
> Grounding: answers cross-reference our own memo and the codebase. Key code anchors —
> `LICENSE`, `mcpjam-inspector/server/evals/LICENSE` (EE), the 6 client baselines in
> `mcpjam-inspector/client/src/config/`, `ClientConfigEditor.tsx`, and `SECURITY.md`.
> (All code claims re-verified against the repo on 2026-06-21.)

---

## 1. Production usage — who runs MCPJam as a real CI/CD gate today

**Straight answer up front: "200+ enterprises" is signup logos, not production gates. We'll say that in the first sentence.**

Of the 200+ enterprise logos, the large majority are bottom-up developer signups on the free inspector. The set running MCPJam as a real CI/CD release gate in production is small, and we'll name it precisely rather than round up.

- **Confirmed production CI/CD gates:** Asana and Bright Data. [FILL: confirm each is *currently* in-pipeline vs. historical. For Asana, state explicitly whether this is current or from Prathmesh's tenure — see Q12.]
- **First paid pilot:** [FILL: customer, contract value, start date, scope.]
- **Self-qualified pipeline:** $450K across [FILL: # accounts] (e.g. N-able). None closed/paying beyond the one pilot.

| Tier | Count | Definition |
|---|---|---|
| Free signups (logos) | 200+ enterprises | ≥1 user signed up |
| Multi-user cohorts | >50% of logos | >1 user at the org |
| Running evals (non-prod) | [FILL] orgs / 3,000 suites built | Built suites, not gating |
| **Production CI/CD gate** | **[FILL: likely 1–2]** | Gating real releases |
| **Paying** | **[FILL: 1 pilot]** | Contract signed |

> **Best as a screen-share** of the real customer/usage dashboard so the line between "logo" and "gate" is undeniable. See checklist.

**Don't:**
- Blur "logo" and "customer." The instant you answer a *production* question with "200+ enterprises," they've caught you — say "signups" before they do.
- Name a logo you can't substantiate. Expect "which team, which server, since when?" A flagship name that collapses under one follow-up is worse than naming none.
- Present Asana as a *current* production gate if it's historical (Prathmesh's tenure) — that pre-detonates Q12.
- Round the paid count up. "A few pilots" when it's one reads as inflation; one named, dated pilot is stronger than "several."

---

## 2. Inspector vs. gate — where the business honestly is

**Honest: today ~95% free inspector/debugger, ~5% paid pre-ship gate, by usage.** We launched PLG and the paid gate recently, so gate revenue is one pilot plus pipeline, not a run-rate. Our own deck supports this: "the initial product is a developer testing tool; the platform opportunity is the production-readiness layer." We are early on that spectrum **by design** — the free wedge is mature and dominant; the monetized gate is nascent.

Leading indicator that the curve bends: 3,000 eval suites already built by non-paying design partners, and the next feature every champion asks for (evals-in-CI across multiple clients) is the gated one. [FILL: % of weekly-active orgs that have run ≥1 eval — the single most persuasive number if it's healthy.]

**Don't:**
- Get defensive about being early. "95% free inspector today" is fine *as the deliberate wedge*; apologizing for it signals you think it's a weakness.
- Quote a revenue run-rate. One pilot is not a run-rate — calling it one invites "annualize that for me."
- Dodge the "honestly, where are you" framing — they asked for it. A spectrum answer ("left edge, here's the indicator we're moving") beats number-salad that avoids it.

---

## 3. The paid line — what stops someone self-hosting forever

Open vs. closed is enforced in the license, not just marketing.

- **Apache-2.0 (free, self-hostable):** entire frontend, local/web client, the Evals **SDK**, conformance + security checks. (`LICENSE`)
- **Proprietary EE license (paid for production):** the **evals engine** (`/server/services`) and the evals route (`/server/routes/mcp/evals.ts`). The EE license forbids production use without a subscription and forbids redistribution. (`mcpjam-inspector/server/evals/LICENSE`) Also closed: client-emulation automation, AI insights, chatboxes backend, data/schemas.

What stops a large customer or competitor from running OSS forever:

1. **The valuable engine is not Apache.** The single-server inspector is OSS; the multi-client evals engine, emulation automation, and AI insights are not. Production use without an EE subscription is a license violation, not a gap.
2. **The closed assets aren't in the repo at all** — the cross-server reliability dataset, the maintained emulation matrix, and the hosted execution backend are services, not clonable code.
3. **The enterprise buyer isn't buying code, they're buying obligations:** SSO, audit logs, DPA, SOC 2 (Type 1 in progress), hosted reliability, and the kept-current client matrix. A self-host fork inherits the maintenance burden the whole product exists to remove.

> **Internal note — own this weak spot:** the *inspector* genuinely can be self-hosted and never paid for; that's intentional (it's the wedge). Defensibility rests entirely on the closed evals/emulation/data layer and CI/CD workflow lock-in, not the OSS core. [FILL: any EE-license violations seen to date, and enforcement approach.]

**Don't:**
- Claim the inspector can't be self-hosted — it's Apache-2.0 and they can read the LICENSE. Concede it cheerfully; it's the wedge.
- Overstate the EE license as a moat. It deters honest companies, not competitors — call it a deterrent, not a wall.
- Recite "the data moat" as the answer. Your own memo says it "should not be overstated as a standalone asset." Saying that back shows you believe it.

---

## 4. Vendor disintermediation — why a neutral third party still wins

Plainly: **no enterprise benchmarks across model vendors using a tool owned by one of them, and no CISO lets a single AI vendor own its agentic SDLC + deployment + production observability.** OpenAI Developer Mode tests *ChatGPT*. Anthropic's inspector tests *Claude*. Neither answers "does my server behave correctly across ChatGPT **and** Claude **and** Copilot **and** Cursor **and** Codex" — that cross-client matrix is the product, and the one thing a client vendor is structurally disincentivized to build well for its competitors.

Why the two highest-value clients don't foreclose us:

- Their free tools are **single-client and self-interested**; the enterprise need is **multi-client and neutral**. An Asana shipping into both ChatGPT and Claude can't let either vendor define "ready to ship across both."
- MCP is now under the **Linux Foundation** (Anthropic, OpenAI, Google, AWS, Microsoft all sponsoring) — neutrality is becoming the explicit norm of the standard, favoring an independent testing layer.
- We sit at the visibility gap **without triggering a CISO review of a model vendor**, because we're not the model and not the runtime.

> **Internal note:** this is a *positioning* moat, not a *technical* one. If Anthropic shipped a genuinely cross-client inspector tomorrow it'd be a real threat. Our answer: they won't, credibly, because validating competitors' clients isn't their incentive — and our developer adoption + dataset would still be ahead.

**Don't:**
- Argue it's a technical moat. Claiming Anthropic *couldn't* build a cross-client inspector is false and they'll know it — argue they *won't*, and why.
- Dismiss OpenAI Dev Mode / Anthropic's inspector as bad products. Concede they're good *at testing their own client*; your point is scope, not quality.
- Lean on "neutrality" as a slogan. Tie it to buyer behavior ("no CISO lets one model vendor own SDLC + deployment + observability"). Behavior beats branding.

---

## 5. The config store — hand-authored specs vs. auto-generated permutations

> **This is the question most likely to embarrass us if answered loosely. Reframe before the screen-share, not during.**

Precise answer: we maintain **a small number of hand-authored client baselines** — currently **6** in the codebase: ChatGPT, Claude Desktop, Cursor, Goose, Mistral, and the MCPJam default (`mcpjam-inspector/client/src/config/*-client-context.ts`). Each is a real behavioral spec; e.g. the ChatGPT context maps **76 style variables from OpenAI's `apps-sdk-ui` and the MCP Apps SEP-1865 spec** (`mcpjam-inspector/client/src/config/chatgpt-client-context.ts`).

The **"12,000+ unique client configurations"** is a different thing, and we must not let it be heard as 12,000 maintained specs. It's the count of **distinct configurations users have created** by taking those baselines and overriding capabilities, device/locale/theme, and host-capability JSON via the config editor (`ClientConfigEditor.tsx`).

- **Hand-authored behavioral baselines:** 6 (the ones we keep current against real client releases). [FILL: confirm whether more exist server-side beyond the repo; **last-updated date per baseline** — they'll ask to see this.]
- **User-generated permutations:** 12,000+ (user/auto-created, not individually maintained by us).

[FILL: what actually refreshes "hourly" — a capability-sync job, or aspirational? If not literally hourly, **fix the deck**.] The defensible moat is "we keep the *baselines* current as clients change weekly," not "we hand-author thousands of specs."

> **Screen-share:** show the 6 baselines + their git history/last-updated, then the user-config table — makes the distinction concrete and in our favor.

**Don't:**
- Let "12,000 configs" stand for even one sentence. Reframe in the same breath ("6 maintained baselines; 12,000 is user permutations"). If they hear 12,000 first and the correction second, you've lost the round.
- Say "refreshed hourly" unless a job literally does it — they asked to see it live. If it's aspirational, give the real cadence; never invent one.
- Screen-share unrehearsed. Opening the config dir to reveal 6 files after saying "thousands" is the worst possible live moment. Know exactly what's on screen.

---

## 6. Accuracy — how we know the emulator matches the real client, and our false-pass rate

**What the emulator is:** a faithful reproduction of each client's MCP-facing contract — capabilities advertised in `ui/initialize`, the tool-calling surface, design tokens/UI surface, protocol version — sourced from each vendor's published spec and SDK (OpenAI `apps-sdk-ui`, SEP-1865). It emulates the **interface the server sees**, not the full model.

**Honest scope:** we do **not** claim to reproduce the model's stochastic tool-selection bit-for-bit. We reproduce the **deterministic client contract** (schema handling, capability negotiation, UI/protocol surface, auth flow) — where the overwhelming majority of "works in ChatGPT, breaks in Claude" failures actually live.

How we measure fidelity and false-pass rate:

- **Conformance back-testing:** run the same server through the emulator and the real client, diff outcomes. [FILL: do we have this harness running? on how many servers? This is the number that wins or loses the question.]
- **False-pass rate** (gate says "ship," real client breaks): [FILL: report an actual measured number, even rough — "across N servers we found X cases the gate passed that the live client failed." If we don't measure this yet, **say so** and commit to it. A fabricated % is worse than an honest gap.]

> **Internal note:** our most important technical-credibility question. If we have no measured false-pass rate yet, answer = "methodology + harness + commitment to publish," never an invented percentage.

**Don't:**
- Claim you emulate the model's behavior. You emulate the *client contract*; overclaiming bit-for-bit model fidelity is the fastest way to lose a technical reviewer.
- Invent a false-pass percentage. This is the one number where a fabrication is unrecoverable if probed. "We don't measure that yet, here's the harness" beats a made-up 2%.
- Conflate "our tests pass" with "the real client passes." That gap *is* the question — acknowledge it's what you're measuring, not something you've solved.

---

## 7. Differentiation, concrete — a failure only cross-client testing caught

We need **one real, specific story**, not a category argument. Template to fill:

> "[FILL: customer/server] shipped a tool that worked in ChatGPT. In Claude it [FILL: never got selected because Claude weighted the schema description differently / the UI widget failed because Claude advertised different host capabilities in `ui/initialize` / auth silently failed because the OAuth flow differed]. LangSmith/Braintrust test the customer's *own agent*; Datadog observes *production* after the fact; Anthropic's OSS inspector is single-client point-and-click with no eval suite — none exercise 'same server, second client, before ship.' We caught it pre-production. Shipped, the cost was [FILL: broken launch into N-million-user ChatGPT surface / Reddit-visible outage like the Asana PMs lived / security regression]."

Conceptual wedge regardless of story: **incumbents test the agent or the production aftermath; we test the server against clients it doesn't control, before release.** [FILL: pick the single most concrete, verifiable incident — ideally one we can show as a trace replay live.]

**Don't:**
- Answer with a category argument. They asked for *one case*. The "incumbents test the agent, we test the server" wrapper is not the answer — lead with a named, specific failure.
- Pick a story you can't show. If you can replay the trace, do; expect "can you show me." Have the artifact.
- Inflate the cost. "Would have cost millions" with no mechanism reads as theater. A concrete mechanism ("broken launch into the ChatGPT app surface") beats a big number.

---

## 8. Test ownership — who authors and maintains the suites, and do they rot

Today: **customers author and own their eval suites**; we provide the SDK, client matrix, and runner. 3,000 suites built by design partners and early-access users. So, as asked: yes, customers maintain them; yes, suites rot if nothing keeps them current. That's a real risk, and our switching-cost story depends on suites staying alive.

What stops rot (partly shipped, partly roadmap):

- **The CI/CD gate is the forcing function** — a suite wired into the pipeline can't silently rot; it runs on every commit/deploy and fails loudly. Rot hits suites that *aren't* gating — exactly the free-tier behavior we convert.
- **Usage-to-evals loop (roadmap, enterprise):** chatboxes capture real QA/beta sessions and **auto-promote recurring prompts into eval suites**, so suites are fed by live usage, not hand-maintenance. Label this "coming soon."
- **Evidence they stay current:** [FILL: of 3,000 suites, how many ran in the last 30 days? how many wired to CI vs. one-off? The only evidence that answers the question.]

> **Internal note:** for non-gated suites we have no evidence against rot — don't pretend otherwise. The whole monetization thesis is that *gating* makes suites durable, which is why gating, not suite-building, is the paid line.

**Don't:**
- Claim customers keep suites current without evidence. Expect "how do you know?" — if you can't cite a 30-day-active number, don't assert durability.
- Present chatboxes auto-promotion as shipped. It's roadmap ("coming soon" in your own memo); calling it live is a checkable lie.
- Undersell the gate. The honest, strong point: gated suites can't rot because they fail loudly on every commit. Say it plainly.

---

## 9. The security incident — CVE-2026-23744 (RCE)

> **Highest-stakes answer. Investors forgive incidents; they don't forgive evasive handling. Be exact and unembellished. This is an external event not reconstructable from the repo — founders supply the facts.**

- **What happened:** [FILL: vulnerability class — RCE via unauthenticated endpoint / origin-validation bypass / command injection in X], affecting versions [FILL], disclosed [FILL date], reported by [FILL].
- **"Second of that type in this lineage":** acknowledge directly. The first was [FILL: prior MCP-inspector-lineage RCE]. Strong move: "we know this is the second; here's specifically why the second has a different root cause / here's the systemic fix," not minimization.
- **What changed in how we ship:** [FILL: security-review gate on releases; the origin-validation + security-header middleware we now have (`mcpjam-inspector/server/middleware/origin-validation.ts` + `security-headers.ts`, with origin-validation tests); dependency scanning; a real disclosure pipeline]. Note: today `SECURITY.md` is a single email line — we should upgrade it to a real disclosure policy and cite that as part of the fix.
- **How we notified users:** [FILL: GitHub advisory / CVE publication / version pin / changelog / direct enterprise outreach + timeline]. State time-to-patch and time-to-notify in hours/days.

> **Internal note:** since we sell *reliability and security tooling*, this answer must show a **systemic change in how we ship**, not a one-off patch. That's the credibility recovery.

**Don't:**
- Minimize "the second of that type." Minimizing a repeat RCE while selling security tooling is disqualifying — name it as a pattern you fixed systemically.
- Get the timeline fuzzy. Time-to-patch and time-to-notify in hours/days; vagueness reads as "we didn't handle it well."
- Point your single-line `SECURITY.md` at them as proof of process — they may look. Cite the *upgrade*, not the current state.
- Deflect to Asana's incident. That's a different event (and a Prathmesh credential); conflating them to muddy the inspector's own RCE reads as evasion.

---

## 10. Key person — Marcelo

Concentration is real and we won't minimize it: Marcelo authored ~**3,100 all-time commits (across his git aliases, same email) and 937 of the last ~1,480 commits in the last 6 months** — the most by a wide margin, ~63% of recent commits, which squares with the "~75% of recent code" framing — and owns the emulation engine. If he's out three weeks today:

- **Who else can ship a client update:** [FILL: name specific engineers. Credible candidates from git (last 6 mo): Ignacio/"Nacho" Jiménez (279 commits), John Vu (89), Andrew Khadder (72), Prathmesh (68). State plainly whether any has shipped an **emulation-layer** change, not just touched the repo.]
- **Bus-factor mitigations:** [FILL: is the emulation engine documented? has a second person authored a baseline? Honest answer is likely "Marcelo is primary author; spreading that knowledge is an explicit use of this raise."]
- **Hiring plan:** part of the $3M is [FILL: N engineers; first hire targeted at the emulation/eval engine specifically to de-risk this].

> **Internal note:** strongest version names a second person who *has already shipped emulation code*, with a commit to point to. If they don't exist yet, say so and make it hire #1 — more credible than implying redundancy we lack.

**Don't:**
- Claim redundancy you don't have — it's checkable against git. If Marcelo is ~63% of recent commits and sole author of the engine, say so.
- Name a "backup" who's only touched the repo. Citing Nacho/John Vu/Andrew as engine-capable when they've never shipped an emulation change collapses under "show me a commit."
- Treat the concentration as a flaw to hide. Frame it: "Marcelo is the engine's primary author; de-risking that is an explicit use of this round, hire #1."

---

## 11. Founder transition — Matthew Wang

> **The memo omits Matthew Wang entirely while he's the #2 all-time contributor and founding CEO. An investor who ran `git shortlog` will notice. Give a clean, non-defensive account — volunteer it.**

- **What happened:** [FILL: Matthew Wang was founding CEO at the Sept launch; Prathmesh joined as CEO mid-March 2026. Why, on what terms, amicable or not, current role/involvement.] Git shows he's still a top contributor — reconcile "still contributing" with "no longer CEO."
- **Equity:** [FILL: current ownership %, vesting status, acceleration/clawback, vested-and-departed vs. active.]
- **IP:** [FILL: confirm all IP assigned to MCPJam Inc. via signed assignment — including Marcelo's original tool and any pre-incorporation work. This is the question behind the question.]
- **Cap table today:** Open Core Ventures ($1M SAFE, 8.33M cap); angels $152K closed (post-money SAFE — 15% discount + uncapped OR 15% discount + 25M cap), incl. Anne Raimondi and ex-Asana operators. [FILL: founder split Prathmesh / Marcelo / Matthew, option pool, fully-diluted table.]

> **Internal note:** get right — **clean IP assignment from all three founders** + a coherent story for why the deck omits the founding CEO.

**Don't:**
- Let the deck's omission go unaddressed. He's the #2 contributor and founding CEO — pretending he's not central is the tell. Volunteer the story.
- Get cute about why he left. "Amicable, here are the terms" — short and clean; spin invites digging.
- Be vague on IP. If you can't flatly say "all IP is assigned via signed agreements from all three founders," that gap *is* the finding — resolve it before the call.
- Reconcile "departed" with "still committing 125 times in 6 months" badly. Have a coherent current-role statement ready.

---

## 12. Asana, removed — the business without the flagship

Fair question, because Asana is everywhere: former employer of both technical founders, the founder-market-fit narrative, a CI/CD reference, a flagship logo, and much of the angel cap table (Anne Raimondi + 5–6 ex-Asana operators).

Take Asana out, and honestly what remains:

- **Customer base / production usage:** [FILL: production-gate and pilot story *excluding Asana* — Bright Data as the non-Asana CI/CD reference; the paid pilot if not Asana; the non-Asana share of 200+ logos: Salesforce, LSEG, Intuit, IBM, Accenture, Monday.com, HubSpot.] Logo breadth is genuinely not Asana-dependent — those are independent inbound signups.
- **What *is* Asana-dependent (admit it):** the founder-market-fit narrative, one of two named production CI/CD gates, and a meaningful slice of the angel round. Removing Asana weakens the *story* more than the *usage*.
- **Punchline:** developer adoption (45K) and logo breadth survive Asana's removal; the marquee production-gate proof and the warm-intro GTM engine are thinner without it. [FILL: how many $450K-pipeline accounts are sourced independent of Asana relationships?]

Credible framing: **Asana is our best proof point and warm channel, not our demand.** Demand is the 45K developers and the inbound enterprise logos that found us organically.

**Don't:**
- Get defensive — the question is fair and you can largely win it. Logo breadth and 45K developers are genuinely not Asana-dependent; say it confidently.
- Pretend nothing's Asana-dependent. The FMF narrative, a production-gate reference, and a big slice of the angel round are. Conceding the real dependency makes the "demand isn't Asana" point land.
- Over-rely on Asana angels as validation in the same breath you argue Asana-independence — they'll notice the cap table is ex-Asana operators.

> **Cross-cutting tell to avoid on all twelve:** when you don't have a number, say "we don't measure that yet" — never improvise one. This investor will ask for the underlying data on at least three of these; a single fabricated metric that cracks contaminates the other eleven honest answers.

---

# Screen-share checklist (Q1, Q5, Q6, Q8 — where a demo beats prose)

The team explicitly invited screen-shares. For these four, a live view is more convincing than any paragraph. Prep before the call:

### Q1 — Production usage (logo vs. gate)
- [ ] Customer/usage dashboard filtered to show: total logos → multi-user orgs → orgs with ≥1 eval run → orgs with a CI/CD gate wired → paying. Make the funnel drop visible and own it.
- [ ] The one paid pilot: contract + start date + what it gates.
- [ ] Bright Data (and Asana, if current) CI/CD config showing MCPJam as a gate on real commits.
- [ ] **Avoid:** leading with the 200+ number without the funnel — it invites the Q2/Q12 attack.

### Q5 — Config store
- [ ] The 6 baseline files in `mcpjam-inspector/client/src/config/` open, showing real spec mappings (e.g. ChatGPT's 76 vars from `apps-sdk-ui`/SEP-1865).
- [ ] `git log` / blame on each baseline → last-updated dates (proves "kept current").
- [ ] The capability-refresh job [FILL: if real] and its run cadence.
- [ ] Then the user-config table (the 12,000+) — explicitly framed as "user permutations of these 6 baselines," not maintained specs.
- [ ] **Avoid:** letting "12,000 configs" stand unqualified — reframe first.

### Q6 — Accuracy / false-pass rate
- [ ] Conformance back-test harness running: same server → emulator vs. real client → diff. [FILL: if it exists.]
- [ ] The measured false-pass number, or the methodology + commitment if not yet measured.
- [ ] A trace replay showing a real divergence the emulator caught.
- [ ] **Avoid:** any false-pass % we can't back with data.

### Q8 — Test ownership / rot
- [ ] Of 3,000 suites: how many ran in the last 30 days, how many wired to CI (live query if possible).
- [ ] A suite running inside a CI pipeline failing loudly on a regression — the "rot can't happen when gated" proof.
- [ ] The chatboxes → auto-promoted eval suite flow (label "coming soon" if roadmap).
- [ ] **Avoid:** implying customer-maintained suites stay current without the 30-day-active number.

---

# Deck fixes before the call (internal)

1. **"12,000+ client configs" (Q5):** reword to "6 maintained client baselines, kept current as clients change; 12,000+ user-created configurations run against them." Self-correcting beats getting caught.
2. **"200+ enterprises":** never place next to a revenue/production claim without the word "signups." Q1/Q2/Q12 all attack the logo-vs-revenue gap the deck currently invites.
3. **`SECURITY.md`:** upgrade from a one-line email to a real disclosure policy — and cite that upgrade as part of the Q9 answer.
4. **Founding CEO:** decide the Matthew Wang narrative (Q11) and make sure it's consistent with the cap table and any IP assignment docs *before* the call.
