# MCPJam grading map — source notes

Open [the interactive guide](http://localhost:5188/grading-map.html). It contains 18 illustrated plates, a matching-inheritance explorer, a legacy/v2 threshold calculator, proposed suite/test/result layouts, and a complete deterministic predicate inventory.

Recommendation: use **Grading** consistently as the umbrella. Separate scenario actions from expected behavior; show test-specific grading as a visible section with effective values and provenance. Suite Grading owns shared checks, judges, and run pass policy. Give baseline comparisons a separate **Release checks** destination. Keep inline checks next to their scenario steps.

## Source-backed distinctions

- Match fields resolve system → suite → test → run override. Check lists instead inherit, extend, or replace.
- The current embedded test popover authors extend-only lists; existing replace lists change to extend on first edit. Make this transition visible.
- Gate/Warn/Report is effect; scored/error/skipped/not-applicable is evaluation status; pass/fail is a scored outcome.
- The test UI’s “whole-run” scope means one entire test attempt, not a suite-wide transcript.
- Legacy suite accuracy and v2 per-test thresholds are different aggregation policies. Screenshot 1 is legacy with v2 upgrade disabled. V2 evaluates validity before task verdicts.
- Scorer pass rate includes errors and skipped rows in its denominator; v2 test pass rate uses eligible attempts. Mean score averages scored values only.
- Stage routing is a diagnostic projection, not an average of six independent grades. View/error/budget predicates currently route to userValue.
- Judge gating is deployment/calibration dependent and only tightens a result. Groundedness is advisory and is not yet a separate score definition in the inspected stage contract.
- Grading-engine rollout and verdict-policy version are independent. Source inspection does not prove the deployment’s active flags.
- Baseline release checks do not rewrite a run’s own verdict. SDK/CLI gates exceed the options shown in the saved suite settings UI.

## Plates

1. One system, four questions — current
2. Your three highlights — proposal
3. Who owns what? — current
4. Inheritance is two different operations — current
5. When does each check run? — current
6. Capability and Regression are presets — current
7. A check has an effect and an outcome — current
8. Judges fit inside grading — current
9. How one attempt gets a verdict — current
10. Attempts → test → suite verdict — current
11. The numbers have different denominators — current
12. The six-stage chain is a diagnostic lens — current
13. Release checks are a second decision — current
14. Proposed suite information architecture — proposal
15. Proposed test information architecture — proposal
16. Proposed results: show the reason, then the evidence — proposal
17. Complete deterministic check inventory — current
18. Vocabulary, priorities, and source trail — notes

## Sources

- **S1** [Suite grading surface](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/suite-iterations-view.tsx:2147)
- **S2** [Case popover and embedded check inheritance](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/case-pass-criteria-section.tsx:125)
- **S3** [Test expectations / whole-run catalog](/Users/prathmesh/inspector/mcpjam-inspector/shared/predicate-kinds.ts:20)
- **S4** [Matching precedence and check-list resolution](/Users/prathmesh/inspector/mcpjam-inspector/shared/eval-matching.ts:455)
- **S5** [Attempt verdict assembly](/Users/prathmesh/inspector/mcpjam-inspector/server/services/evals/iteration-verdict.ts:90)
- **S6** [Judge score definitions and frozen role](/Users/prathmesh/inspector/mcpjam-inspector/server/services/evals/score-definitions.ts:1)
- **S7** [Score status contract](/Users/prathmesh/inspector/sdk/src/contract/schemas.ts:35)
- **S8** [V2 verdict contract and denominators](/Users/prathmesh/inspector/sdk/src/contract/verdict-policy.ts:1)
- **S9** [Legacy pass-criteria evaluator](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/pass-criteria.ts:220)
- **S10** [Canonical grader-to-stage map](/Users/prathmesh/inspector/sdk/src/contract/grader-stage.ts:1)
- **S11** [Scorer rollup and comparison identity](/Users/prathmesh/inspector/sdk/src/contract/scorer-rollup.ts:280)
- **S12** [Saved suite release-gate policy](/Users/prathmesh/inspector/sdk/src/contract/suite-gate.ts:1)
- **S13** [Additional SDK / CLI gates](/Users/prathmesh/inspector/sdk/src/gates.ts:79)

Additional implementation anchors:

- [Matching defaults](/Users/prathmesh/inspector/sdk/src/matchers.ts:102)
- [Capability / regression preset](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evaluate/simple-case/simple-case-model.ts:373)
- [Embedded check-list semantics](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/checks-section.tsx:1440)
- [Gate / Warn / Report](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/suite-scorer-table-model.ts:45)
- [Legacy execution error gate](/Users/prathmesh/inspector/sdk/src/eval-tool-execution.ts:218)
- [Judge gate eligibility](/Users/prathmesh/inspector/mcpjam-inspector/client/src/components/evals/judge-gate-panel.tsx:80)
- [Grading-engine rollout](/Users/prathmesh/inspector/mcpjam-inspector/server/services/evals/grading-mode.ts:1)

No application source or saved configuration changed. Artifact date: September 7, 2026.

- [Five live-view assertion kinds and transcript/live-DOM distinction](/Users/prathmesh/inspector/sdk/src/contract/steps.ts:221)
- [Turn-scopable predicate kinds](/Users/prathmesh/inspector/sdk/src/predicates/types.ts:124)
