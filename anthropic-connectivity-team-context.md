# Anthropic Connectivity Team: Context for MCPJam Collab

Reference doc for drafting responses to the Anthropic connectivity team and for reasoning about what a 3rd-party evaluation platform should handle in their connector review pipeline. Last updated 2026-08-25.

## Who's who

- **AJ (@ajr)**: EM of Anthropic's connectivity team. Leads MCP connector enablement in the marketplace/directory for Claude. Source of the pain points below.
- **Kelly (@kfang)**: PM on the connectivity team. Responded to our follow-up, said #1 (sample connector reviews) is "very interesting," and is pulling Tobin in. On the call, gave the most detailed account of the review process (human ops team, developer back-and-forth) and framed the problem statement as developer enablement.
- **Tobin**: IC developer on the connectivity team, works directly on the connector review pipeline. The technical counterpart for any pilot. Not yet spoken to directly.

## Their pain points (from the call)

### 1. Reliability of live connectors
Claude users are "constantly getting deauthed" from MCP servers — per Kelly, this hits "enterprise users ... or even just your prosumers or your consumers," so it is a whole-user-base reliability problem, not an enterprise-tier edge case. AJ cited Canva and other servers returning incorrect error messages, and Kelly described Anthropic doing the outreach: "we're running to Canva and we're running to like others who are like there's something wrong with your MCP server, like why are you giving us the wrong error message back." The support burden flows to Anthropic even though the root cause sits with third-party server developers.

What this implies: auth/session persistence and error-response correctness are top-of-mind failure modes. OAuth token refresh behavior, session expiry handling, and error message semantics (does the server return the right error code and a usable message when auth fails) are the things breaking in production.

### 2. Manual review before directory approval
Anthropic runs a dedicated human operations team that tests every single server for quality before approval (Kelly: "I've got a whole human operations team who go and test every single server for quality"). On top of the testing itself, there is an iterative feedback loop with developers: "we go back and forth with the MCP developer on here's what's wrong, here's what was wrong." AJ described the directory as an Anthropic "stamp of approval": listing confirms a server meets their criteria and uses the right features.

What this implies: review is human-labor-bound and doesn't scale with submission volume. There are two distinct cost centers — the testing labor and the feedback-loop labor of relaying findings to developers. Automation can attack both: automated checks replace the first, and machine-readable reports that developers get directly skip the relay-through-Anthropic step in the second. They have criteria (quality bar, correct feature usage) but the checking is manual. They want developers to self-serve more of these checks and reduce human review time.

### 3. No re-testing after submission
The clearest pain point. They test servers at shipment but do not routinely retest after changes: "post submission we never really tested ... if they change stuff ... we're never checking again."

What this implies: the directory's stamp of approval decays silently. A server can pass review, then ship a breaking change, and Anthropic finds out via enterprise user complaints (pain point #1). They explicitly want continuous post-submission evaluation.

### 4. Auth-flow debugging burden
Per Kelly, "a lot of last year was spent debugging auth flows for MCP servers — like, my MCP server is broken, what's going on?" This is distinct from pain point #1 (live deauth incidents): it is the inbound developer-support burden of diagnosing broken third-party auth implementations, and it consumed a large share of the team's time.

What this implies: an OAuth debugger developers run themselves directly offloads this. It's the strongest existing-product fit (mcpjam.com/features/oauth-debugger) and worth citing as work they've already paid for in human time.

### 5. Cross-client behavior gap
Kelly described developers who "built a great MCP server" against ChatGPT or other clients, where the server behaves differently (or needs to work better) on Claude. Servers get built and tested against one host, and divergence only surfaces once Claude users hit it.

What this implies: cross-client testing is the fix, and the case for it came from their side of the call, not our pitch. Exercising the same server across Claude, ChatGPT, and other hosts before listing surfaces divergence pre-approval.

## Their problem statement (Kelly's framing)

Kelly stated the goal twice: "we really want to enable MCP developers to build really great MCP servers," and "how do we enable these developers to self-serve some of those pieces ... in a way that doesn't require as much human in the loop on our side." The frame is developer enablement, not review automation — MCPJam should be positioned as helping their developers succeed, with reduced review load as the byproduct.

## What MCPJam proposed

Follow-up Slack message to kfang and ajr with quick, low-lift collab ideas:

1. **Sample connector reviews**: they send a batch of servers from their directory review queue; MCPJam runs reliability (cross-client testing) and OAuth checks to assess how much of their manual review process can be automated today, and what we'd need to build for the rest.
   - Links sent: mcpjam.com/features/cross-client-testing, mcpjam.com/features/oauth-debugger

(Item 2 of the message was not captured in this context.)

## Their response

kfang replied (after a delay they apologized for):
- Roadmap note: they are likely pushing back a couple of their MCP builder tooling investments to **October**.
- "#1 is actually very interesting."
- Tapping in **Tobin** for ideas/thoughts on how this fits into their review pipeline.

## Current state and open threads

- The ball is partially in their court: kfang is looping Tobin in. Next touchpoint is likely a thread or call with Tobin about pipeline fit.
- The October pushback on builder tooling is an opening, not a blocker: if their internal tooling investment slips, a 3rd-party platform covering the gap now is more attractive.
- We have not yet received a sample batch of servers from their review queue. Getting that batch is the concrete next milestone.

## How their pains map to a 3rd-party eval platform

| Their pain | What the platform needs to do |
|---|---|
| Users constantly deauthed (enterprise and consumer) | OAuth flow testing: token refresh, expiry, re-auth behavior across clients |
| Incorrect error messages (Canva et al.) | Error-response conformance checks: right codes, parseable messages, spec-compliant failures |
| A year spent debugging developers' broken auth flows | Self-serve OAuth debugger so developers diagnose their own auth before coming to Anthropic |
| Servers built/tested against other clients behave differently on Claude | Cross-client testing: same server exercised across Claude, ChatGPT, and other hosts; divergence surfaced before listing |
| Manual pre-approval review | Automated pre-submission checks developers run themselves; a scorecard the directory team can trust as a first-pass filter |
| Criteria for "right features" | Codified, checkable directory criteria (feature usage, quality bar) instead of tribal reviewer knowledge |
| No post-submission re-testing | Scheduled/continuous re-runs against live directory servers; regression alerts when a server changes and breaks |
| Human review doesn't scale | Reduce reviewer time per server; humans only on flagged failures |

## Questions worth asking Tobin (technical discovery)

- What does the current review pipeline look like end to end? Queue tooling, test harness (if any), pass/fail criteria, how findings get back to developers.
- What fraction of review time goes to which checks (OAuth, tool quality, error handling, feature usage)?
- What are the written directory criteria, and which are objectively checkable vs. judgment calls?
- How do they find out today when a listed server breaks? (Presumably user reports. Is there any monitoring?)
- Do servers notify Anthropic on changes, or is change detection itself an unsolved problem?
- What would a re-certification trigger look like: on change, on interval, on complaint?
- Where would automated results need to land for their workflow (their internal tools, a dashboard, an API)?
- What blocked or slowed the builder-tooling investments now pushed to October? Is that scope we could cover?
- How much of the developer back-and-forth is auth-related vs. tool quality vs. error handling? Does the human ops team have runbooks for auth debugging we could turn into automated checks?

## Notes for drafting responses

- kfang engaged on #1 specifically. Keep the thread focused there; don't re-pitch the broader menu.
- The fastest path to proof is the sample batch. Any reply should make it trivially easy for them to hand over a batch (even 5-10 servers) and get a report back.
- Tobin is the pipeline owner. Responses should invite his view on pipeline fit rather than prescribe an integration.
- Their language to mirror: "review pipeline," "stamp of approval," "self-serve checks," "post-submission."
- Kelly's frame is developer enablement, not internal tooling: "enable MCP developers to build really great MCP servers." Pitch self-serve checks as something that makes their developers better, with reduced review time as the consequence.
- Additional language to mirror (Kelly's words): "self serve," "human in the loop," "enable developers," "human operations team."
