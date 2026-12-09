# MCP protocol conformance (sdk/src/mcp-conformance) + shared scoring/outcome/redaction/reporting

## Check catalog

Source of truth: `MCP_CHECK_IDS` / `CHECK_ERAS` in [types.ts](sdk/src/mcp-conformance/types.ts), mirrored in [conformance-catalog.ts](sdk/src/conformance-catalog.ts) (`PROTOCOL_CHECK_CATALOG`) and asserted byte-equal by tests. **36 protocol checks** (the catalog file also documents 42 IDs including readiness twins — see note below). No `severity` field: a check is by construction a MUST (it can fail a run). Non-MUST findings live on the separate readiness channel. Two axes: `category` (`core, protocol, tools, prompts, resources, security, transport`) and `era` (`legacy` = 2025-03-26/06-18/11-25, `modern` = 2026-07-28).

### Core (client-backed)

| ID | Era | Validates |
|---|---|---|
| `server-initialize` | legacy | initialize succeeded; initialization info available |
| `ping` | legacy | `manager.pingServer` resolves |
| `logging-set-level` | both | `logging/setLevel("info")` resolves; `not-applicable` if `capabilities.logging` unadvertised |
| `completion-complete` | both | `completion/complete` returns `completion.values` array; `not-applicable` without capability; `could-not-run` if nothing to reference |
| `capabilities-consistent` | both | exposed surface implies advertised capability (one-directional) |
| `modern-client-handshake` | modern | negotiated version equals pin; `serverCapabilities` and `serverVersion.name` present |
| `modern-logs-require-log-level` | modern | no `notifications/message` without a modern `_meta` log level; positive control via optional `logProbe` |

### Tools / prompts / resources

| ID | Era | Validates |
|---|---|---|
| `tools-list` | both | every tool has `name` and `inputSchema` |
| `tools-input-schemas-valid` | both | `inputSchema.type === "object"` when present; `properties` plain object; `required` array |
| `tools-x-mcp-header-declarations-valid` | modern | SEP-2243 header declarations: RFC 9110 token names, primitive types, case-insensitive uniqueness. Runs raw (the client SDK filters offenders, so a client-backed check would pass vacuously); paginates with a 64-page cap; only complete termination licenses a pass |
| `prompts-list` | both | every prompt has a `name` |
| `resources-list` | both | every resource has `uri` and `name` |
| `modern-resource-not-found-invalid-params` | modern | read of a missing resource returns in-band `-32602` on HTTP 200 |

### Protocol / error handling (raw HTTP)

| ID | Era | Validates |
|---|---|---|
| `protocol-invalid-method-error` | both | unknown method → well-formed JSON-RPC error with code exactly `-32601` |
| `modern-server-discover` | modern | `server/discover` 200 with non-empty `supportedVersions`, object `capabilities`; absent identity not failed (SHOULD), malformed identity failed |
| `modern-result-type-present` | modern | every modern result carries non-empty string `resultType` |
| `modern-cacheable-result-hints` | modern | SEP-2549: cacheable results carry `ttlMs` (number) and `cacheScope` (string) |
| `modern-protocol-version-header-mismatch` | modern | mismatched `MCP-Protocol-Version` header → HTTP 400 + `-32020` |
| `modern-method-header-mismatch` | modern | `Mcp-Method` disagreeing with body → HTTP 400 + `-32020` |
| `modern-name-header-mismatch` | modern | `Mcp-Name` disagreeing with body target → HTTP 400 + `-32020`; deliberately targets a read-only primitive so a non-conforming server doesn't execute a side-effecting tool; `could-not-run` when no read-only named target exists |
| `modern-unsupported-version-error` | modern | version `1999-01-01` → HTTP 400 + `-32022` + `data.supported` non-empty string array |
| `modern-undeclared-capability-error` | modern | tool needing input called with empty `clientCapabilities` → HTTP 400 + `-32021` + `data.requiredCapabilities`; opt-in via `inputRequiredProbe` (must execute a tool), else `could-not-run` |
| `modern-removed-methods-not-found` | modern | `initialize`, `ping`, `logging/setLevel`, `resources/subscribe`, `resources/unsubscribe` each → HTTP 404 + `-32601` (`completion/complete` survives into 2026) |

### Security (raw sockets)

| ID | Era | Validates |
|---|---|---|
| `localhost-host-rebinding-rejected` | legacy only | DNS-rebinding defense: `Host: evil.example.com` / evil `Origin` → exactly 403 when pinned ≥ 2025-11-25, any 4xx earlier; `not-applicable` for non-localhost |
| `localhost-host-valid-accepted` | legacy only | real host accepted (no false-positive rebinding defense) |

Legacy-only per a documented "Phase 3 safety valve": the modern host-header probe couldn't be validated against the dual-era fixture, so it degrades to a safe skip.

### Transport

| ID | Era | Validates |
|---|---|---|
| `server-sse-polling-session` | legacy | initialize mints `mcp-session-id`; stateless (2xx, no id) = `not-applicable` |
| `server-accepts-multiple-post-streams` | legacy | 3 concurrent POSTs all 2xx |
| `server-sse-streams-functional` | legacy | each concurrent SSE stream yields ≥1 terminated frame |
| `notification-post-accepted` | legacy | bare `notifications/initialized` → HTTP 202 with empty body (202-with-body fails) |
| `get-stream-or-405` | legacy | GET → 2xx `text/event-stream` exactly, or 405; headers-only probe |
| `session-id-visible-ascii` | legacy | session id chars in 0x21–0x7E; no id minted = `not-applicable` (minting is MAY) |
| `post-response-content-type` | both | media type exactly `application/json` or `text/event-stream`; non-2xx without JSON-RPC error → `could-not-run` (a gateway 401 isn't the server's framing) |
| `modern-no-session-id` | modern | no response in the run carries `mcp-session-id`; runs last over collected responses |
| `modern-subscription-ack-precedes-notifications` | modern | ack notification before any change notification |
| `modern-subscription-filter-and-tagging` | modern | every stream message tagged with subscription id; no unrequested notification types |
| `modern-subscription-graceful-close` | modern | stream returns the listen completion result; clean end without it = fail; still open after window = `could-not-run` |

The three subscription checks share one observed stream: 2000ms observation window, 400ms idle stop.

### Readiness advice channel (never affects pass/fail)

`MCP_READINESS_IDS`, each `severity: "warning"` with `specStrength ∈ {SHOULD, RECOMMENDED, MAY}`:

- `readiness-tool-order-deterministic` (SHOULD) — repeated `tools/list` order varies
- `readiness-metadata-quality` (SHOULD) — tools missing `description`/`title`, or no server identity name
- `readiness-deprecated-feature-use` (SHOULD) — modern: `logging` or `resources.subscribe` advertised; legacy: negotiated < 2025-11-25
- `readiness-cache-ttl-useful` (SHOULD) — modern `tools/list` advertises `ttlMs: 0`
- `readiness-oauth-iss-advertised` (RECOMMENDED) — AS metadata lacks RFC 9207 `authorization_response_iss_parameter_supported`
- `readiness-x-mcp-header-declarations` (SHOULD) — advice twin of the SEP-2243 MUST
- `readiness-parse-error-handling` (MAY) — unparseable body answered 2xx without `-32700`
- `readiness-session-termination` (SHOULD) — stale-client GET/DELETE handling

All readiness probes run under `Promise.allSettled` — a throwing probe can never disturb a verdict.

## Scoring (conformance-score.ts) — shared by all four suites

```
MUST_POINTS = 95, ADVICE_POINTS = 5
DEDUCTION_BY_TIER = { should: 2, may: 1 }   // capped at 5 total
applicable = passed + failed + couldNotRun   // notApplicable excluded
score = round(95 · passed/applicable + (5 − adviceLoss))
```

Caps that make the bands mean something:
- `outcome !== "passed"` → cap 94 (≥95 always means MUST-clean AND complete)
- passed with any advisory → cap 99 (100 reserved for nothing-left-to-say)
- `applicable === 0` → `score: null` ("not scored", never 0)

No letter grades; the doc cites SEP-1730's tier lines at 100% and 80%. Bands: 100 = clean; 95–99 = MUST-clean with advice; ≤94 = a failure or a could-not-run; null = nothing applicable.

`pooledConformanceScore(parts)` sums raw counts and re-derives (not an average) — a 0-of-9 OAuth run stays visible inside 30 protocol passes. Pooled outcome is worst-of; `protocolVersion` claimed only when every applicable part agrees.

Per-suite adapters: protocol advisories from `readiness` (SHOULD and RECOMMENDED both −2); apps/tasks warnings all count at the weakest `may` tier (−1) because untyped strings declare no spec strength; OAuth `not-applicable` short-circuits to null.

## Outcome semantics (conformance-outcome.ts)

- Check status: `passed | failed | skipped`; skip reasons: `not-applicable` (requirement can't apply — leaves the denominator) vs `could-not-run` (applies but wasn't exercised — stays in as unearned points).
- Run outcome: any failed → `failed`; any could-not-run → `incomplete` (reason names count, IDs, deduped messages); zero checks selected → `incomplete` ("establishes nothing"); else `passed`.
- Design rule stated in the module: **"did not run" must never read as "conformed"** — encoded against a real bug where six of eight silently-skipped tasks checks reported success.
- CLI exit codes: 0 passed, 1 failed, 2 usage, **3 incomplete**. Suite = worst-of, failure outranking incomplete. Score goes to stderr and never affects exit codes.

## Redaction (conformance-redaction.ts)

Why: an OAuth conformance run completes a real authorization — the result carries live tokens, client secrets, `Authorization` headers, and token-exchange bodies. Sharing an unredacted report link would share credentials for the server being scored.

- Layer 1, structural drop (`DROPPED_KEYS`): `httpattempts`, `http`, `logs`, `credentials`, `headers`, `rawheaders`, `customheaders` dropped wholesale (absence easier to trust than scrubbing; also keeps documents under the 1MB storage bound).
- Layer 2, key-name sweep (`SECRET_KEYS`): accesstoken, refreshtoken, idtoken, clientsecret, codeverifier, authorization, proxyauthorization, cookie, setcookie, apikey, xapikey, secret, password, privatekey, assertion, clientassertion, registrationaccesstoken, token, bearertoken → `"[REDACTED]"`.
- `STRING_ONLY_SECRET_KEYS = ["code"]`: `code` is an authorization code when string, a JSON-RPC error number when not — redacting the number would corrupt the failures the report exists to explain.
- URL handling: param names kept, values redacted for a secret-param list + regex; strips userinfo; scrubs fragments only when they parse as `k=v&k=v` (a `#section-2` anchor survives).
- Free-text backstop: bearer/dpop/basic tokens (no length floor; `Basic` included since it's a reversible password), cookie lines, quoted JSON fields, form-encoded fragments, URLs embedded in error strings. One shared `isSecretKeyName` predicate across structural and free-text paths (documents a real past drift).
- Enforced server-side at the last gate before a report becomes durable (`score.ts` route), deliberately not in the browser.

## Reporting (conformance-reporting.ts)

`ConformanceReport { schemaVersion: 1, kind, name, passed, outcome?, incompleteReason?, score?, durationMs, groups[] }`, `kind ∈ protocol-|oauth-|apps-|tasks-conformance`; groups prefixed `mcp-N`/`oauth-N`/`apps-N`/`tasks-N`; cases carry `status` + `skipReason` (CI needs the distinction). OAuth's `not-applicable` outcome maps to `"passed"` at the suite level so a no-auth flow never drags a suite verdict to failed.

JUnit XML: per-group `<testsuite>`; `<properties>` under `<testsuite>` (root-level is schema-invalid to Jenkins): `mcpjam.conformance.score`, `mcpjam.conformance.summary`.

Public score submission (score.mcpjam.com relay in `server/routes/web/score.ts`): `serverUrl` (stored redacted), summary `{score, outcome, applicable, passed, failed, couldNotRun, notApplicable, advisoryCount, protocolVersion?}`, up to 4 per-suite summaries, opaque full report. No bearer auth — URL token is the credential; rate limits 10 submits/10min. Documented v1 limitation: reports are client-assembled, so a determined caller can fabricate one — tolerable only because a run makes no third-party claim (no badge/directory/ranking); **a badge would require a server-verified re-run**. Directly relevant to a 1900-connector grading program.

## Scaling notes for the rubric

1. **Transport gate first**: protocol and OAuth suites are HTTP-only; stdio servers cannot be protocol-scored. Apps and tasks accept any transport.
2. **Era determines the denominator**: unpinned runs are legacy — all modern checks vanish as not-applicable. Two connectors' scores are only comparable when `protocolVersion` matches; publish it with the score.
3. **Publish `applicable` next to the score**: "100 of 11 applicable" and "100 of 38 applicable" are different servers.
4. **Opt-in probes won't scale without per-connector config**: `modern-undeclared-capability-error` (`inputRequiredProbe`) and `modern-logs-require-log-level` (`logProbe`) degrade to could-not-run, capping runs at 94. Same fate for `modern-name-header-mismatch` on tools-only servers and the subscription checks against slow streams. Decide upfront: graded or excused.
5. **Read-only by construction** except explicit opt-ins — safe to run against production connectors.
6. Connect-failure anchoring: the connect error pins to `server-initialize` (or the first era-applicable check) and everything else becomes could-not-run — a genuine connect failure can never vanish into era-skips and report passed.
