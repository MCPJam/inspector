/**
 * The run-level gate and verdict behind the `gate` run option.
 *
 * `EvalSuite.run`, `runWithClient` and a standalone `EvalTest.run` call into
 * this module after a run: it decides the gate with the same engine as
 * `assertGate`, prints a short verdict naming the failed tests, and marks the
 * process as failed. It never alters the results it reads.
 */
import type { EvalRunResult, EvalTest, IterationResult } from "./EvalTest.js";
import { countsAsSuccess } from "./EvalTest.js";
import type { EvalSelectionManifest } from "./eval-selection.js";
import type {
  EvaluationConfigSnapshot,
  ResolvedScoreDefinition,
} from "./contract/types.js";
import { definitionHash, evaluationConfigHash } from "./contract/derive.js";
import { isRequiredRole } from "./predicates/policy.js";
import {
  evaluateGates,
  type GateInput,
  type GatePolicy,
  type GateReport,
} from "./gates.js";

/** One test as the verdict lists it. */
export type VerdictCase = {
  name: string;
  result: EvalRunResult;
  /** Tool names the test declared in `expectedToolCalls`, when it did. */
  expectedTools?: string[];
};

const MAX_REASONS_SHOWN = 3;
const MAX_REASON_CHARS = 200;
const NO_GATE_HINT =
  "No pass threshold set, so this run cannot fail CI. Add gate: { minimumPassRate: 0.9 } to run().";

/** The suite's tests that produced a result, in run order. */
export function verdictCases(
  tests: ReadonlyMap<string, EvalTest>,
  results: ReadonlyMap<string, EvalRunResult>
): VerdictCase[] {
  return [...tests].flatMap(([name, test]) => {
    const result = results.get(name);
    if (!result) return [];
    const expected = test.getConfig().expectedToolCalls ?? [];
    return [
      {
        name,
        result,
        ...(expected.length
          ? { expectedTools: expected.map((call) => call.toolName) }
          : {}),
      },
    ];
  });
}

/** Merge per-test scorer definitions the way `gateInputFromSuiteResult` does. */
export function mergeEvaluationConfigs(
  snapshots: readonly (EvaluationConfigSnapshot | undefined)[]
): EvaluationConfigSnapshot | undefined {
  const byHash = new Map<string, ResolvedScoreDefinition>();
  for (const snapshot of snapshots)
    for (const definition of snapshot?.definitions ?? [])
      byHash.set(definitionHash(definition), definition);
  const definitions = [...byHash.values()];
  if (definitions.length === 0) return undefined;
  return { hash: evaluationConfigHash(definitions), definitions };
}

/**
 * Reject a policy that could only end in a usage error or a gate that can
 * never be decided, before any iteration spends time or money.
 */
export function preflightRunGate(
  policy: GatePolicy,
  context: {
    selection?: EvalSelectionManifest;
    evaluationConfig?: EvaluationConfigSnapshot;
  }
): void {
  const thresholds = Object.entries(policy).filter(
    ([key, value]) => key !== "selectionScope" && value !== undefined
  );
  if (thresholds.length === 0)
    throw new TypeError(
      "gate sets no threshold, so it can never fail. Add one, for example gate: { minimumPassRate: 0.9 }."
    );
  if (policy.maximumCostUsd !== undefined)
    throw new TypeError(
      "gate.maximumCostUsd cannot be checked on an SDK run, which records no cost. Remove it, or gate cost on the run in MCPJam."
    );
  if (
    context.selection?.scope === "selected" &&
    policy.selectionScope !== "selected"
  )
    throw new TypeError(
      'This run covers only some of the suite\'s tests, so a full-suite gate cannot judge it. Set gate.selectionScope to "selected" or run every test.'
    );
  const report = evaluateGates(
    {
      iterations: { total: 0, passed: 0 },
      evaluationConfig: context.evaluationConfig,
    },
    policy
  );
  const problems = report.verdicts.filter(
    (verdict) => verdict.status === "usage_error"
  );
  if (problems.length > 0)
    throw new TypeError(
      `gate is invalid: ${problems
        .map((verdict) => `${verdict.gate}: ${verdict.message}`)
        .join("; ")}`
    );
}

/** Decide the gate. A throw becomes a `usage_error` report, so results survive. */
export function decideRunGate(
  input: GateInput,
  policy: GatePolicy
): GateReport {
  try {
    return evaluateGates(input, policy);
  } catch (error) {
    return {
      outcome: "usage_error",
      verdicts: [
        {
          gate: "gate",
          status: "usage_error",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
      scoreIntegrity: "unknown",
    };
  }
}

/** Mark the process failed unless the gate passed. Never lowers an existing code. */
export function applyRunGateExitCode(report: GateReport | undefined): void {
  if (!report || report.outcome === "passed" || report.outcome === "waived")
    return;
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
}

/**
 * One gate for a multi-client launch: every client's gate lines, named by
 * client, plus an undecidable line for each client that never ran.
 */
export function combineClientGates(
  ran: readonly (readonly [client: string, report: GateReport | undefined])[],
  failed: readonly (readonly [client: string, message: string])[]
): GateReport {
  const verdicts = [
    ...ran.flatMap(([client, report]) =>
      (report?.verdicts ?? []).map((verdict) => ({
        ...verdict,
        gate: `${client} / ${verdict.gate}`,
      }))
    ),
    ...failed.map(([client, message]) => ({
      gate: `${client} / run`,
      status: "non_gateable" as const,
      message: `the client did not run: ${message}`,
    })),
  ];
  const outcomes = [
    ...ran.map(([, report]) => report?.outcome ?? "incomplete"),
    ...failed.map(() => "incomplete" as const),
  ];
  const outcome = (
    ["usage_error", "failed", "incomplete", "waived"] as const
  ).find((candidate) => outcomes.includes(candidate));
  return {
    outcome: outcome ?? "passed",
    verdicts,
    scoreIntegrity: "unknown",
  };
}

/** Print the verdict unless the caller asked for no summary. */
export function printEvalRunVerdict(
  cases: readonly VerdictCase[],
  report: GateReport | undefined,
  summary: "none" | "table" | undefined,
  heading?: string
): void {
  if (summary === "none") return;
  try {
    const verdict = formatEvalRunVerdict(cases, report);
    console.log(heading ? `${heading}\n${verdict}` : verdict);
  } catch (error) {
    console.warn(
      `Could not print the eval verdict: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

const OUTCOME_WORD: Record<GateReport["outcome"], string> = {
  passed: "PASSED",
  failed: "FAILED",
  incomplete: "INCOMPLETE",
  usage_error: "GATE ERROR",
  waived: "WAIVED",
};

const RATE_GATES = /^(minimumPassRate|minimumScorerPassRate)/;

export function formatEvalRunVerdict(
  cases: readonly VerdictCase[],
  report?: GateReport
): string {
  let total = 0;
  let passed = 0;
  let cancelled = 0;
  let timedOut = 0;
  let failedTests = 0;
  const caseLines: string[] = [];
  for (const entry of cases) {
    const details = entry.result.iterationDetails;
    total += details.length;
    passed += details.filter(countsAsSuccess).length;
    const caseCancelled = details.filter((d) => d.status === "cancelled");
    const caseTimedOut = details.filter((d) => d.status === "timed_out");
    cancelled += caseCancelled.length;
    timedOut += caseTimedOut.length;
    const failed = details.filter(
      (d) =>
        !countsAsSuccess(d) &&
        d.status !== "cancelled" &&
        d.status !== "timed_out"
    );
    if (failed.length > 0) failedTests += 1;
    caseLines.push(
      ...formatCase(entry, failed, caseCancelled.length, caseTimedOut.length)
    );
  }

  const rate =
    total > 0
      ? ` (${passed}/${total} iterations passed, ${percent(passed / total)})`
      : " (no iterations ran)";
  const noun = cases.length === 1 ? "test" : "tests";
  const tests =
    failedTests > 0
      ? `${failedTests} of ${cases.length} ${noun} failed`
      : cancelled + timedOut > 0
        ? "no tests failed"
        : `all ${cases.length} ${noun} passed`;
  const partial =
    cancelled + timedOut > 0
      ? ` — PARTIAL: ${[
          cancelled ? `${cancelled} cancelled` : "",
          timedOut ? `${timedOut} timed out` : "",
        ]
          .filter(Boolean)
          .join(", ")}`
      : "";
  const lines = [
    `Eval verdict: ${report ? `${OUTCOME_WORD[report.outcome]} — ` : ""}${tests}${rate}${partial}`,
  ];
  if (report)
    for (const verdict of report.verdicts)
      lines.push(
        `  Gate ${verdict.gate}: ${verdict.status} — ${clean(verdict.message)}${
          verdict.threshold === undefined
            ? ""
            : ` (required ${RATE_GATES.test(verdict.gate) ? percent(verdict.threshold) : verdict.threshold})`
        }`
      );
  else lines.push(`  ${NO_GATE_HINT}`);
  lines.push(...caseLines);
  return lines.join("\n");
}

function formatCase(
  entry: VerdictCase,
  failed: readonly IterationResult[],
  cancelled: number,
  timedOut: number
): string[] {
  const details = entry.result.iterationDetails;
  const mark =
    failed.length > 0 ? "FAIL" : cancelled + timedOut > 0 ? "PART" : "PASS";
  const extra = [
    cancelled ? `${cancelled} cancelled` : "",
    timedOut ? `${timedOut} timed out` : "",
  ].filter(Boolean);
  const lines = [
    `  ${mark} ${clean(entry.name)}  ${details.filter(countsAsSuccess).length}/${details.length} passed${extra.length ? `, ${extra.join(", ")}` : ""}`,
  ];
  if (failed.length === 0) return lines;

  const used = [
    ...new Set(
      failed.flatMap((iteration) =>
        (iteration.prompts ?? []).flatMap((prompt) => prompt.toolsCalled())
      )
    ),
  ];
  const usedText = used.length ? used.map(clean).join(", ") : "none";
  lines.push(
    entry.expectedTools?.length
      ? `       expected tools: ${entry.expectedTools.map(clean).join(", ")} · used: ${usedText}`
      : `       used tools: ${usedText}`
  );

  const byHash = new Map(
    (entry.result.evaluationConfig?.definitions ?? []).map((definition) => [
      definitionHash(definition),
      definition,
    ])
  );
  // One line per distinct reason, naming every iteration that failed for it.
  const byReason = new Map<string, number[]>();
  for (const iteration of failed) {
    const reason = failureReason(iteration, byHash);
    const numbers = byReason.get(reason) ?? [];
    numbers.push(details.indexOf(iteration) + 1);
    byReason.set(reason, numbers);
  }
  const groups = [...byReason];
  for (const [reason, numbers] of groups.slice(0, MAX_REASONS_SHOWN))
    lines.push(
      `       ${numbers.length === 1 ? "iteration" : "iterations"} ${formatRanges(numbers)}: ${reason}`
    );
  if (groups.length > MAX_REASONS_SHOWN) {
    const hidden = groups
      .slice(MAX_REASONS_SHOWN)
      .reduce((sum, [, numbers]) => sum + numbers.length, 0);
    lines.push(
      `       … ${hidden} more failed ${hidden === 1 ? "iteration" : "iterations"} with other reasons`
    );
  }
  return lines;
}

/** `[1, 2, 3, 5]` → `"1–3, 5"`. */
function formatRanges(numbers: readonly number[]): string {
  const parts: string[] = [];
  const [first] = numbers;
  if (first === undefined) return "";
  let start = first;
  let previous = start;
  for (const value of [...numbers.slice(1), Number.NaN]) {
    if (value === previous + 1) {
      previous = value;
      continue;
    }
    parts.push(start === previous ? `${start}` : `${start}–${previous}`);
    start = value;
    previous = value;
  }
  return parts.join(", ");
}

function failureReason(
  iteration: IterationResult,
  byHash: ReadonlyMap<string, ResolvedScoreDefinition>
): string {
  const reasons = (iteration.scores ?? [])
    .filter(
      (score) =>
        isRequiredRole(byHash.get(score.definitionHash)?.role) &&
        ((score.status === "scored" && score.passed === false) ||
          score.status === "error")
    )
    .map((score) => {
      const why = score.rationale ?? score.error;
      return why ? `${score.scorerId} — ${clean(why)}` : score.scorerId;
    });
  if (reasons.length > 0) return reasons.join("; ");
  if (iteration.error) return clean(iteration.error);
  return "a gating check failed";
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function clean(value: string): string {
  const flat = value.replace(/[\r\n\t\u001b]+/g, " ").trim();
  return flat.length > MAX_REASON_CHARS
    ? `${flat.slice(0, MAX_REASON_CHARS - 1)}…`
    : flat;
}
