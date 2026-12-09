# OAuth conformance suite (sdk/src/oauth-conformance)

What exists today for grading a connector's authorization behavior. A run produces a flat `steps: StepResult[]` array containing three classes of entries: a pre-flight probe, flow steps from the OAuth state machine, and post-flow conformance checks. All entries are equally weighted; there are no per-check severities.

## Pre-flight probe (gates everything)

`probeAuthorizationRequirement` ([runner.ts:231](sdk/src/oauth-conformance/runner.ts:231)) sends a tokenless MCP `initialize` to the server:

- **2xx** → authorization `not-required` → whole run becomes `outcome: "not-applicable"` (single skipped `request_without_token` step). The suite is NOT failed — authorization is optional in every MCP revision, so a non-challenging server has no obligations to violate. Deliberately not keyed on `WWW-Authenticate` presence.
- **401** → `required` → flow runs.
- Anything else / transport error → `inconclusive` → flow still runs so the real error surfaces.

## Flow steps (state machine, strict mode)

Step IDs from `OAuthFlowStep`; ordered: `idle`, `request_without_token`, `received_401_unauthorized`, `discovery_start` (2025-03-26 only), `request_resource_metadata`, `received_resource_metadata`, `request_authorization_server_metadata`, `received_authorization_server_metadata`, `cimd_prepare`/`cimd_fetch_request`/`cimd_metadata_response` (CIMD only), `request_client_registration`, `received_client_credentials`, `generate_pkce_parameters`, `authorization_request`, `received_authorization_code`, `token_request`, `received_access_token`, `authenticated_mcp_request`, `complete`, then `verify_list_tools`, `verify_call_tool`.

Two strictness knobs turn tolerated behavior into hard failures:

- `strictConformance: true` — no fallback to pre-registered credentials: AS metadata missing `registration_endpoint` under DCR fails; unusable DCR response fails; `code_challenge_methods_supported` missing `S256` fails on 2025-11-25 and 2026-07-28 (warn on earlier versions); DCR response missing `client_id` always fails.
- `resourceIndicatorEnforcement: "reject-rfc9728"` — PRM discovery fails when the document omits its REQUIRED `resource` (RFC 9728 §2), when the resolved indicator is invalid, or when it is not RFC 9728-compliant. Connect surfaces use `"warn"` instead.

`client_credentials` mode skips the three authorization-code-leg steps as `not-applicable`. Loop guard: 40 iterations.

## Post-flow conformance checks (the "checks")

Run only when the flow reached `complete`, no step failed, and `oauthConformanceChecks: true` (default false; CLI flag `--conformance-checks`; the Inspector server enables it). IDs from `OAuthConformanceCheckId`:

| # | Check ID | What it probes | Fail condition |
|---|---|---|---|
| 1 | `oauth_dcr_http_redirect_uri` | DCR with `redirect_uris: ["http://evil.example/callback"]` | Registration accepted (non-loopback plaintext HTTP redirect = code interception). Pass requires rejection whose error text mentions the redirect URI |
| 2 | `oauth_invalid_client` | Token request replaying the real grant with `client_id: "invalid-client-id"` (single-field tamper) | Token endpoint accepts it |
| 3 | `oauth_invalid_authorize_redirect` | Full authorize URL with tampered `redirect_uri` (`?invalid=1`), fetched `redirect: "manual"` | `Location` targets the tampered URI (open redirect / code interception) |
| 4 | `oauth_invalid_token` | Authenticated MCP request with `Bearer invalid-access-token`; version-aware (2026-07-28 uses stateless `tools/list` + `Mcp-Method` header) | Anything other than exactly HTTP 401. Never skips |
| 5 | `oauth_invalid_redirect` | Token request with tampered `redirect_uri` | Accepted. Pass requires redirect-specific rejection ("a generic invalid_grant rejection does not prove exact-match validation") |
| 6 | `oauth_unauthenticated_challenge` (HP-17 F4) | Tokenless request re-sent | ≥500; non-401 4xx/3xx; 401 without `WWW-Authenticate`; 401 whose challenge doesn't offer `Bearer` (RFC 6750 §3) |
| 7 | `oauth_resource_metadata_challenge` (HP-17 F3) | `resource_metadata` param in the 401 challenge + RFC 9728 well-known probing | Param absent on 2025-06-18 (flat MUST); absent on 2025-11-25+ with no valid well-known doc; present but not an absolute http(s) URL; empty string fails even when well-known exists. Well-known probing requires HTTP 200, `application/json`, and a `resource` member that identifies the server under test (foreign/shared PRM can't launder a pass) |
| 8 | `oauth_stale_session_rejection` (HP-17 F5) | Real token + forged `Mcp-Session-Id` (all zeros) on `tools/list` | ≥500 instead of 4xx. Non-404 4xx and unparseable bodies pass with warnings. Skipped on 2026-07-28 (stateless) |
| 9 | `oauth_token_format` | Offline inspection of the recorded token response | `access_token`/`token_type` not strings; `expires_in` present but not a number. Never skips |

## Verification steps (optional)

When the run passed and verification is configured: `verify_list_tools` and `verify_call_tool` against the live server with the earned token. Either failure forces the whole run to `failed`.

## Auth strategies

- `interactive` — real local HTTP callback server (loopback-only enforced), opens the system browser, validates CSRF `state`, HTML-escapes the callback page. Default mode.
- `headless` — no browser; follows up to 10 manual redirect hops until `Location` matches the callback, extracts `code`, validates `state`. Requires an auto-consenting AS. Used for CI. HTTP 200 mid-hop produces "Headless authorization requires auto-consent…".
- `client_credentials` — machine-to-machine; requires `clientId` + `clientSecret`; supports `client_secret_basic` or body creds; adds RFC 8707 `resource`. Cannot combine with CIMD.
- `remote-browser` — not a mode; a dependency injection for `interactive` used by the hosted Inspector where a loopback callback isn't reachable. Host relays the authorize URL and delivers the code.

## Profile schema

`profile-schema.ts` — Zod, all fields optional, layered on a host-resolved server: `serverUrl`, `protocolVersion` (`2025-03-26 | 2025-06-18 | 2025-11-25 | 2026-07-28`), `registrationStrategy` (`cimd | dcr | preregistered`), `clientId`, `clientSecret`, `scopes`, `customHeaders`. Deliberately does not expose `auth.mode`, `fetchFn`, `verification`, `redirectUrl`, timeouts, or the checks toggle — the host decides those. Inspector defaults: `2025-11-25` + `cimd`.

## Output shape and scoring

`ConformanceResult`: `passed`, `outcome` (`passed | failed | incomplete | not-applicable`), `incompleteReason?`, `protocolVersion`, `registrationStrategy`, `serverUrl`, `steps[]`, `summary`, `durationMs`, `credentials?` (raw!), `verification?`.

`StepResult`: `step`, `title`, `summary`, `status` (`passed | failed | skipped`), `skipReason?` (`not-applicable | could-not-run`), `durationMs`, `logs`, `http` + full `httpAttempts` history, `error?`, `warnings?`, `teachableMoments?`.

Outcome derivation: any failed step → `failed`; any `could-not-run` skip → `incomplete`; zero checks → `incomplete`; else `passed`. Suite (`OAuthConformanceSuiteResult`) passes only when every flow is `passed` or `not-applicable` — an incomplete flow is not a pass. Flows run sequentially, labeled `${protocolVersion}/${registrationStrategy}/${mode}`.

Scoring (shared `conformance-score.ts`): MUSTs own 95 points, advice 5. `score = round(95·passed/applicable + (5 − adviceDeduction))` where `applicable = passed + failed + couldNotRun`; `not-applicable` leaves the denominator. Non-passed outcome caps at 94; advised pass caps at 99. `scoreFromOAuthResult` short-circuits `not-applicable` runs to `score: null` — an auth-less server deducts nothing. OAuth passes no advisories; `teachableMoments` are explanations of already-costed failures.

Reporting: converts to `kind: "oauth-conformance"` `ConformanceReport` (one group per flow, one case per step, `category: "oauth"`, `METHOD URL → STATUS` transcripts), redacted before emission; JUnit XML renderer exists; CLI strips `credentials` from JSON output and can write them to a separate file.

## Security-relevant design details

- Attack cases covered: open-redirect registration, redirect-URI validation at authorize and token endpoints, unknown-client token issuance, forged bearer acceptance, unauthenticated-access crash (5xx on no-token is treated as a violation — leak and DoS surface), discovery hijack via foreign/relative/empty `resource_metadata`, stale/forged session ID handling.
- The unauthenticated and well-known probes strip every case variant of `Authorization` from `customHeaders` so a gateway bypass token can't silently authenticate the probe and false-fail the check.
- `redactRequestForDetails` strips `Authorization` before requests are embedded in error details (raw `StepResult`s reach the Inspector panel without report-level redaction).
- Inspector server wraps runs in `createGuardedFetch()` (SSRF guard) because the suite dials endpoints discovered from the target's own documents.

## Gaps found (feed into rubric + potential fixes)

1. **Skip-reason loss in reports**: `reportCaseFromOAuthStep` drops `skipReason`, unlike the MCP/apps equivalents — the `could-not-run` vs `not-applicable` distinction is lost in emitted reports and JUnit XML.
2. **"Wrong-reason rejection" is free**: negative/obligation checks return `skipped` without a `skipReason`; scoring treats unlabeled skips as `not-applicable` and drops them from the denominator. A server that rejects a tampered request for an unrelated reason (so the requirement couldn't be isolated) neither passes nor costs anything.
3. **UI rendering**: skipped checks carry their reason in `error.message`, and the UI renders `error` as a failure banner regardless of status — "skipped, couldn't isolate" likely renders red.
4. **Redaction asymmetry**: `buildTransportFailure` in oauth-negative.ts does not redact; token-endpoint bodies can carry `client_secret`/`code`/`code_verifier` in `details.request.body` on transport failure. `ConformanceResult.credentials` returns raw tokens; redaction is a consumer responsibility.
