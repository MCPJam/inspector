# DHL authentication and connection investigation

Investigation date: October 1–2, 2026. All incident times below are UTC.

Requested destination for future tasks: Kestral / PLB. No tasks have been created; this document is the draft for review.

## 1. Error findings

### Summary

The investigation identified three confirmed product bugs and one instrumentation gap. The nine supplied sessions do not establish a single shared OAuth root cause. Some failures involve OAuth, some involve bearer-token connections, and one involves MCPJam chat infrastructure.

| Finding | Confidence | Proposed priority |
| --- | --- | --- |
| OAuth debugger continues without a required stored client secret when retrieval fails | Confirmed in code and targeted reproduction; not proven to explain Andrii's token failure | P1 — High |
| Credential-origin refusal is described as successful authentication with insufficient permissions | Confirmed in replay; classification path identified in code | P2 — Normal |
| HTTP error responses are described as no response or an unreachable server | Confirmed across replays; classification/projection behavior identified in code | P2 — Normal |
| Connection and refresh outcomes cannot be measured directly through the existing connect event | Confirmed instrumentation gap | P2 — Normal |

Priority convention: P1 means next available fix; P2 means an upcoming sprint. If entered in Linear, map P1 to High (API value 2) and P2 to Normal (API value 3), rather than treating P1 as Urgent.

### Finding 1: Required OAuth credentials can silently disappear from a request

An OAuth **client secret** is a password-like value configured for a server connection. It identifies the application to the authorization server; it is not the user's login password. Public OAuth clients may legitimately operate without one.

For a connection marked as having a saved client secret, the debugger's secret resolver returns `undefined` when it cannot resolve the saved server or when secret retrieval rejects. The token request then proceeds without client-secret authentication.

- **Observed code behavior:** retrieval failures are caught and deliberately degraded into an unauthenticated request.
- **Validation:** targeted reproductions covered both `client_secret_basic` and `client_secret_post` and confirmed that a request is sent without the required authentication.
- **Customer evidence:** [Andrii, October 1](https://us.posthog.com/project/212744/replay/01a0f6da-b716-7c95-9d84-b2933fe112a1), 09:54:03 and 09:55:32: `Token request failed: 400 Bad Request: Missing required parameters.` The inspected request included a code, redirect URI, client ID, PKCE verifier and resource, but no client secret or Authorization header.
- **Causal limit:** the replay does not establish that a saved-secret retrieval failure occurred, or that this specific client required secret authentication. Do not label this bug as the confirmed cause of Andrii's 400.

Code references at inspected commit `8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2`:

- [Secret resolver](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/client/src/lib/oauth/debug-state-machine-adapter.ts#L269)
- [Token request client authentication](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/oauth/state-machines/shared/client-auth.ts#L100)

### Finding 2: Credential-origin protection produces misleading recovery advice

[Nabil, September 10](https://us.posthog.com/project/212744/replay/01a08a80-2175-71ae-b854-9984e2d6f9a1), 08:48:26: the app reported that the saved credentials had no recorded origin and therefore were **not sent**. The normalized explanation nevertheless said: “You authenticated successfully but lack permission for the operation.” Subsequent reconnect attempts repeated the failure.

The generic HTTP 403 classification conflates a local refusal to release credentials with an upstream permission denial. The underlying reason the credentials lacked an origin is unresolved; this does not prove that the user changed the URL or that a migration failed.

- [HTTP status classification](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/error-describer/describe.ts#L481)
- [Credential-refusal details already available to the route](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/server/utils/server-secrets.ts#L25)

The origin-safety check should remain intact. The confirmed bug is the explanation and recovery path.

### Finding 3: Received HTTP errors are described as network failures

- [Andrii, October 1](https://us.posthog.com/project/212744/replay/01a0f6da-b716-7c95-9d84-b2933fe112a1), 09:57:17: an HTTP 405 response accompanied the normalized explanation “The HTTP request never produced a response.”
- [Zhi, September 23](https://us.posthog.com/project/212744/replay/01a0cd44-8844-7a42-b13a-aca88f09cb53), 08:09:05: the version-negotiation probe received HTTP 500, and the SSE fallback received HTTP 405. The normalized explanation again claimed no response and suggested firewall/TLS causes.
- [Andrii, September 24](https://us.posthog.com/project/212744/replay/01a0d3e4-2ff1-79b5-a506-03724beb4c3a), 14:50:06: a similar 500/405 combination was described as an unreachable server.

The error classifier has specific handling for only some HTTP statuses, allowing others to fall through to generic connection-failure matching. The hosted error projection can update the raw message while retaining an incompatible normalized title, explanation and next steps.

- [Classification and fallback ordering](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/error-describer/describe.ts#L607)
- [Projection retains normalized diagnostic copy](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/server/utils/hosted-connect-failure.ts#L382)
- [Hosted route projection](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/server/utils/hosted-route-failure.ts#L133)

This confirms a diagnostic bug, not the cause of the upstream 500 or 405.

### Finding 4: Connect intent is recorded without a terminal outcome

The existing `connecting_server` event is emitted before connecting and contains a location, without a success/failure result. Reconnect clicks, edits, removals and debugger activity are therefore indirect signals, not reliable failure counts. Token refresh needs its own outcome instrumentation as well.

- [Current connect event](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/client/src/components/ServersTab.tsx#L2226)
- [Analytics event catalog](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/shared/analytics-events.ts)

### Additional incident: DHL metadata 503 after approximately 72 seconds

**Confirmed boundary:** MCPJam received and forwarded an upstream HTTP 503. The exact upstream component that generated it remains unknown.

- [PostHog replay](https://us.posthog.com/project/212744/replay/01a0f666-55c3-79aa-964e-0bad9566b197): failed protected-resource metadata discovery.
- [Sentry INSPECTOR-CLIENT-2JW](https://mcpjam-gh.sentry.io/issues/7765449693/): Andrii, October 1 at **07:48:03.679**, release **3.12.7**, step `request_resource_metadata`.
- [Axiom Railway evidence](https://app.axiom.co/mcpjam-b35r/query?resultView=results&qid=OVSnFJSvrzu-tm9baz&relative=1): `/api/web/oauth/debug/proxy` completed at **07:48:03**, taking **72,161 ms**, with outer HTTP **200**. The target response carried the **503**. Railway request ID: `CXxoFbsjS7asKIVl2JZdWA`.
- [Axiom metadata logs](https://app.axiom.co/mcpjam-b35r/query?resultView=results&qid=CnOTFryZzQ6-tm9b9s&relative=1): repeated requests to the same protected-resource metadata URL failed after roughly 72 seconds; another returned 200 in approximately 1.2 seconds at **07:47:16**.

Target: `https://mcp-sandbox.dhl.com/.well-known/oauth-protected-resource/dhl-mcp/mcp`.

The repeated duration suggests an upstream timeout or unhealthy backend, but does not prove either. Available records do not identify the upstream gateway, application exception or diagnostic response body. The next decisive evidence is DHL gateway/application logs covering **07:46:51–07:48:04 UTC**. The matching MCPJam request completed, so the evidence does not support calling this a MCPJam proxy crash.

The structured proxy event calls these failures `unhandled_exception`, which also limits diagnosis. Record an accurate upstream status and safe correlation headers as an observability follow-up; do not invent an upstream root cause.

### Other replay evidence and limits

| Session | Evidence | Conclusion |
| --- | --- | --- |
| [Nabil, September 8](https://us.posthog.com/project/212744/replay/01a080b6-4f2b-7376-84dc-cf6166f7bbd7) | Ten `chat_request_failed:520` events around 12:21–12:28; HTML error page identifies Cloudflare and `mcpjam.com`. Server configured with bearer authentication. | Confirmed MCPJam chat edge/origin incident; exact infrastructure cause needs logs. Not evidence of a DHL OAuth rejection. |
| [Joyce, September 30](https://us.posthog.com/project/212744/replay/01a0f02e-2dd0-7bbf-98e5-881d087d4e08) | Tools metadata returned 401 at 02:39:27; connection timeout at 02:40:27. | Failure confirmed; cause and relationship between the two errors unresolved. |
| [Devika, September 30](https://us.posthog.com/project/212744/replay/01a0f25d-fbf6-7537-9ad7-222787896554) | Supplied analysis reports repeated reconnects and removals; inspected evidence did not establish a causal error. | No additional confirmed bug from interaction counts alone. |
| [Suresh, October 1](https://us.posthog.com/project/212744/replay/01a0f6e3-87ca-7e29-84b0-56fa0291e941) | Supplied analysis reports 28 connection toggles; inspected evidence did not establish their cause. | Do not count every toggle as a failed connection. |

### Validation and limitations

- Repository inspected at commit `8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2`; the exact Sentry metadata event ran release 3.12.7.
- Two targeted secret-loading reproductions and 18 existing chat-reporting tests passed. Temporary reproduction files were removed after the investigation.
- Broader OAuth suites were blocked by the missing `convex/values` dependency; a full suite pass is not claimed.
- Replay inspection focused on relevant logs, exceptions and recorded request details, not every second of all nine recordings.
- No production fix, credential change or external issue creation was performed.

## 2. Solution breakdown

### A. Preserve required client authentication

1. Distinguish “no secret required” from “a required saved secret could not be loaded.”
2. Propagate a typed credential-loading failure from server resolution or retrieval to the debugger.
3. Stop before token exchange and show a retry action. Retry retrieval before attempting another exchange.
4. Cover Basic and POST authentication, unresolved saved-server identity, retrieval failure, successful retry and public clients.

This addresses the confirmed implementation defect without assuming that it caused Andrii's specific 400.

### B. Preserve credential-origin refusal through the error pipeline

1. Prefer the existing typed credential-refusal details over generic HTTP 403 classification.
2. Explain whether the saved credentials have no bound origin or do not match the target origin.
3. Direct the user to re-enter credentials for the intended server.
4. Keep the restriction on sending credentials intact and retain ordinary permission-denied handling for genuine upstream 403 responses.

### C. Separate HTTP response errors from transport failures

1. Carry the upstream HTTP status, failing stage and transport attempt into the normalized error.
2. Give a received HTTP error precedence over broad “failed to connect” message matching.
3. Preserve both the initial failure and fallback failure when multiple transports are attempted.
4. Keep the toast, expanded details and emitted diagnostics consistent after hosted error projection.
5. Retain network-specific guidance for genuine DNS, TLS, connection and timeout errors with no HTTP response.

### D. Add terminal outcome instrumentation

1. Define an attempt ID and a terminal outcome schema shared by connect, reconnect and refresh operations.
2. Instrument success, failure, cancellation and timeout paths, including OAuth redirect completion.
3. Include operation, authentication type, failing stage, normalized reason, HTTP status when available, elapsed time and existing customer/project identifiers.
4. Prevent duplicate terminal events and exclude tokens, client secrets, authorization codes and raw request/response bodies.
5. Validate that a customer-level query can distinguish connection failures from refresh failures without replay inspection.

Keep these as four focused stories. No sub-issues are proposed at this stage; implementation owners can split work if estimates reveal independently deliverable pieces.

## 3. Full user stories

### Story 1 — Show an error when required OAuth credentials cannot be loaded

**Priority:** P1 / High. **Type:** Bug. **Destination:** Kestral / PLB, pending destination verification. **Suggested label:** Bug, if available. **Sub-issues:** None.

#### User Story

**As a** tester connecting a server that requires an OAuth client secret, **I want** MCPJam to tell me when it cannot load that credential, **so that** I can retry instead of receiving a misleading authentication error.

#### Context & Motivation

The debugger currently continues without a secret when retrieving a configured secret fails. This defect was reproduced for both Basic and POST client authentication. [Andrii's replay](https://us.posthog.com/project/212744/replay/01a0f6da-b716-7c95-9d84-b2933fe112a1) shows a token request without secret authentication, but its connection to this code defect remains unproven.

#### Steps to Reproduce

1. Configure a debugger connection requiring `client_secret_basic` or `client_secret_post`, with a saved client secret.
2. Make retrieval of that secret fail, or make the saved server unresolvable.
3. Advance to token exchange.

#### Current vs. Expected Behavior

**Current:** The request proceeds without required client authentication. **Expected:** The debugger stops before sending the request and explains that the credential could not be loaded.

#### Acceptance Criteria

- [ ] No token request is sent when a required saved client secret cannot be retrieved or its saved server cannot be resolved.
- [ ] The debugger displays a credential-loading error and a Retry action without exposing the secret.
- [ ] Retry attempts credential retrieval again; a successful retrieval permits the exchange with the configured Basic or POST authentication.
- [ ] Public-client flows that do not require a secret continue to work.
- [ ] Regression coverage verifies both confidential authentication methods, the failure paths and successful recovery.

#### Out of Scope

- Changing the identity provider's parameter requirements or treating Andrii's 400 as a proven instance of this defect.

#### Notes

Start with [createHostedClientSecretResolver](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/client/src/lib/oauth/debug-state-machine-adapter.ts#L269) and [token client authentication](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/oauth/state-machines/shared/client-auth.ts#L100).

### Story 2 — Explain when saved credentials cannot safely be sent

**Priority:** P2 / Normal. **Type:** Bug. **Destination:** Kestral / PLB, pending destination verification. **Suggested label:** Bug, if available. **Sub-issues:** None.

#### User Story

**As a** tester reconnecting a saved server, **I want** a clear explanation when its credentials are blocked by the origin check, **so that** I can re-enter them for the intended server and reconnect.

#### Context & Motivation

[Nabil's September 10 replay](https://us.posthog.com/project/212744/replay/01a08a80-2175-71ae-b854-9984e2d6f9a1), 08:48:26 UTC, says credentials were not sent because they had no recorded origin. The normalized message incorrectly says authentication succeeded and permission was denied.

#### Steps to Reproduce

1. Connect using saved credentials whose bound origin is missing or differs from the target.
2. Return the typed credential-origin refusal from the credential service.
3. Inspect the displayed explanation and recovery advice.

#### Current vs. Expected Behavior

**Current:** The refusal is described as a generic authorization failure. **Expected:** The app explains that credentials were withheld and directs the user to re-enter them for the target server.

#### Acceptance Criteria

- [ ] Missing-origin and mismatched-origin credential refusals receive a specific explanation instead of generic HTTP 403 advice.
- [ ] The error offers an action that opens credential editing for the affected server.
- [ ] Credentials remain blocked until the existing origin requirements are satisfied.
- [ ] A genuine upstream permission-denied response retains appropriate permission guidance.
- [ ] Regression coverage verifies both origin-refusal cases and ordinary upstream 403 handling.

#### Out of Scope

- Disabling origin protection, automatically rebinding credentials, or claiming a migration caused the missing origin.

#### Notes

Use [existing credential-refusal details](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/server/utils/server-secrets.ts#L25) before [generic status classification](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/error-describer/describe.ts#L481).

### Story 3 — Show the actual HTTP error when a server connection fails

**Priority:** P2 / Normal. **Type:** Bug. **Destination:** Kestral / PLB, pending destination verification. **Suggested label:** Bug, if available. **Sub-issues:** None.

#### User Story

**As a** developer troubleshooting an MCP server, **I want** the HTTP status and failing connection step, **so that** I can investigate the relevant endpoint instead of following incorrect network advice.

#### Context & Motivation

[Andrii's October 1 replay](https://us.posthog.com/project/212744/replay/01a0f6da-b716-7c95-9d84-b2933fe112a1), 09:57:17 UTC, and [Zhi's September 23 replay](https://us.posthog.com/project/212744/replay/01a0cd44-8844-7a42-b13a-aca88f09cb53), 08:09:05 UTC, show actual HTTP errors paired with a claim that no response arrived. Classification and hosted projection can leave the normalized explanation inconsistent with the actual error.

#### Steps to Reproduce

1. Make a connection attempt receive HTTP 405, or make version negotiation receive HTTP 500 followed by an SSE fallback receiving HTTP 405.
2. Pass the failure through the normal classification and hosted projection path.
3. Inspect the normalized explanation and suggested recovery steps.

#### Current vs. Expected Behavior

**Current:** Received HTTP errors can be labeled as no response, with generic firewall/TLS advice. **Expected:** The app identifies the returned status and failed stage and preserves the fallback history.

#### Acceptance Criteria

- [ ] HTTP 405 and 500 responses retain their status and failing stage through normalization and hosted projection.
- [ ] A received HTTP response is never described as “The HTTP request never produced a response.”
- [ ] If a fallback transport also fails, expanded details retain both failures.
- [ ] Toast text, expanded diagnostics and telemetry agree on the failure category and status.
- [ ] Genuine failures without an HTTP response retain appropriate network guidance; regression coverage verifies both categories.

#### Out of Scope

- Fixing DHL's upstream endpoints or changing transport fallback behavior.

#### Notes

Review [classification ordering](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/sdk/src/error-describer/describe.ts#L607) and [normalized error projection](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/server/utils/hosted-connect-failure.ts#L382).

### Story 4 — Record connection and token-refresh outcomes

**Priority:** P2 / Normal. **Type:** Instrumentation improvement. **Destination:** Kestral / PLB, pending destination verification. **Suggested label:** Improvement, if available. **Sub-issues:** None.

#### User Story

**As a** support engineer investigating customer connection problems, **I want** recorded outcomes for connect, reconnect and token-refresh attempts, **so that** I can measure failures and identify affected customers without watching individual replays.

#### Context & Motivation

The current [connecting_server event](https://github.com/MCPJam/inspector/blob/8a677dfea9fda6bdbd8dee52da942d64cd4fcdf2/mcpjam-inspector/client/src/components/ServersTab.tsx#L2226) records intent, not the result. The DHL investigation consequently relied on indirect activity signals; these cannot establish failure rates or distinguish connect failures from token-refresh failures.

#### Acceptance Criteria

- [ ] Every completed connect, reconnect and refresh attempt emits exactly one terminal outcome with a stable attempt ID.
- [ ] Outcomes distinguish success, failure, cancellation and timeout; OAuth redirects retain attempt correlation.
- [ ] Events include operation, auth type, stage, normalized reason, HTTP status when available, duration and existing customer/project identifiers where available.
- [ ] Events contain no client secrets, tokens, authorization codes or raw request/response bodies.
- [ ] Validation covers successful connection, upstream rejection, missing required credential, timeout, cancellation, and successful and failed refresh.
- [ ] A documented query reports connection and refresh outcomes separately by customer and error reason, with retries represented as distinct attempts.

#### Out of Scope

- A new analytics dashboard, historical backfilling from click counts, or fixes to upstream customer services.

#### Notes

Coordinate event naming with the existing analytics catalog and carry the typed reasons established in Stories 1–3. A connect-result event alone does not measure background refresh failures.
