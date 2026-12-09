# PostHog Self-driving setup report

## Summary

PostHog Self-driving is configured with Session Replay, Error Tracking, and Support enabled, plus native health, error, and support signal sources. The browser SDK configuration now preserves replay and exception capture. Findings should begin appearing in the [Self-driving inbox](https://us.posthog.com/project/212744/inbox) within about 30 minutes.

## AI data processing

Approved by the wizard's organization-level gate.

## GitHub

The PostHog GitHub App was already connected before this setup. GitHub Issues was selected and its responder is enabled, but no GitHub warehouse source was created in this run.

## Products enabled

| Product | Result | Notes |
|---|---|---|
| Session Replay | already enabled | Browser SDK initialization was updated so it no longer disables recording. |
| Error Tracking | enabled | Browser SDK initialization was updated so it captures exceptions. |
| Support (Conversations) | enabled | Connect an inbound email, inbox, or Slack channel in PostHog before tickets can arrive. |

## Signal sources

| Source product | Source type | Action |
|---|---|---|
| `signals_scout` | `cross_source_issue` | On by default; no opt-out row existed, so no row was created. |
| `health_checks` | `health_issue` | Enabled (config `01a12894-e907-763f-9bcc-840072ef0ba6`). |
| `error_tracking` | `issue_created` | Enabled (config `01a12894-e902-7ed4-a3bb-27b423c53cc9`). |
| `error_tracking` | `issue_reopened` | Enabled (config `01a12894-e930-7383-9794-77453ce1ef77`). |
| `error_tracking` | `issue_spiking` | Enabled (config `01a12894-e909-758b-9d9b-0d0e155c3d24`). |
| `conversations` | `ticket` | Enabled (config `01a12894-e91a-7464-ac92-876ee310161a`). |
| `github` | `issue` | Enabled but dormant until a GitHub Issues warehouse source syncs (config `01a128b4-46ab-7097-80ea-dd01dd9c61ad`). |
| `sentry` | `issue` | Enabled but dormant until a Sentry warehouse source syncs (config `01a128b4-46de-7a08-93c0-ffbdbf1f4837`). |
| `snyk` | `scanner_finding` | Enabled but dormant until a Snyk warehouse source syncs (config `01a128b4-4692-710c-a111-5d9b48c454f4`). |
| `session_replay` | `session_analysis_cluster` | Deliberately skipped; Replay Vision scanners are the supported replay route. |
| `replay_vision` | — | Deliberately skipped; scanners self-authorize with `emits_signals`. |

## Connected tools

| Tool | Result |
|---|---|
| GitHub Issues | Selected; responder enabled but warehouse source not detected (dormant). The GitHub App was connected, but this run could not retrieve its repository roster to create the Issues source. |
| Sentry | Selected; responder enabled but warehouse source not detected (dormant). A secure connection link was generated, but the interactive confirmation timed out before credentials were stored. |
| Snyk | Selected; responder enabled but warehouse source not detected (dormant). Its secure connection step was not started after the interactive session timed out. |

## Scout troop

**Enabled (5):**

- `signals-scout-general` — checks cross-product relationships and uncovered surfaces.
- `signals-scout-product-analytics` — checks saved funnels, retention, lifecycle, stickiness, and paths.
- `signals-scout-feature-flags` — checks flag evaluation health, distribution changes, and flag debt.
- `signals-scout-surveys` — checks survey scores, response volume, abandonment, and feedback themes.
- `signals-scout-mcp-tool-calls` — checks MCP tool-call failure, retry, latency, and friction patterns.

**Disabled (23):**

- `signals-scout-ai-observability` — no confirmed PostHog AI observability usage.
- `signals-scout-anomaly-detection` — not selected because the active specialists cover stronger product-specific surfaces.
- `signals-scout-apm` — no confirmed APM/OpenTelemetry surface.
- `signals-scout-conversations` — Support is newly enabled and has no connected inbound channel yet.
- `signals-scout-csp-violations` — CSP reporting was not confirmed.
- `signals-scout-customer-analytics` — account analytics was not confirmed.
- `signals-scout-data-pipelines` — CDP and export pipelines were not confirmed.
- `signals-scout-data-warehouse` — no warehouse source was connected.
- `signals-scout-error-tracking` — covered by the native Error Tracking source.
- `signals-scout-experiments` — no active experiments were confirmed.
- `signals-scout-inbox-validation` — disabled on this fresh setup; there are no resolved reports to validate yet.
- `signals-scout-insight-alerts` — no active insight-alert surface was confirmed.
- `signals-scout-logs` — PostHog Logs usage was not confirmed.
- `signals-scout-observability-gaps` — not selected over the more actionable active specialists.
- `signals-scout-pr-follow-up` — no active code-source flow was connected.
- `signals-scout-replay-vision` — no prior Replay Vision scanner observations existed; the scanner setup is deferred below.
- `signals-scout-revenue-analytics` — no payment or revenue source was found.
- `signals-scout-session-replay` — covered by Replay Vision scanners once they are created.
- `signals-scout-skills-store` — not a core product-health surface for this project.
- `signals-scout-tasks` — PostHog Tasks usage was not confirmed.
- `signals-scout-web-analytics` — web-attribution usage was not confirmed.
- `signals-scout-web-vitals` — Core Web Vitals monitoring was not confirmed.
- `signals-scout-workflows` — workflow usage was not confirmed.

**Run budget:** verified at 100 runs/day; 0 used and 100 remaining at setup time. The early-access banner states: “Scouts are in early access. Each project gets up to 100 scout runs a day. Contact team-self-driving@posthog.com if you need more.”

## Custom scouts

No custom scouts were created. Two candidates were proposed from repository evidence—first-run server connection health (`client/src/lib/first-run-onboarding-analytics.ts`) and evaluation-run health (`client/src/components/evals/use-eval-handlers.ts`)—but the interactive proposal timed out and was treated as a decline.

The connection candidate would have watched rising failed or abandoned onboarding connections while attempts stayed steady. The evaluation candidate would have watched sustained run-completion and execution-reliability regressions. The enabled Product Analytics scout partially overlaps these surfaces, but neither candidate is fully covered by a specialist. If a future custom scout is noisy, set its config's `emit` value to `false` in PostHog to make it dry-run only.

## Replay Vision scanners

A scanner is an LLM that watches individual session recordings on a schedule and pushes qualifying findings to the inbox. It is the only part of this setup that spends Replay Vision quota; findings arrive at half weight and require corroboration before promotion to an inbox report.

| Brief | Status | Intended scope |
|---|---|---|
| Breakage monitor | Deferred | The browser app's server-connection and evaluation flows; this would use a completion-flow URL scope. |
| Frustration monitor | Deferred | Sessions containing `$rageclick`, with no URL filter to avoid overlapping the breakage monitor. |

The Replay Vision API session expired before scanner inventory, quota sizing, and creation could complete. No scanner was created or updated, and no spend estimate is available. Session Replay itself remains enabled, so scanner setup can be resumed without changing browser capture again.

## Follow-ups

- [ ] Connect a Support inbound channel (email, inbox, or Slack) in PostHog.
- [ ] Add the GitHub Issues warehouse source at [Data warehouse sources](https://us.posthog.com/project/212744/pipeline/new/source); the responder is already armed.
- [ ] Connect Sentry securely at https://us.posthog.com/project/212744/data-warehouse/connect?kind=Sentry, then create its warehouse source; the responder is already armed.
- [ ] Connect Snyk through [Data warehouse sources](https://us.posthog.com/project/212744/pipeline/new/source); the responder is already armed.
- [ ] Re-authenticate the PostHog MCP session and re-run Replay Vision setup to create and size the two signal-emitting scanner monitors.
- [ ] Revisit the two proposed custom scouts if first-run connection or evaluation-run reliability needs focused monitoring.

## Files changed

- `client/src/lib/PosthogUtils.ts` — allows server-enabled replay and exception capture in the normal browser SDK configuration.
- `posthog-self-driving-report.md` — this setup record.

## What happens next

The scout coordinator picks up the fresh configurations within about 30 minutes. Scout runs consume the verified daily budget, cluster corroborated findings into reports, and place actionable work in the [Self-driving inbox](https://us.posthog.com/project/212744/inbox).
