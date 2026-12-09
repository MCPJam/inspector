# XAA Debugger — Video Scripts + Content Package

Working doc for the Enterprise-Managed Authorization (XAA) debugger launch content.
All UI copy below is verbatim from the product (`client/src/components/xaa/`, `client/src/lib/xaa/step-metadata.ts`, `shared/xaa.ts`).

---

## 0. Strategy spine (read this before filming)

**The one-line positioning:** MCPJam is the only place you can watch every token in the enterprise MCP auth flow — and then attack your own auth server with a dozen broken ones.

**Named concepts (use these consistently everywhere):**

- **The token chain** — ID token → ID-JAG → access token. Three tokens, three servers, one request. This is the two-word handle for the whole problem space.
- **Silent acceptance** — the failure mode the Negative Test Scorecard exists to catch: an auth server that returns 200 for a broken assertion looks identical to one that works. Nothing fails until an attacker finds it. Name it in every piece.
- **The formula:** `Happy path + claim lint + negative tests = XAA-ready.` Three checks, maps 1:1 to the product's three debugging modes.

**The opinion (Rule 5, dated, defensible):** Passing the happy path is not "supporting XAA." Within 18 months, enterprise security reviews will ask MCP vendors for negative-assertion results the same way they ask for pen-test reports today. The bar is rejecting the broken grants, not accepting the good one.

**One real reader per platform:**

- **YouTube** — the engineer implementing jwt-bearer validation on an MCP authorization server this sprint, who has the IETF draft open in another tab and no way to test against it. (Bottom-of-funnel; half-life: months–years.)
- **X** — the MCP/identity-adjacent dev who saw "Cross App Access" or "ID-JAG" fly by and wants to understand it in 90 seconds. (Top-of-funnel; half-life: hours. Also post the full YouTube video natively — X takes 4-hour videos and technical long-form performs there.)
- **LinkedIn** — the platform/security lead whose org is rolling out MCP and who needs to know this class of tooling exists before their vendor review. (Mid-funnel; captions on, sound off.)

**Credibility rules for every script:**
- Only claim what the product does. Verify the exact negative-test count on camera before recording (shared/xaa.ts lists 13 modes incl. `valid`; scorecard copy reads "N of 12 broken assertions correctly rejected" — say whatever the UI shows in your build).
- Cite the specs by number on screen: RFC 9728, RFC 8414, RFC 8693, RFC 7523, draft-ietf-oauth-identity-assertion-authz-grant.
- Never a superlative where a number fits. "Four requests, three tokens, three servers" beats "complex."
- Credit the ecosystem: the spec authors, Okta's Cross App Access work, the MCP auth WG. Neutrality reads as security.

---

## 1. YouTube — Script A (flagship walkthrough, ~7 min)

**Title options (pick one, A/B thumbnail against it):**
1. `Enterprise MCP auth has 3 tokens. Here's every byte of them.`
2. `Debugging XAA: watch the full ID-JAG flow, request by request`
3. `Your MCP server needs enterprise SSO. Here's how to actually test it.`

**Thumbnail:** the XAA sequence diagram all-green, with one red scorecard row ("Accepted — security risk") pasted over the corner. Text: "3 TOKENS. 1 REQUEST."

**Description (paste-ready):**
> Enterprise-Managed Authorization (XAA / Cross App Access) lets an enterprise IdP — Okta, Entra, whatever — decide which MCP servers employees can use, with no per-server consent screens. The flow chains three tokens across three servers, and until now you debugged it with curl, jwt.io, and tab-switching.
>
> This is a full walkthrough of the XAA debugger in MCPJam Inspector: all 5 phases, every raw HTTP request, the ID-JAG claim linter, and the negative-test scorecard that fires deliberately-broken assertions at your auth server to check it rejects them.
>
> Specs covered: RFC 9728 (protected resource metadata), RFC 8414 (AS metadata), RFC 8693 (token exchange), RFC 7523 (JWT bearer), draft-ietf-oauth-identity-assertion-authz-grant.
>
> 00:00 The flow, finished
> 00:45 Why enterprises killed the consent screen
> 01:40 The token chain in 60 seconds
> 02:40 Setup: Configure Server to Test
> 03:20 Phase 0 — is your auth server even XAA-ready?
> 04:10 Phases 1–2 — ID token → ID-JAG, and the claim linter
> 05:20 Phases 3–4 — access token → authenticated MCP call
> 05:50 Negative tests: attacking my own auth server
> 06:40 What "XAA-ready" actually means
>
> Try it: [inspector link] · Spec: [modelcontextprotocol.io extension page] · Docs: [docs link]

### Script

**[COLD OPEN — 0:00–0:20]**
*SHOT: screen recording, XAA tab, sequence diagram fully green, `Flow Complete` button visible. No intro, no logo.*

> VO: "That is a complete enterprise auth flow for an MCP server. Four requests. Three tokens. Three different servers. And I can show you every byte of it — including the part where I send this authorization server a forged token and it tells me whether it would've let it through."

*SHOT: hard cut to Negative-test scorecard, one red row: `Accepted — security risk`.*

> VO: "That red row is the whole reason this video exists. Stay for it."

**[THE WHY — 0:20–1:40]**
*SHOT: talking head or VO over a simple slide: consent screen with a red X through it.*

> VO: "Quick context, fast. Normal MCP auth: every user OAuth-consents to every server. Fine for consumers. Enterprises hate it — IT can't enforce policy, onboarding means authorizing forty services by hand, offboarding means hoping you found them all. So the MCP spec now has an extension — Enterprise-Managed Authorization, you'll also hear it called XAA, Cross App Access. The idea: your IdP — Okta, Entra, whatever your company runs — becomes the decision-maker. Employee signs in once with corporate SSO. The IdP decides which MCP servers they get. No consent screens. Central revocation."

> VO: "The catch: the flow that makes this work chains three tokens across three servers, per the identity-assertion authorization grant draft. When it breaks — and while everyone's implementing a draft spec, it breaks — you're debugging with curl, jwt.io, and guesswork across three machines you don't all control."

**[THE TOKEN CHAIN — 1:40–2:40]**
*SHOT: the product's own sequence diagram (it's the map — don't redraw it). Highlight each leg as you name it.*

> VO: "Here's the chain. Token one: the **ID token** — your IdP saying who you are. Token two: the **ID-JAG** — identity assertion authorization grant. Think of it as a permission slip the IdP writes: this user, this client, may talk to this one authorization server, about this one MCP server. It's a signed JWT, five-minute lifetime, single purpose. Token three: the **access token** — the authorization server validates the permission slip and issues the thing you actually call the MCP server with."

*ON-SCREEN TEXT: `ID token → ID-JAG → access token`*

> VO: "ID token proves identity. ID-JAG carries policy. Access token grants access. Every XAA bug lives in one of those two arrows. So let's watch them."

**[SETUP — 2:40–3:20]**
*SHOT: click `Configure Server to Test`. Fill: Server name, Server URL, Client ID. Point at the optional fields.*

> VO: "Setup is one modal. Server URL, client ID — secret only if your client is confidential, and it's stored server-side, never shipped to the browser. Authorization Server Issuer is optional: leave it blank and the debugger discovers it from the server's own metadata, which is what a real client does. And notice — I'm not running Okta. MCPJam ships a test IdP with a published JWKS, so you can exercise this whole flow against just your server. When you're ready for your real IdP, swap it in."

**[PHASE 0 — 3:20–4:10]**
*SHOT: click `Start`. Logger shows `PHASE 0 · Find the MCP Server's Authorization Server`. Expand the HTTP entry for `/.well-known/oauth-protected-resource`.*

> VO: "Phase zero, before any token moves: discovery. GET the protected-resource metadata — that's RFC 9728 — the MCP server names its authorization server. Then we pull that server's metadata, RFC 8414, and here's the first thing that'll save you an afternoon —"

*SHOT: compatibility banner: `Authorization server looks XAA-ready` (green). Then cut to a red example: `Authorization server isn't XAA-ready` with ✗ rows.*

> VO: "— a preflight. Does this authorization server support the jwt-bearer grant? Does it publish a JWKS? If the answer's no, you find out now, with a list of exactly what's missing — not at step eleven with a 400 that says 'invalid_grant' and nothing else."

**[PHASES 1–2 — 4:10–5:20]**
*SHOT: `Continue`. Sign-in step, ID token lands. Then token exchange, `received_id_jag`.*

> VO: "Phase one: sign in, IdP hands back an ID token. Small detail the spec is strict about and the debugger reminds you of: that ID token never goes to the authorization server or the MCP server. It's only fuel for the next exchange. Phase two: RFC 8693 token exchange — ID token in, ID-JAG out. And this is my favorite part of the whole tool —"

*SHOT: ID-JAG Inspector card open. Decoded header shows `"typ": "oauth-id-jag+jwt"`. Scroll the payload. Show the claim lint: green rows with spec-section badges.*

> VO: "— the ID-JAG Inspector. It decodes the JWT right here and lints every claim against the spec, with the spec section cited per row. Type header must be `oauth-id-jag+jwt`, not plain JWT. Audience must be the authorization server. Resource must be the MCP server. Subject present, issuer matches, not expired, key ID actually in the published JWKS. When one of these is wrong, you don't squint at jwt.io — you get a red row that says which claim, what was sent, what was expected, and where the spec says so."

**[PHASES 3–4 — 5:20–5:50]**
*SHOT: click `Request Access Token`. HTTP entry shows `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`. Then `Call MCP Server` → green → `Flow Complete`.*

> VO: "Phase three: present the ID-JAG to the token endpoint as a jwt-bearer grant — RFC 7523. Access token comes back, audience-locked to this one MCP server. Phase four: real MCP request, bearer token attached, data comes back. Flow complete. Every request and response from all five phases is sitting in this history panel, expandable, copyable."

**[NEGATIVE TESTS — 5:50–6:40]**
*SHOT: scroll to `Negative-test scorecard`. Read the subtitle on screen: "Fire deliberately-broken assertions and verify your auth server rejects them." Click `Run negative tests`.*

> VO: "Now the part that matters more than the happy path. A working flow proves your auth server accepts a *good* token. It proves nothing about whether it rejects *bad* ones — and a server with silent acceptance returns the exact same 200 either way. So: one click fires a batch of deliberately-broken ID-JAGs at your token endpoint. Signed with a key that's not in the JWKS. Expired. Wrong audience. Wrong resource. Type header stripped. Unknown subject. Scopes the user was never granted."

*SHOT: scorecard fills in. Green rows: `Rejected as expected`. Pause on a red row: `Accepted — security risk`, expand the diff: `aud — sent: … expected: …`.*

> VO: "Green means your server rejected it — that's a pass. Red means it issued a token for a forged assertion, and in production that's not a bug report, that's an incident. The diff shows exactly which claim it should have caught."

**[CLOSE — 6:40–7:10]**
*SHOT: back to full green diagram, scorecard beside it.*

> VO: "So here's my actual claim: 'we support XAA' should mean three things. The happy path completes. Every ID-JAG claim lints clean. And the negative suite comes back all-green rejections. Happy path plus claim lint plus negative tests — that's XAA-ready, and I think enterprise security reviews will be asking for exactly this within eighteen months. If you're implementing this spec, the debugger's in MCPJam Inspector — link below, works against the built-in IdP so you can start before your Okta admin answers your ticket. Tell me where the linter's wrong. I'll fix it on camera."

---

## 2. YouTube — Script B (adversarial short, ~3.5 min)

For a second upload 1–2 weeks later. Standalone — assumes no viewing of Script A. Aimed squarely at auth server builders.

**Title options:**
1. `I sent my auth server 12 forged JWTs. It accepted one.`
2. `Does your authorization server reject a token it never issued? Prove it.`

**Thumbnail:** the red scorecard row, cropped huge: `Accepted — security risk`.

### Script

**[0:00–0:15]**
*SHOT: terminal-free, straight into the product. Scorecard visible, tests running.*

> VO: "I'm sending this authorization server a JWT signed with an RSA key it has never seen. If it returns a 401, everything's fine. If it returns 200 — it just handed an access token to a forged identity. Let's find out."

**[0:15–1:00 — the setup]**

> VO: "Context in thirty seconds. This is the enterprise auth flow for MCP — XAA. An IdP writes a short-lived signed grant called an ID-JAG, and your authorization server exchanges it for an access token. Which means your token endpoint is now in the business of validating someone else's JWTs: signature against their JWKS, audience, resource, expiry, type header, subject. Miss any one of those checks and your server has what I call silent acceptance — it behaves identically to a correct server on every legitimate request, and only an attacker ever exercises the difference."

**[1:00–2:30 — the run]**
*SHOT: `Run negative tests`. Walk 4–5 of the most interesting rows as they land, expanding diffs.*

> VO: "The scorecard fires each broken assertion at the real token endpoint. `Bad Signature` — throwaway key, not in the JWKS. Rejected, good. `Expired` — exp in the past. Rejected. `Wrong Audience` — this grant was addressed to a different authorization server. If you skip the aud check, you'll accept grants minted for someone else. `Invalid Type Header` — this one's sneaky: it's a perfectly valid JWT, valid signature, but typ says `JWT` instead of `oauth-id-jag+jwt`. The spec requires the explicit type exactly so a random ID token can't be replayed as a grant. Lots of JWT libraries don't check typ unless you ask."

*SHOT: the red row. Hold on it.*

> VO: "And there it is. `Resource mismatch` — accepted. This server issued a token scoped by a grant that names a *different MCP server*. The diff shows it: resource sent versus resource expected. One missing string comparison."

**[2:30–3:15 — the fix + close]**

> VO: "One honest detail about the tool: the scorecard is gated behind a passing happy-path run — you have to prove the flow works before you attack it. Unless you're the one building the auth server, in which case there's a checkbox that says exactly that: 'I'm building this auth server — let me run the tests before a passing happy-path run.' That's you. Use it, run the suite on every CI-adjacent change to your token endpoint, and don't call it XAA-ready until the whole card is green rejections. Link below. If your server passes all of them first try, I genuinely want to hear about it — reply with the screenshot."

---

## 3. X — three artifacts

### 3a. Native video (60–75s, cut from Script B footage)

Hook card (first frame, big text): `This auth server just accepted a forged token.`

> VO (fast, no intro): "This is a real authorization server accepting a JWT it should have rejected. Enterprise MCP auth — XAA — makes your token endpoint validate IdP-signed grants: signature, audience, resource, expiry, type header. Miss one check and nothing looks wrong — same 200s, same happy path — until someone forges a grant. So this scorecard in MCPJam Inspector fires a dozen deliberately-broken assertions at your endpoint: bad signature, expired, wrong audience, stripped type header, unknown subject. Green rows: rejected, good. Red row: it issued a token for a grant naming a different MCP server. That's one missing string comparison between you and an incident. Happy path, claim lint, negative tests — that's what XAA-ready means. Link in reply."

*(Also: post the full 7-min Script A video natively on X a few days later — long technical video performs there and the audience skews exactly right.)*

### 3b. Thread (paste-ready, tweak links)

1/ Enterprise MCP auth (XAA) chains three tokens across three servers:

ID token → ID-JAG → access token

Every bug lives in one of the two arrows. We built a debugger that shows you every byte of both. 🧵

2/ Quick anatomy. The ID-JAG is the interesting one — a 5-minute JWT the IdP signs that says: *this user, via this client, may access this one MCP server through this one authorization server.*

typ: oauth-id-jag+jwt
aud: the auth server
resource: the MCP server

3/ Debugging this today: curl + jwt.io + three servers you don't all control.

The XAA debugger in MCPJam Inspector steps the whole flow — discovery (RFC 9728/8414), SSO, token exchange (8693), jwt-bearer (7523), authenticated MCP call — with every raw request expandable.

[screenshot: sequence diagram + HTTP history]

4/ Before any token moves, it preflights your authorization server: jwt-bearer grant supported? JWKS published?

"Authorization server isn't XAA-ready" with the exact missing pieces beats discovering it at step 11 via a bare invalid_grant.

[screenshot: red compatibility banner]

5/ Step 9 decodes the ID-JAG and lints every claim against the spec — with the spec section cited per row. Wrong aud? You get: sent X, expected Y, here's the section that says so.

No more squinting at jwt.io.

[screenshot: ID-JAG Inspector]

6/ But here's the thing the happy path can't tell you: does your auth server *reject broken grants*?

A server missing its aud check returns the same 200 as a correct one. Silent acceptance. Nothing fails until an attacker shows up.

7/ So there's a negative-test scorecard. One click fires ~a dozen deliberately-broken assertions at your real token endpoint: bad signature, expired, wrong audience, wrong resource, stripped typ header, unknown kid, unknown sub, scope escalation.

Red row = "Accepted — security risk."

[screenshot: scorecard with one red row]

8/ Our claim: "we support XAA" should mean

happy path + claim lint + negative tests = XAA-ready

Enterprise security reviews will ask for exactly this. Try it against the built-in test IdP (no Okta required): [link]

Spec: [modelcontextprotocol.io link] — credit to the OAuth WG folks behind the identity-assertion draft.

### 3c. Standalone quote-tweet ammo (post as singles over following weeks)

- "Your JWT library probably doesn't check the `typ` header unless you ask. The XAA spec requires `oauth-id-jag+jwt` for exactly one reason: so an ID token can't be replayed as an authorization grant. This is the negative test most servers fail first. [clip]"
- "The two-line summary of enterprise MCP auth: the IdP writes a permission slip (ID-JAG), your auth server cashes it (jwt-bearer). Everything else is discovery metadata. [diagram screenshot]"
- "A passing happy path proves your auth server accepts good tokens. It proves nothing about rejecting bad ones — and both servers return identical 200s. Name of the failure mode: silent acceptance."

---

## 4. LinkedIn — video (75–90s, square/vertical, captions burned in) + post copy

Sound-off first design: every VO line gets an on-screen caption; UI shots must read at feed size (zoom into the scorecard rows, not full-screen app).

### Video script

*SHOT 1 (0–5s): red scorecard row full-frame. Caption: "This authorization server accepted a forged token."*

> VO: "This authorization server just accepted a token it should have rejected — and nothing in its logs looks wrong."

*SHOT 2 (5–25s): sequence diagram animating through phases.*

> VO: "Enterprises rolling out MCP are adopting Enterprise-Managed Authorization: the corporate IdP — Okta, Entra — decides which AI tools employees can use. One sign-in, central policy, instant offboarding. Under the hood it chains three tokens across three servers."

*SHOT 3 (25–50s): stepping the flow, ID-JAG Inspector claim lint.*

> VO: "The problem: when a three-server auth flow breaks, whose bug is it? This debugger steps the entire flow request-by-request, decodes the grant token, and checks every claim against the spec — so the answer takes minutes, not a week of vendor email."

*SHOT 4 (50–75s): Run negative tests → rows land, one red.*

> VO: "Then the part your security team will actually ask about: it fires a dozen deliberately-broken tokens at the authorization server — forged signature, expired, wrong audience — and verifies each one is rejected. Green: rejected, correct. Red: it issued a real token for a forged identity. That's the finding you want in staging, not in an audit."

*SHOT 5 (75–90s): full green flow + all-green scorecard. Caption: "Happy path + claim lint + negative tests = XAA-ready."*

> VO: "If your org is putting MCP behind SSO — or you're the vendor being asked to — this is how you prove the auth actually holds. Free, runs against a built-in test IdP. Link in the comments."

### Post copy

> Enterprise MCP rollouts all hit the same wall: IT wants access controlled from the IdP, not forty consent screens per employee.
>
> The MCP spec's answer is Enterprise-Managed Authorization (you'll also hear "Cross App Access" / XAA): the IdP issues a short-lived signed grant — an ID-JAG — and the MCP server's authorization server exchanges it for an access token. Three tokens, three servers, per request.
>
> Which raises the question nobody had tooling for: when it breaks, whose bug is it? And the scarier one: how do you know your authorization server *rejects* grants it shouldn't honor? A server missing a validation check returns the same 200 as a correct one. We call that silent acceptance, and it's invisible until someone exploits it.
>
> We built a debugger for exactly this into MCPJam Inspector:
> • Steps all 5 phases of the flow with every raw HTTP request inspectable
> • Preflights whether your authorization server is XAA-capable before any token moves
> • Decodes the ID-JAG and lints every claim against the spec, citations included
> • Fires ~a dozen deliberately-broken assertions at your token endpoint and scores the rejections
>
> Our working definition: happy path + claim lint + negative tests = XAA-ready. We think enterprise security reviews will converge on the same three items.
>
> Video below is 90 seconds of the real product. Full walkthrough on YouTube, link in comments. Spec credit: the IETF OAuth WG's identity-assertion authorization grant draft and the MCP auth working group.

---

## 5. Shared shot list / b-roll bank

Record once at high res, cut for all three platforms. Hide real secrets; use the test IdP defaults (`user-12345`, `demo.user@example.com`) so everything on screen is safe.

| # | Shot | Used in |
|---|------|---------|
| 1 | Full green sequence diagram, `Flow Complete` | All cold opens |
| 2 | `Configure Server to Test` modal, filling fields | YT-A |
| 3 | Phase 0 HTTP entry expanded: `/.well-known/oauth-protected-resource` response JSON | YT-A, blog |
| 4 | Green banner `Authorization server looks XAA-ready` + red variant with ✗ checks | YT-A, thread §4 |
| 5 | Phase rail: all five `PHASE n ·` headers scrolling in logger | YT-A, LI |
| 6 | ID-JAG Inspector: decoded header (`"typ": "oauth-id-jag+jwt"`), payload, claim lint green | YT-A, thread §5 |
| 7 | Claim lint failing row with sent/expected diff + spec badge | YT-B, X video |
| 8 | `Request Access Token` → jwt-bearer request body (`grant_type=urn:ietf:...jwt-bearer`) | YT-A, blog |
| 9 | `Call MCP Server` → authenticated request + response | YT-A |
| 10 | `Run negative tests` click → rows filling in | All |
| 11 | Red row `Accepted — security risk` + expanded diff | ALL — this is the hero shot |
| 12 | Scorecard summary line ("N of M broken assertions correctly rejected") | YT-B, LI |
| 13 | The builder-override checkbox copy, full text visible | YT-B |
| 14 | `Run All` split-button doing the whole flow unattended | YT-A close, X singles |

**Production notes (per dx.tips/video):** no self-intro, outcome in the first frame. Speak fast with long pauses between sentences (pauses edit out; slow talk doesn't). Over-project energy ~40% past comfortable. Record one natural full take, LLM-clean the transcript into the final script, then read that. Same recording day for A + B + cuts — the setup cost is the flow config, reuse it.

---

## 5b. 30-second launch script (usage-first)

For launch day: pinned tweet video, LinkedIn teaser, docs hero. ~75 spoken words. All UI real, one continuous-feeling screen capture (stitch shots 1→6→10→11→14 from the b-roll bank).

| Time | Shot | VO |
|------|------|----|
| 0–4s | Full green sequence diagram, `Flow Complete` | "That's enterprise auth for an MCP server — three tokens, three servers, one request." |
| 4–10s | Stepping the flow; HTTP entry expands | "This debugger steps the whole XAA flow and shows you every byte of it." |
| 10–16s | ID-JAG Inspector, claim lint rows with spec badges | "It decodes the ID-JAG and lints every claim against the spec — sent, expected, and the section that says so." |
| 16–24s | `Run negative tests` → rows fill → red `Accepted — security risk` + diff | "Then it forges a dozen broken tokens and checks your auth server rejects them. This red row? A token issued for a forged identity. Found in staging, not an audit." |
| 24–30s | All-green scorecard beside green flow. End card: `Happy path + claim lint + negative tests = XAA-ready` | "Happy path, claim lint, negative tests — that's XAA-ready. Free in MCPJam Inspector. Link below." |

**Beats checklist (must-hit, in order):**
- Outcome first — finished flow in frame before a single word of setup; no intro, no logo (Rule 3/6 of the video guide)
- One number, not adjectives: "three tokens, three servers" (Rule 3)
- The differentiator shot: claim lint with spec citations — the thing jwt.io can't do (Rule 1: work nobody else did)
- The hero frame: red `Accepted — security risk` row held ≥2s — this is the screenshot that travels (Rule 4)
- Stakes in one clause: "staging, not an audit"
- The formula as the end card — the quotable unit (Rule 4)
- CTA is "try it," not "we launched" — look what *you* can do

**Delivery:** ~150+ wpm, over-projected, long pauses between sentences for the edit. Captions burned in; must read with sound off.

---

## 6. Supplements

### Blog (on mcpjam docs/blog — evergreen, searchable)

1. **Flagship / launch-day:** *"XAA, explained through the actual HTTP"* — the token chain narrated request-by-request using real (test-IdP) payloads captured from the debugger's history panel. Every claim in the ID-JAG annotated. This is the page people return to; the video links to it, it links to the video. Include the sequence diagram as a static image — it's the screenshot that travels.
2. **Opinion piece (week 2):** *"The happy path is not XAA-ready"* — names silent acceptance, walks the negative-test taxonomy (signature / temporal / addressing / typing / identity / scope classes), makes the 18-month prediction about security reviews, invites disagreement. This is the one that gets argued with — that's the point.
3. **Troubleshooting post (week 3–4, SEO play):** *"Issuer mismatch, path-scoped authorization servers, and other XAA discovery failures"* — keyed to the exact error strings the debugger emits (people search error text verbatim). Covers: scheme-only mismatch → TLS-terminating proxy; same-origin root → the "Path-scoped authorization server" checkbox; jwt-bearer missing from `grant_types_supported`.

### Docs (inspector docs site)

- **Quickstart:** *Test the XAA flow in 5 minutes* — built-in test IdP path, zero external dependencies, ends at `Flow Complete`.
- **Guide:** *Bring your own authorization server* — Configure Server to Test field-by-field: confidential clients + server-side secret storage, explicit issuer vs discovery, path-scoped AS, simulated user identity.
- **Guide:** *The negative-test scorecard* — one section per mode (label, what it sends, expected failure, what acceptance implies), the happy-path gate and the builder override, the per-host daily limit. This doubles as a checklist security reviewers can lift wholesale — which is exactly what you want them lifting.
- **Reference:** *ID-JAG lint rules* — every check with the spec citation the UI shows. Mirrors the inspector one-to-one.
- **Troubleshooting:** every guidance-callout string in `error-guidance.ts` gets an anchor. The in-product "Learn more" links should point here.
- **Concepts page:** *The token chain* — 800 words, the diagram, the three-token table. Canonical link target for all social posts.

### The compounding asset (Rule 1 — build this)

**Public XAA-ready matrix:** a maintained table of authorization servers / IdP products vs their negative-suite results (with vendor consent or self-reported runs — the scorecard screenshot is the submission format). Every new IdP that ships ID-JAG support makes the page more valuable; every vendor that passes wants to link to it. This is the LLM-pricing-chart move for MCP enterprise auth. Seed it with the test IdP + 2–3 servers you can run legitimately; add a "submit your results" flow.

### Other

- **X-first validation loop:** post thread §6–7 (silent acceptance + scorecard) as a standalone a few days *before* the launch to gauge which framing pulls — spend the video-editing hours on the winner.
- **Workshop / live stream (month 2):** "Make your auth server pass the negative suite" — attendees bring a token endpoint, leave with a green scorecard. Fifty engineers who ship it beat five thousand views.
- **Conference CFP one-liner:** "Silent acceptance: negative-testing enterprise MCP authorization" — the talk is Script B stretched to 25 min with a live run.

### Sequencing (one week, one platform-primary per day)

| Day | Drop |
|-----|------|
| D-3 | X standalone: silent-acceptance framing test |
| D0 (launch) | YouTube Script A + flagship blog + X thread (links both) |
| D0 +2h | LinkedIn video + post |
| D+3 | X native 75s cut |
| D+7 | YouTube Script B + opinion blog |
| D+10 | Post Script A natively on X (full length) |
| D+21 | Troubleshooting blog + docs guide links threaded into all prior comments |
