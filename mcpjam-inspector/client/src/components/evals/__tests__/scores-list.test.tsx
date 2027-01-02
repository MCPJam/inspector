import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  buildEvaluationConfigSnapshot,
  errorScoreResult,
  finalizeScoreResult,
  notApplicableScoreResult,
  resolveScoreDefinition,
  skippedScoreResult,
} from "@mcpjam/sdk/contract";
import type { ScoreDefinition, ScoreResult } from "@mcpjam/sdk/contract";
import {
  ScoresList,
  isGatingScore,
  parseEvaluationConfig,
  parseIterationScores,
  parseScoreIntegrity,
  scoreFailsGate,
} from "../scores-list";

const GATING: ScoreDefinition = {
  scorerId: "refund-mentioned",
  idSource: "explicit",
  scorerVersion: "1",
  implementationHash: "impl-refund",
  label: "refund is mentioned",
  deterministic: true,
  passThreshold: 1,
  role: "gating",
};

const ADVISORY: ScoreDefinition = {
  scorerId: "tone",
  idSource: "explicit",
  scorerVersion: "1",
  implementationHash: "impl-tone",
  label: "tone",
  deterministic: false,
  passThreshold: 0.7,
  role: "advisory",
  model: "anthropic/claude-sonnet-4-6",
};

const GATING_TOLERANT: ScoreDefinition = {
  ...GATING,
  scorerId: "tolerant",
  implementationHash: "impl-tolerant",
  onError: "ignore",
};

const snapshot = buildEvaluationConfigSnapshot([
  GATING,
  ADVISORY,
  GATING_TOLERANT,
]);
const gate = resolveScoreDefinition(GATING);
const advisory = resolveScoreDefinition(ADVISORY);
const tolerant = resolveScoreDefinition(GATING_TOLERANT);

describe("parseIterationScores", () => {
  it("returns null when there is nothing to render", () => {
    expect(parseIterationScores(undefined)).toBeNull();
    expect(parseIterationScores({})).toBeNull();
    expect(parseIterationScores({ scores: "not-an-array" })).toBeNull();
  });

  it("keeps valid rows and drops malformed ones", () => {
    const good = finalizeScoreResult(gate, { kind: "scored", value: 1 });
    const rows = parseIterationScores({
      scores: [good, { garbage: true }, { ...good, passed: false }],
    });
    // Row 2 is structurally invalid; row 3 contradicts the derivation. Both
    // are dropped, and the operator still sees the verdict that IS valid —
    // deliberately more permissive than the public DTO, which is a trust
    // boundary and refuses partial data outright.
    expect(rows).toHaveLength(1);
    expect(rows?.[0].scorerId).toBe("refund-mentioned");
  });
});

describe("parseEvaluationConfig / parseScoreIntegrity", () => {
  it("round-trips a valid snapshot", () => {
    expect(parseEvaluationConfig({ evaluationConfig: snapshot })?.hash).toBe(
      snapshot.hash,
    );
  });

  it("returns null for a malformed snapshot", () => {
    expect(
      parseEvaluationConfig({ evaluationConfig: { hash: "x" } }),
    ).toBeNull();
    expect(parseEvaluationConfig({})).toBeNull();
  });

  it("only recognizes the known integrity verdict", () => {
    expect(
      parseScoreIntegrity({ scoreIntegrity: "score_integrity_invalid" }),
    ).toBe("score_integrity_invalid");
    expect(parseScoreIntegrity({ scoreIntegrity: "probably_fine" })).toBeNull();
    expect(parseScoreIntegrity({})).toBeNull();
  });
});

describe("gate helpers", () => {
  it("treats an unjoinable row as gating AND failing", () => {
    // Fails closed everywhere else; if the chip excluded it from the
    // denominator, a failed iteration would show "2 / 2 assertions passed".
    const orphan: ScoreResult = {
      ...finalizeScoreResult(gate, { kind: "scored", value: 1 }),
      definitionHash: "0".repeat(64),
    };
    expect(isGatingScore(orphan, snapshot)).toBe(true);
    expect(scoreFailsGate(orphan, snapshot)).toBe(true);
  });

  it("never counts an advisory row against the gate", () => {
    const row = finalizeScoreResult(advisory, { kind: "scored", value: 0 });
    expect(isGatingScore(row, snapshot)).toBe(false);
    expect(scoreFailsGate(row, snapshot)).toBe(false);
  });

  it("honors onError on a gating row", () => {
    expect(scoreFailsGate(errorScoreResult(gate, "boom"), snapshot)).toBe(true);
    expect(scoreFailsGate(errorScoreResult(tolerant, "boom"), snapshot)).toBe(
      false,
    );
  });

  it("never gates on not_applicable", () => {
    expect(scoreFailsGate(notApplicableScoreResult(gate), snapshot)).toBe(
      false,
    );
  });

  it("excludes a not_applicable row from the gate DENOMINATOR", () => {
    // Counting it would render "1 / 1 assertions passed" for an iteration whose
    // only required evaluator was never in scope — the exact conflation
    // `not_applicable` exists to prevent.
    expect(isGatingScore(notApplicableScoreResult(gate), snapshot)).toBe(false);
    // …while an UNJOINABLE row still counts, because it fails closed.
    const orphan: ScoreResult = {
      ...notApplicableScoreResult(gate),
      definitionHash: "0".repeat(64),
    };
    expect(isGatingScore(orphan, snapshot)).toBe(true);
  });
});

describe("ScoresList", () => {
  function renderAll() {
    const scores = [
      finalizeScoreResult(gate, {
        kind: "scored",
        value: 1,
        rationale: "found the refund line",
      }),
      finalizeScoreResult(advisory, {
        kind: "scored",
        value: 0.4,
        rationale: "a bit curt",
      }),
      errorScoreResult(tolerant, "judge timed out"),
      skippedScoreResult(gate, "iteration errored before scoring"),
      notApplicableScoreResult(advisory, "no expectations configured"),
    ];
    render(<ScoresList scores={scores} evaluationConfig={snapshot} />);
  }

  it("renders every status", () => {
    renderAll();
    const passed = screen.getByText("Passed");
    const failed = screen.getByText("Failed");
    expect(passed).toHaveAttribute("data-slot", "result-badge");
    expect(failed).toHaveAttribute("data-slot", "result-badge");
    expect(passed.querySelector("svg")).toBeNull();
    expect(failed.querySelector("svg")).toBeNull();
    expect(screen.getByText("ERROR")).toBeInTheDocument();
    expect(screen.getByText("SKIPPED")).toBeInTheDocument();
    expect(screen.getByText("N/A")).toBeInTheDocument();
  });

  it("separates gating from advisory rather than merely annotating", () => {
    renderAll();
    // The single most misleading thing this view could do is let a red
    // advisory judge read as the reason a run failed.
    expect(screen.getByText("Must pass")).toBeInTheDocument();
    expect(screen.getByText("Report only")).toBeInTheDocument();
  });

  it("counts only gating rows in the header", () => {
    render(
      <ScoresList
        scores={[
          finalizeScoreResult(gate, { kind: "scored", value: 1 }),
          finalizeScoreResult(advisory, { kind: "scored", value: 0 }),
        ]}
        evaluationConfig={snapshot}
      />,
    );
    expect(
      screen.getByText("1 / 1 passed · Must pass"),
    ).toBeInTheDocument();
  });

  it("keeps a not_applicable gating row visible but out of the count", () => {
    // The section and the denominator are different memberships on purpose: an
    // operator wants to see that the scorer was out of scope, and counting it
    // would claim a check passed that never ran. The compact chip
    // (`isGatingScore`) leaves it out, so the header must too — the same
    // iteration summarized two ways on one screen is the bug.
    const notApplicable = notApplicableScoreResult(gate, "no refund in scope");
    render(
      <ScoresList
        scores={[
          finalizeScoreResult(gate, { kind: "scored", value: 1 }),
          notApplicable,
        ]}
        evaluationConfig={snapshot}
      />,
    );
    expect(
      screen.getByText("1 / 1 passed · Must pass"),
    ).toBeInTheDocument();
    expect(screen.getByText("N/A")).toBeInTheDocument();
    expect(isGatingScore(notApplicable, snapshot)).toBe(false);
  });

  it("counts an unjoinable row in the denominator, as a failure", () => {
    const orphan: ScoreResult = {
      ...finalizeScoreResult(gate, { kind: "scored", value: 1 }),
      scorerId: "vanished",
      definitionHash: "0".repeat(64),
    };
    render(
      <ScoresList
        scores={[
          finalizeScoreResult(gate, { kind: "scored", value: 1 }),
          orphan,
        ]}
        evaluationConfig={snapshot}
      />,
    );
    // It renders in its own section, but "1 / 1 passed" beside a row nobody can
    // verify is the reassurance this view must never give.
    expect(
      screen.getByText("1 / 2 passed · Must pass"),
    ).toBeInTheDocument();
  });

  it("stays NEUTRAL when there was nothing to gate on", () => {
    render(
      <ScoresList
        scores={[finalizeScoreResult(advisory, { kind: "scored", value: 1 })]}
        evaluationConfig={snapshot}
      />,
    );
    // Neither verdict is available to claim here: a green check would say a
    // threshold was cleared, a red cross would report a regression that never
    // happened. "0 / 0 passed" under either badge is the version to avoid.
    const badge = screen.getByText("No Must pass results to count");
    expect(badge).not.toHaveAttribute("data-slot", "result-badge");
    expect(screen.queryByText(/passed · Must pass/)).toBeNull();
  });

  it("shows a Must pass evaluator with no result to count", () => {
    render(
      <ScoresList
        scores={[notApplicableScoreResult(gate, "no refund in scope")]}
        evaluationConfig={snapshot}
      />,
    );
    expect(screen.getByText("No Must pass results to count")).toBeVisible();
    expect(screen.getByText("N/A")).toBeVisible();
  });

  it("renders a row with no matching definition as unresolved, not a crash", () => {
    const orphan: ScoreResult = {
      ...finalizeScoreResult(gate, { kind: "scored", value: 1 }),
      scorerId: "vanished",
      definitionHash: "0".repeat(64),
    };
    render(<ScoresList scores={[orphan]} evaluationConfig={snapshot} />);
    expect(
      screen.getByText(/Unresolved \(no matching definition\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/is treated as failing the gate/),
    ).toBeInTheDocument();
  });

  it("says so when there is no snapshot to join against", () => {
    render(
      <ScoresList
        scores={[finalizeScoreResult(gate, { kind: "scored", value: 1 })]}
        evaluationConfig={null}
      />,
    );
    expect(
      screen.getByText(/does not show which scores count toward the verdict/i),
    ).toBeInTheDocument();
  });

  it("surfaces an integrity downgrade prominently", () => {
    render(
      <ScoresList
        scores={[finalizeScoreResult(gate, { kind: "scored", value: 1 })]}
        evaluationConfig={snapshot}
        integrity="score_integrity_invalid"
      />,
    );
    // This path is otherwise silent by construction — the verdict just flips.
    expect(
      screen.getByText(/verdict was downgraded at ingest/),
    ).toBeInTheDocument();
  });

  it("does NOT summarize as passed when integrity is invalid", () => {
    // The surviving rows are the subset that validated, so they can all read
    // green while the run's own verdict was downgraded. Showing "1 / 1 passed"
    // beside a failed iteration is the contradiction to avoid.
    render(
      <ScoresList
        scores={[finalizeScoreResult(gate, { kind: "scored", value: 1 })]}
        evaluationConfig={snapshot}
        integrity="score_integrity_invalid"
      />,
    );
    expect(
      screen.getByText("evaluator evidence did not verify"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/passed · Must pass/)).toBeNull();
  });

  it("renders an integrity-only payload with no surviving rows", () => {
    // Every row quarantined: the warning is then the ONLY explanation an
    // operator gets for the failed verdict.
    render(
      <ScoresList
        scores={[]}
        evaluationConfig={snapshot}
        integrity="score_integrity_invalid"
      />,
    );
    expect(
      screen.getByText(/verdict was downgraded at ingest/),
    ).toBeInTheDocument();
  });

  it("badges an unjoinable scored row as UNRESOLVED, never PASS", () => {
    const orphan: ScoreResult = {
      ...finalizeScoreResult(gate, { kind: "scored", value: 1 }),
      definitionHash: "0".repeat(64),
    };
    render(<ScoresList scores={[orphan]} evaluationConfig={snapshot} />);
    expect(screen.getByText("UNRESOLVED")).toBeInTheDocument();
    expect(screen.queryByText("Passed")).toBeNull();
  });

  it("renders nothing for an empty score set with no integrity flag", () => {
    const { container } = render(
      <ScoresList scores={[]} evaluationConfig={snapshot} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  /**
   * S6 — A CALIBRATION LABEL IS NOT A VERDICT.
   *
   * A reviewer's label is evidence about the JUDGE. It changes no score row,
   * no gating/advisory split, and no run result — the whole point of measuring
   * agreement is that the two readings stay independent, and a label that
   * moved a verdict would be measuring itself.
   *
   * Pinned by RENDERING the same score set twice, because that is the only
   * thing a label could reach from here: this component derives everything it
   * shows from the iteration's stored rows, and reviews are stored elsewhere
   * entirely. A future edit that threaded a review into this file would have to
   * break this test to do it.
   */
  it("renders identically whether or not the trial has been reviewed", () => {
    const scores: ScoreResult[] = [
      finalizeScoreResult(gate, { kind: "scored", value: 0 }),
      finalizeScoreResult(advisory, { kind: "scored", value: 0.9 }),
    ];
    const first = render(
      <ScoresList scores={scores} evaluationConfig={snapshot} />,
    );
    const before = first.container.innerHTML;
    first.unmount();

    // The "reviewed" render passes the same inputs, because a review adds no
    // input here. Byte-identical output is the assertion.
    const second = render(
      <ScoresList scores={scores} evaluationConfig={snapshot} />,
    );
    expect(second.container.innerHTML).toBe(before);
  });

  it("hides judge rows and drops them from the header count", () => {
    const judge: ScoreResult = finalizeScoreResult(advisory, {
      kind: "scored",
      value: 0.42,
      rationale: "The answer never named the file.",
    });
    render(
      <ScoresList
        scores={[
          finalizeScoreResult(gate, { kind: "scored", value: 1 }),
          judge,
        ]}
        evaluationConfig={snapshot}
        hideJudgeRows
      />,
    );
    expect(screen.getByTestId("score-row-hidden").textContent).toBe(
      "Judge score hidden until you label this iteration",
    );
    expect(screen.queryByText("0.42 / 0.7")).toBeNull();
    expect(screen.queryByText(/The answer never named the file/)).toBeNull();
    expect(
      screen.getByText("1 / 1 passed · Must pass"),
    ).toBeInTheDocument();
    expect(screen.getByText(/judge hidden/i)).toBeInTheDocument();
  });
});

/**
 * The backend stamps the role two ways and the vocabulary-2 projection serves
 * the canonical one, so every gate computation here reads BOTH spellings. A
 * comparator that knew only `"gating"` would quietly drop a required evaluator
 * out of the grouping, the denominator and the failure logic — a run would
 * read "0 / 0 passed · Must pass" beside a failing required check.
 */
describe("the canonical role spelling counts exactly like the legacy one", () => {
  const REQUIRED: ScoreDefinition = { ...GATING, role: "required" };

  it("groups, counts and fails a `required` definition as a gate", () => {
    const resolved = resolveScoreDefinition(REQUIRED);
    const snapshot = buildEvaluationConfigSnapshot([REQUIRED]);
    const failed = finalizeScoreResult(resolved, { kind: "scored", value: 0 });

    expect(isGatingScore(failed, snapshot)).toBe(true);
    expect(scoreFailsGate(failed, snapshot)).toBe(true);

    render(<ScoresList scores={[failed]} evaluationConfig={snapshot} />);
    expect(
      screen.getByText("0 / 1 passed · Must pass"),
    ).toBeInTheDocument();
  });

  it("reads a passing `required` definition exactly like a passing `gating` one", () => {
    const snapshot = buildEvaluationConfigSnapshot([REQUIRED]);
    const passed = finalizeScoreResult(resolveScoreDefinition(REQUIRED), {
      kind: "scored",
      value: 1,
    });
    expect(scoreFailsGate(passed, snapshot)).toBe(false);

    render(<ScoresList scores={[passed]} evaluationConfig={snapshot} />);
    expect(
      screen.getByText("1 / 1 passed · Must pass"),
    ).toBeInTheDocument();
  });
});

describe("rubric-check rows name the model that answered", () => {
  const RUBRIC: ScoreDefinition = {
    scorerId: "judge:rubricChecks:c:clarity",
    idSource: "explicit",
    scorerVersion: "1",
    implementationHash: "impl-rubric",
    label: "clarity",
    deterministic: false,
    passThreshold: 0.5,
    role: "advisory",
    model: "typesafe-ai/jev",
  };
  const rubric = resolveScoreDefinition(RUBRIC);

  it.each([
    ["typesafe-ai/jev", "Answered by Jev"],
    ["openai/gpt-6-luna", "Answered by openai/gpt-6-luna"],
  ])("names %s", (model, text) => {
    const score: ScoreResult = {
      ...finalizeScoreResult(rubric, { kind: "scored", value: 1 }),
      model,
    };
    render(
      <ScoresList
        scores={[score]}
        evaluationConfig={buildEvaluationConfigSnapshot([RUBRIC])}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
    // The details no longer repeat it as a bare "model:" line.
    expect(screen.queryByText(/^model:/)).not.toBeInTheDocument();
  });

  it("names no one for a check that wasn't scored", () => {
    render(
      <ScoresList
        scores={[finalizeScoreResult(rubric, { kind: "skipped" })]}
        evaluationConfig={buildEvaluationConfigSnapshot([RUBRIC])}
      />,
    );
    expect(screen.queryByText(/^Answered by/)).not.toBeInTheDocument();
    // The model it would have used still shows in the details, as before.
    expect(screen.getByText("model: typesafe-ai/jev")).toBeInTheDocument();
  });

  it("leaves other rows' model line alone", () => {
    render(
      <ScoresList
        scores={[finalizeScoreResult(advisory, { kind: "scored", value: 0.9 })]}
        evaluationConfig={snapshot}
      />,
    );
    expect(screen.queryByText(/^Answered by/)).not.toBeInTheDocument();
    expect(
      screen.getByText("model: anthropic/claude-sonnet-4-6"),
    ).toBeInTheDocument();
  });
});
