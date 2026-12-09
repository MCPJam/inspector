# score.mcpjam.com Design Integration

## Summary

Restyle the existing score runner using the Paper exports in `sdk/src/score` while preserving its current URL validation, OAuth, conformance-run, persistence, and private-link behavior. This slice ends with a “scorecard ready” state and link; it does not implement email delivery, queued execution, featured scores, or a new report design.

## Implementation Changes

- Build a responsive, full-bleed score-site shell with a scoped dark industrial palette, local MCPJam wordmark, atmospheric background shapes, two-column desktop layout, and stacked mobile layout.
- Replace the mock vendor score with a neutral blank scorecard preview: dimension labels and placeholder values only, with no company names, scores, dates, or “real runs” claims.
- Map the existing runner phases into the new design:
  - `form`: URL field, “Score this server,” and public-hosted-scan guidance.
  - `preparing` / `running` / `saving`: keep the form in place, disabled, with accurate progress labels and an accessible busy state.
  - `authorizing`: use the supplied auth-required composition, but retain the inspector’s existing OAuth discovery and redirect button. Do not collect client IDs or secrets directly.
  - `done`: show “Your scorecard is ready,” the existing private result URL, copy interaction, privacy explanation, and MCPJam debugging CTA. Do not show the live score or suite ledger on the runner.
  - failures: render URL, handshake, OAuth, run, save, and clipboard failures inline without losing the entered URL.
- Preserve the current execution path unchanged: URL normalization → guest server creation → handshake validation → OAuth when required → conformance run → redacted report persistence → private result link.
- Keep `/results/:runToken` and its existing report UI unchanged.
- Remove the current inline `ScoreHeadline` and `ScoreSuiteBreakdown` presentation from the runner while retaining their underlying run data for persistence.
- Use local assets rather than Paper-hosted image URLs. Treat `sdk/src/score` as the visual specification, not production source code.

## Interfaces

- No server routes, persistence schemas, public APIs, email fields, or score payloads change.
- Extract small presentational components or a phase-to-view-model helper from `ScoreRunnerPage.tsx` so the new shell and state-specific content can be tested independently from the run orchestration.
- Preserve existing route URLs, OAuth resume storage, result-token behavior, and external MCPJam CTA.

## Test Plan

- Component tests for the initial form, invalid URL, busy labels, auth-required CTA, ready-state link, successful copy, copy failure, and save failure.
- Assert that submitting still invokes the existing handshake before running and that OAuth-required responses expose the existing authorization action.
- Assert that the runner does not render fabricated featured scores, vendor names, email promises, or completed score details.
- Accessibility checks for semantic form controls, visible focus, status announcements, disabled states, keyboard operation, and adequate contrast.
- Visual QA at 1440×900, laptop/tablet widths, 390px mobile, and short viewports; verify no fixed-width overflow and that decorative elements do not obstruct controls.
- Run the focused score component tests, client typecheck, and production client build.

## Assumptions and Deferred Work

- The score-site design is intentionally scoped and visually consistent regardless of the inspector’s saved theme.
- The current result page remains the destination for the private link and acts as the temporary report template.
- Email capture and delivery, server-side job queuing, the 15-minute SLA, dynamic verified featured scores, analytics funnel events, and the Dowd-monday-style hosted report are separate follow-up milestones.
