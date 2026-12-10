/**
 * `mcpjam cloud eval gate` on a run with iterations that LEFT THE RECORDING:
 * they failed after the run met a question or approval the recording had no
 * reply or rule for. The gate leaves them out of its rates, and CI must still
 * say how many and that the recording needs updating. Dropping them without a
 * word would hide a journey that changed.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import type { GateReport } from "@mcpjam/sdk";
import {
  aggregateEvalRunVerdict,
  assembleEvalRunDecisionSummary,
  resolveEvalGradingValidityPolicy,
  suiteGateReportSchema,
} from "@mcpjam/sdk/contract";
import { main } from "../src/index.js";
import {
  mergeGateReports,
  suiteGateLeftRecording,
} from "../src/lib/eval-gate.js";
import { captureProcessOutput, telemetryDisabled } from "./support/cli-run.js";

const LINE =
  "2 iterations left the recording: the journey changed; update the recording.";
const LEGACY_LINE =
  "3 iterations left the recording: the journey changed; update the recording.";

/** One case: one trial passed, two left the recording. */
const VERDICT = aggregateEvalRunVerdict({
  policy: resolveEvalGradingValidityPolicy({ minCompletionRate: 0 }),
  cases: [
    {
      caseId: "refund",
      configuredTrials: 3,
      effectivePassThreshold: 1,
      trials: [
        { status: "completed", taskVerdict: "passed" },
        { status: "left_recording" },
        { status: "left_recording" },
      ],
    },
  ],
});

const RUN = {
  id: "run-1",
  suiteId: "suite-1",
  runNumber: 1,
  status: "completed",
  result: VERDICT.verdict,
  summary: { total: 1, passed: 1, failed: 0, passRate: 1 },
  source: "api",
  notes: null,
  createdAt: 1,
  completedAt: 2,
  verdictPolicyVersion: 2,
  verdictSummary: VERDICT,
};

/**
 * A run with no verdict summary, like one of a suite made with `cloud eval
 * create`, which keeps the legacy verdict. Its pass rate leaves out the three
 * iterations that left the recording, so only its iterations can count them.
 */
const LEGACY_RUN = {
  id: "run-legacy",
  suiteId: "suite-1",
  runNumber: 2,
  status: "completed",
  result: "passed",
  summary: { total: 3, passed: 3, failed: 0, passRate: 1 },
  source: "api",
  notes: null,
  createdAt: 1,
  completedAt: 2,
};

const iteration = (
  iterationNumber: number,
  status: string,
  result: string
) => ({
  id: `iter-${iterationNumber}`,
  testCaseId: "case-1",
  title: "Refund",
  iterationNumber,
  status,
  result,
  model: null,
  provider: null,
  startedAt: 1,
  durationMs: 10,
  tokensUsed: null,
  usage: null,
  actualToolCalls: [],
  expectedToolCalls: [],
  error: null,
});

const LEGACY_ITERATIONS = [
  ...[1, 2, 3].map((n) => iteration(n, "completed", "passed")),
  ...[4, 5, 6].map((n) => iteration(n, "left_recording", "failed")),
];

const RUNS: Record<string, { run: object; iterations: object[] }> = {
  "run-1": { run: RUN, iterations: [] },
  "run-legacy": { run: LEGACY_RUN, iterations: LEGACY_ITERATIONS },
};

const PROJECT = {
  id: "proj-alpha",
  name: "Alpha",
  description: null,
  icon: null,
  organizationId: "org-1",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};

/** Just the reads `eval gate` makes; every other path is a 404. */
async function startFixture(): Promise<{
  baseUrl: string;
  paths: string[];
  close: () => Promise<void>;
}> {
  const paths: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://fixture").pathname;
    paths.push(path);
    res.setHeader("content-type", "application/json");
    const [, runId, resource] =
      /^\/api\/v1\/projects\/proj-alpha\/eval-runs\/([^/]+)(?:\/(.+))?$/.exec(
        path
      ) ?? [];
    const fixture = runId ? RUNS[runId] : undefined;
    if (path === "/api/v1/projects") {
      res.end(JSON.stringify({ items: [PROJECT] }));
    } else if (fixture && resource === undefined) {
      res.end(JSON.stringify(fixture.run));
    } else if (fixture && resource === "iterations") {
      res.end(JSON.stringify({ items: fixture.iterations }));
    } else if (runId === "run-legacy" && resource === "decision-summary") {
      // A deployment that serves the summary, as the one QA ran against did.
      res.end(
        JSON.stringify(
          assembleEvalRunDecisionSummary({
            projectId: "proj-alpha",
            run: LEGACY_RUN,
            iterations: LEGACY_ITERATIONS,
            page: { complete: true },
          })
        )
      );
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ code: "NOT_FOUND", message: "not found" }));
    }
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture server has no address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    paths,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

async function gate(format: "human" | "json", runId = "run-1") {
  const fixture = await startFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "eval",
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          runId,
          "--min-pass-rate-percent",
          "100",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          format,
        ],
        { telemetry: telemetryDisabled }
      )
    );
    return { ...run, paths: fixture.paths };
  } finally {
    await fixture.close();
  }
}

test("the gate summary says how many iterations left the recording", async () => {
  // A pass-rate gate reads no iterations, so the count comes from the run's
  // own verdict. The gate still passes: these say nothing about the server.
  const run = await gate("human");
  assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
  assert.match(run.stderr, /^Gate: PASSED/m);
  assert.ok(run.stderr.includes(`  ${LINE}\n`), run.stderr);
});

test("the JSON gate report carries the count", async () => {
  const run = await gate("json");
  assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
  const body = JSON.parse(run.stdout) as { gate: GateReport };
  assert.equal(body.gate.leftRecording, 2);
});

test("a run with no verdict summary gets the line from its iterations", async () => {
  const run = await gate("human", "run-legacy");
  assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
  assert.match(
    run.stderr,
    /^ {2}PASS minimumPassRate: 3\/3 iterations passed/m
  );
  assert.ok(run.stderr.includes(`  ${LEGACY_LINE}\n`), run.stderr);
  // The decision summary is assembled from the same walk: one read of the
  // iterations, and no second read of the summary.
  assert.match(
    run.stderr,
    /Refund \(case-1, iteration 4\) — left the recording/
  );
  const reads = run.paths.filter((path) =>
    path.startsWith("/api/v1/projects/")
  );
  assert.deepEqual(reads, [
    "/api/v1/projects/proj-alpha/eval-runs/run-legacy",
    "/api/v1/projects/proj-alpha/eval-runs/run-legacy/iterations",
    "/api/v1/projects/proj-alpha/eval-runs/run-legacy/gate",
  ]);
});

test("the JSON gate report carries the count for a run with no verdict summary", async () => {
  const run = await gate("json", "run-legacy");
  assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
  const body = JSON.parse(run.stdout) as { gate: GateReport };
  assert.equal(body.gate.leftRecording, 3);
});

test("a --baseline merge keeps the gated run's own count", () => {
  const threshold: GateReport = {
    outcome: "passed",
    verdicts: [],
    scoreIntegrity: "valid",
    leftRecording: 2,
  };
  // The comparison's count sums the baseline in; it is not this run's.
  const comparative: GateReport = { ...threshold, leftRecording: 5 };
  assert.equal(mergeGateReports(threshold, comparative).leftRecording, 2);
});

test("the stored suite gate's count stands in when the run has none", () => {
  // Both comparative rules count this run's side over the same iterations.
  const condition = (name: string) => ({
    condition: name,
    status: "passed",
    message: "held",
    leftRecording: { subject: 2, baseline: 4 },
  });
  const report = suiteGateReportSchema.parse({
    schemaVersion: 1,
    evaluatorVersion: 1,
    policy: { maximumPassRateDrop: 0.1, noDeterministicRegressions: true },
    policyHash: "hash",
    outcome: "passed",
    conditions: [
      condition("maximumPassRateDrop"),
      condition("noDeterministicRegressions"),
    ],
  });
  assert.equal(suiteGateLeftRecording(report), 2);
  assert.equal(suiteGateLeftRecording(undefined), 0);
});
