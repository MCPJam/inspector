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
  close: () => Promise<void>;
}> {
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://fixture").pathname;
    res.setHeader("content-type", "application/json");
    const runPath = "/api/v1/projects/proj-alpha/eval-runs/run-1";
    if (path === "/api/v1/projects") {
      res.end(JSON.stringify({ items: [PROJECT] }));
    } else if (path === runPath) {
      res.end(JSON.stringify(RUN));
    } else if (path === `${runPath}/iterations`) {
      res.end(JSON.stringify({ items: [] }));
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

async function gate(format: "human" | "json") {
  const fixture = await startFixture();
  try {
    return await captureProcessOutput(() =>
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
          "run-1",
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
