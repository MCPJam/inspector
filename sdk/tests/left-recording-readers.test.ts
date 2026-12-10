import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluateCompareGates } from "../src/compare-gates.js";
import {
  assembleEvalRunDecisionSummary,
  DECISION_SUMMARY_LEFT_RECORDING_NEXT_ACTION,
  suiteGateReportSchema,
  type EvalRunDecisionAssemblyInput,
} from "../src/contract/index.js";
import { formatEvalRunDecisionSummary } from "../src/eval-decision-summary.js";
import {
  evaluateGates,
  formatGateReport,
  gateInputFromPlatformRun,
} from "../src/gates.js";

/**
 * The SDK's readers of `left_recording` (KES-1125): an iteration that failed
 * after its run left the recorded script. Its failure is the journey's, so the
 * gates leave it out and say how many, and a summary tells the reader to look
 * at the case rather than the server.
 */

const run = {
  id: "run_1",
  suiteId: "s",
  runNumber: 1,
  status: "completed",
  result: "passed",
  summary: { total: 2, passed: 2 },
  source: "ui",
  notes: null,
  createdAt: 0,
  completedAt: 1,
  scoreIntegrity: "valid",
} as const;

const definition = {
  scorerId: "refund",
  idSource: "explicit",
  scorerVersion: "1",
  implementationHash: "impl-refund",
  deterministic: true,
  passThreshold: 1,
  role: "gating",
} as const;

const row = (passed: boolean) => ({
  scorerId: "refund",
  definitionHash: "",
  status: "scored",
  value: passed ? 1 : 0,
  passed,
});

describe("gates read left_recording iterations", () => {
  const built = () =>
    gateInputFromPlatformRun(run as never, {
      complete: true,
      items: [
        { id: "i1", status: "completed", tokensUsed: 10, scores: [row(true)] },
        {
          id: "i2",
          status: "left_recording",
          tokensUsed: 7,
          scores: [row(false)],
        },
      ].map((item) => ({
        ...item,
        evaluationConfig: { definitions: [definition] },
      })) as never,
    });

  it("leave their scores out, keep what they spent and say how many", () => {
    const input = built();
    expect(input.leftRecording).toBe(1);
    expect(input.scores).toHaveLength(1);
    expect(input.totals?.tokens).toBe(17);

    const report = evaluateGates(input, { noGatingScoreErrors: true });
    expect(report.leftRecording).toBe(1);
    expect(formatGateReport(report)).toContain(
      "1 iteration left the recording: the journey changed; update the recording."
    );
  });

  it("are counted from the run's verdict when the gate reads no iterations", () => {
    // A pass-rate-only gate never walks the iterations; the verdict's own
    // exclusions still say how many left the recording.
    const excluded = (leftRecording: number) => ({
      passRate: { exclusions: { leftRecording } },
    });
    const input = gateInputFromPlatformRun({
      ...run,
      verdictSummary: { cases: [excluded(2), excluded(1)] },
    } as never);
    expect(input.leftRecording).toBe(3);

    const report = evaluateGates(input, { minimumPassRate: 1 });
    expect(report.outcome).toBe("passed");
    expect(formatGateReport(report)).toContain(
      "3 iterations left the recording: the journey changed; update the recording."
    );
  });

  it("are left out of both sides of a comparison and counted", () => {
    const side = built();
    const report = evaluateCompareGates(
      {
        base: side,
        compare: side,
        deterministicScoreRegressions: [],
        scoreDeltasAvailable: true,
        caseSetChanged: false,
        scenarioConfigChanged: false,
        evaluationConfigChanged: false,
        iterationWeightingEqual: true,
      },
      { noDeterministicRegressions: true }
    );
    expect(report.outcome).toBe("passed");
    expect(report.leftRecording).toBe(2);
  });

  it("are counted on a hosted suite gate's comparative rule", () => {
    const report = {
      schemaVersion: 1,
      evaluatorVersion: 1,
      policy: { maximumPassRateDrop: 0.1 },
      policyHash: "hash",
      outcome: "passed",
      conditions: [
        {
          condition: "maximumPassRateDrop",
          status: "passed",
          message:
            "pass rate held (left out 2 iteration(s) that left the recording: 1 in this run, 1 in the baseline)",
          leftRecording: { subject: 1, baseline: 1 },
        },
      ],
    };
    expect(suiteGateReportSchema.safeParse(report).success).toBe(true);
  });
});

describe("a decision summary reads a left_recording iteration", () => {
  const corpus = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          "./fixtures/eval-run-decision-summary-fixtures.json",
          import.meta.url
        )
      ),
      "utf8"
    )
  ) as {
    cases: Array<{ __name: string; input: EvalRunDecisionAssemblyInput }>;
  };

  it("tells the reader to update the case, and names the outcome", () => {
    const input = structuredClone(
      corpus.cases.find(
        (entry) => entry.__name === "policy-block-is-not-a-failure"
      )!.input
    ) as EvalRunDecisionAssemblyInput & {
      iterations: Array<Record<string, unknown>>;
    };
    input.iterations[0]!.status = "left_recording";
    input.iterations[0]!.result = "failed";

    const summary = assembleEvalRunDecisionSummary(input);
    const item = summary.diagnostics.items[0]!;
    expect(item.status).toBe("left_recording");
    expect(item.nextAction).toBe(DECISION_SUMMARY_LEFT_RECORDING_NEXT_ACTION);
    expect(formatEvalRunDecisionSummary(summary)).toContain(
      "— left the recording"
    );
  });
});
