# Swarm Findings tab — deterministic v1, feature-flagged

> **Status (2026-08-25):** Implemented on `swarm-demo-better` (PR #4372). All new + existing swarm tests green, client typecheck clean. **User-directed change from the plan below: the PostHog flag was removed — the Findings tab is always on.** Remaining: manual visual pass on a real completed wave (needs a signed-in session).

## Context

The Insights tab on `/swarms/:swarmId` stacks three parallel finding renderings. An approved spec (`~/Downloads/findings_iteration.html`) replaces that with a persona-journey narrative: headline summary card, persona tabs with pixel-golem avatars and sentiment pills, expandable goals, and a 6-stage value chain (Connection → Discovery → Selection → Tool call → Tool response → User value) with per-stage evidence and a diagnosis.

**Constraints for this iteration (user-directed):** easy lift, trivially feature-flaggable, modular, **deterministic derivation only — no LLM lanes**, and only data the backend already serves. Ship as a NEW "Findings" tab beside Insights | Sessions; Insights untouched; app design system (spec structure, not its paper/serif skin).

**Key consequence:** the tab consumes **zero new queries**. `SwarmRunDetail` already holds everything needed: `wave` (runs with `summary`, `findings[]`, `goalScoreSummary`) and `waveSignals` (deterministic detector candidates, `judgeCoverage`, `truncated`, `lowConfidence`, `terminal`, `sessionCount` — subscribed at [swarm-run-detail.tsx:130](mcpjam-inspector/client/src/components/swarms/swarm-run-detail.tsx:130)), plus `personas` for avatars. The 6-stage chain and sentiments are pure client-side maps (the spec itself says "client map, not a Convex field").

**Deferred to later iterations (not in this lift):** LLM headline from `SwarmWaveInsights.summary`, envelope "Can fix" chips, global-subject candidate attribution via session walks, URL deep-linking of persona/goal/stage, User Testing surface.

## Feature flag

New hook `client/src/hooks/useSwarmFindingsTabEnabled.ts`, copying the house pattern ([useRunDisclosureEnabled.ts](mcpjam-inspector/client/src/hooks/useRunDisclosureEnabled.ts)): PostHog flag `swarm-findings-tab`, fail-closed (`useFeatureFlagEnabled(...) === true`; `undefined` while loading = off). Flag off ⇒ tab option absent and `tab === "findings"` coerces to `"insights"` inside `SwarmRunDetail` — no other surface knows the feature exists.

## New files — `client/src/components/swarms/findings/` (self-contained module)

| File | Contents |
|---|---|
| `journey-stages.ts` | `JOURNEY_STAGES` (6 entries: id, title, question copy), `JourneyStageId` |
| `findings-derivation.ts` | Pure `deriveSwarmFindingsModel({ runs, signals, personas })` → `SwarmFindingsModel` (personas → goals → 6 stage tones + evidence), diagnosis + sentiment mappers |
| `findings-headline.ts` | Pure `composeFindingsHeadline()` (deterministic templates only) + `deriveHonestyFootnotes()` |
| `swarm-findings-tab.tsx` | The single mount point: `<SwarmFindingsTab wave={wave} waveSignals={waveSignals} personas={personas} onOpenSession={...} />`. Local `useState` for selected persona / expanded goal / selected stage (defaults: first persona with a fail; diagnosis stage) |
| `findings-summary-card.tsx` | Dark card: kicker `Finding summary · N sessions`, headline, sub, footnote chips |
| `findings-persona-tabs.tsx` | `role="tablist"`, roving tabindex/arrow keys; `PersonaPixelAvatar` + name + `SentimentPill` per tab |
| `findings-persona-card.tsx` | Persona aside (avatar lg, name, `{role} · Authored · N sessions`, issue one-liner, pill + disclaimer) + "Goals they tried" accordion |
| `findings-goal-inspect.tsx` | Expanded panel: 6 stage buttons, evidence panel, "Journey read" diagnosis, legend |
| `findings-sentiment-pill.tsx` | Tone → theme classes (pill only — never wash cards) |

Tests in `client/src/components/swarms/__tests__/`: `findings-derivation.test.ts`, `findings-headline.test.ts`, `swarm-findings-tab.test.tsx`.

## Modified files (the whole integration is ~20 lines)

- [swarm-run-detail.tsx](mcpjam-inspector/client/src/components/swarms/swarm-run-detail.tsx) — read the flag; when on, append `{ value: "findings", label: "Findings" }` to the tab options (:63) and add a `tab === "findings"` render branch; when off, coerce `findings` → `insights`. Widen `personas` prop (:71) with `avatarShape?` / `avatarPalette?` (SwarmsTab already passes full persona rows — type-only). **Insights branch (:412-509) untouched.**
- [app-navigation.ts](mcpjam-inspector/client/src/lib/app-navigation.ts) — add `"findings"` to `SwarmDetailTab` (:218) and recognize it in `parseSwarmDetailTab` (:246). Nothing else (no new URL params in v1).
- [swarm-overview-panel.tsx](mcpjam-inspector/client/src/components/swarms/swarm-overview-panel.tsx) — export the currently-private `findingSeverity` (:97) and `findingSessionLabel` (:107). No behavior change.
- `client/src/lib/__tests__/app-navigation.test.ts` — parse case for `findings`.

## Derivation (all pure, all from existing data)

Personas = group `wave.runs` by `personaName` (same convention as `DetailPersonasChip`); persona doc matched by name for avatar look; goals = that persona's runs (one run = one goal, title `journeyName`); `sessionsAuthored` = Σ `run.summary.total`.

**Stage evidence sources:**
- **Connection** — from `run.summary`: `failed>0` / `rateLimited>0` → warn with counts; all launched + terminal → ok. Copy carries the target-health caveat ("Launch outcomes — not a finding about the server").
- **Rubric findings** (`run.findings[]`) → value stage; tone via exported `findingSeverity` (blocking→fail, degraded→warn); meta via `findingSessionLabel` (graded denominators only).
- **Judge rollup** (`run.goalScoreSummary`) → value: all graded passed → ok; pass rate <0.5 → fail else warn; `gradedCount === 0` contributes nothing (never ok).
- **Detector candidates** (`waveSignals.candidates` — deterministic mining, already subscribed): only `subjectKind === "journey"` (matched by `subjectId === journeyRefId`) and `subjectKind === "persona"` (fans to that persona's goals, labeled persona-scoped). Global subjects (tool/criterion/environment/host) skipped in v1. Evidence sentences reuse `signalSentence()` from [run-insights.tsx:176](mcpjam-inspector/client/src/components/shared/usage-insights/run-insights.tsx:176); meta = "{affectedSessions} of {sliceTotal} sessions".

**Detector → stage map** (exhaustive `Record<SwarmWaveDetectorId, {stage; tone}>` so a new detector breaks the type): `hallucinated_tool`→discovery·fail; `no_tools_used`→selection·warn; `tool_errors`,`target_failures`→response·fail; `error_recovered_pass`,`latency_outlier`→response·warn; `criterion_fail`→value·fail; `marginal_pass`,`turn_cap_grind`,`token_outlier`→value·warn; `persona_struggles`→value·warn (persona-scoped).

Stage tone = worst evidence (fail > warn > ok), `none` when empty. Diagnosis = earliest fail stage, else "Landed" (only if something is ok) / "Nothing graded yet".

**Sentiment (deterministic):** goal — any fail → Stalled (red), else warn → Uneasy (yellow), else value ok → Landed (green), else Unscored (muted). Persona — from earliest failing stage across goals: connection→Stuck, discovery/selection→Lost, call→Annoyed, response→Frustrated, value→Stalled; warns only→Uneasy; landed→Relieved; nothing graded→Unscored. Disclaimer copy: "…the inferred feeling attached to the experience, not a score for the person." Issue one-liners template from the worst goal's diagnosis and never place the persona as the subject of a failure verb.

**Headline (deterministic templates, branch order):** ≥1 failing goal → up to 2 personas: "{Name}'s '{goal}' broke at {stage} — {evidence}. They left {word}."; warns only → "No goal broke outright, but {n} of {m} goals showed friction."; all landed → "Every graded goal landed. {N} sessions, no failures found."; nothing graded → "No findings yet. {N} sessions ran; nothing has been graded." Session count from `waveSignals.sessionCount` falling back to `waveSessionTotals(wave.runs)`.

**Honesty footnote chips** (never rubric rows): no judge (`judgeCoverage.graded===0 && total>0`), partial judge, `truncated`, `lowConfidence`, still running (`!terminal`), legacy wave (`waveSignals` null / no `swarmRunGroupId` → "rubric findings only").

## Copy discipline (enforced in tests)

Graded/slice denominators only, never session totals; missing data renders "—" never 0%; pending/failedGrading never counted as fail; no score %, no letter grades, no card washes; empty stage renders verbatim "No finding landed on this stage. This is not evidence that the stage passed."; legend includes "No finding · do not infer pass"; swarm voice "Agents…".

## Verification

1. `cd mcpjam-inspector && npm run test -- client/src/components/swarms/__tests__/findings client/src/lib/__tests__/app-navigation.test.ts` — derivation (all 11 detectors type-covered, attribution, sentiment table, diagnosis, never-ok-without-positive-evidence), headline branches, tab render/interaction (mock convex + PostHog flag, per existing `SwarmsTab.overview.test.tsx` style; flag-off ⇒ no tab, `?tab=findings` lands on Insights).
2. Typecheck the client.
3. Dev server with the flag on → completed wave → Findings tab: headline, persona tabs, goal expand, stage tones, empty-stage copy, evidence rows; flag off → tab gone, everything else identical.
4. Dark/light mode; still-running wave (footnote); legacy wave without `swarmRunGroupId` (no crash).
5. Insights tab behavior unchanged.

## Verification log

1. ✅ `npm run test` — 77 tests across `findings-derivation` (21), `findings-headline` (7), `swarm-findings-tab` (7, incl. flag-off ⇒ no tab + `?tab=findings` → Insights), `app-navigation` (42). Full `client/src/components/swarms` suite: 35 files / 396 tests green.
2. ✅ Typecheck clean (only pre-existing error in unrelated untracked `client/src/components/xray/`).
3. ⏳ Manual browser pass blocked on auth: the Claude in-app browser has no signed-in session (Swarms redirects to Connect), and the Claude Chrome extension isn't connected. To check it yourself: with the dev server on :5173 and a signed-in session, run `posthog.featureFlags.overrideFeatureFlags({ "swarm-findings-tab": true })` in the console (or enable the flag in PostHog), open a completed wave, and the Findings tab appears beside Insights | Sessions.
4. ⏳ Same blocker as 3 (still-running / legacy-wave paths are unit-covered).
5. ✅ Insights branch untouched; covered by the green existing suite.