/**
 * A fake MCPJam backend. It serves the two endpoints every eval run calls
 * (start-run once per run, pay-iteration once per iteration) and the
 * reporting endpoints behind `reportEvalResults`, `createEvalRunReporter` and
 * `uploadEvalArtifact`: `capabilities`, the one-shot `report`, the chunked
 * `runs/start` → `runs/iterations` → `runs/finalize`, `runs/evaluations` and
 * `artifacts`. Each answers the smallest body the SDK's validators accept,
 * with ids like `suite_1` and `run_1` and a summary counted from the results
 * it was sent.
 *
 * Point the SDK at it with `MCPJAM_BASE_URL` (or `baseUrl`) and an `sk_` key
 * in `MCPJAM_API_KEY`; a reporting request without one gets a 401.
 * `GET /__calls` returns `calls`, and `POST /__fail-next` with
 * `{"status": 500, "times": 1}` does what `failNext` does, for a caller in
 * another process.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** One reporting request: its path after `/eval-ingest/`, what it sent and the status it got. */
export type FakeMcpjamReport = {
  path: string;
  project: string;
  status: number;
  /** Parsed JSON, or the raw text of an `artifacts` upload. */
  body: unknown;
};

/** Enough for both upload paths, run metadata, advisory evaluations and explicit termination. */
export const FAKE_MCPJAM_CAPABILITIES = {
  evalsRunMetadata: 1,
  evalsRunEvaluations: 1,
  evalsRunTermination: 1,
} as const;

const REPORTING_PATHS = new Set([
  "capabilities",
  "report",
  "runs/start",
  "runs/iterations",
  "runs/finalize",
  "runs/evaluations",
  "artifacts",
]);

/** The backend's default suite-wide threshold, in percent, for a run sent no `passCriteria`. */
const DEFAULT_MINIMUM_PASS_RATE = 70;

type Answer = { status: number; body: Record<string, unknown> };

type Run = {
  suiteId: string;
  runId: string;
  projectId: string;
  minimumPassRate: number;
  /** `passed` for each stored iteration, keyed by `externalIterationId`. */
  results: Map<string, boolean>;
  end?: { status: string; result: string };
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const ok = (body: Record<string, unknown>): Answer => ({
  status: 200,
  body: { ok: true, ...body },
});

/** The runs and suites the reporting endpoints have filed, and their answers. */
function createReportingLedger() {
  const suites = new Map<string, string>();
  const runs = new Map<string, Run>();
  const runsByExternalId = new Map<string, Run>();
  let artifactCount = 0;

  const summarize = (run: Run) => {
    const total = run.results.size;
    const passed = [...run.results.values()].filter(Boolean).length;
    const passRate = total > 0 ? passed / total : 1;
    return { total, passed, failed: total - passed, passRate };
  };

  const describe = (run: Run) =>
    ok({
      suiteId: run.suiteId,
      runId: run.runId,
      projectId: run.projectId,
      status: run.end?.status ?? "running",
      result: run.end?.result ?? "pending",
      summary: summarize(run),
    });

  /** The run for this `externalRunId`, so a retried upload lands on the same one. */
  const open = (project: string, request: Record<string, unknown>) => {
    const externalKey = `${project}\n${String(request.externalRunId)}`;
    const existing = runsByExternalId.get(externalKey);
    if (existing) return { run: existing, reused: true };
    const suiteKey = `${project}\n${String(request.suiteName)}`;
    const suiteId = suites.get(suiteKey) ?? `suite_${suites.size + 1}`;
    suites.set(suiteKey, suiteId);
    const minimumPassRate = asRecord(request.passCriteria).minimumPassRate;
    const run: Run = {
      suiteId,
      runId: `run_${runs.size + 1}`,
      projectId: project,
      minimumPassRate:
        typeof minimumPassRate === "number"
          ? minimumPassRate
          : DEFAULT_MINIMUM_PASS_RATE,
      results: new Map(),
    };
    runs.set(run.runId, run);
    runsByExternalId.set(externalKey, run);
    return { run, reused: false };
  };

  /** Stores new iterations; a repeated id, or any iteration for an ended run, is skipped. */
  const append = (run: Run, results: unknown[]) => {
    let inserted = 0;
    for (const result of run.end ? [] : results) {
      const { externalIterationId, passed } = asRecord(result);
      const id =
        typeof externalIterationId === "string"
          ? externalIterationId
          : `${run.runId}-${run.results.size + 1}`;
      if (run.results.has(id)) continue;
      run.results.set(id, passed === true);
      inserted += 1;
    }
    return {
      inserted,
      skipped: results.length - inserted,
      total: run.results.size,
    };
  };

  const end = (run: Run, terminalStatus: unknown) => {
    if (run.end) return;
    if (terminalStatus === "cancelled" || terminalStatus === "timed_out") {
      run.end = { status: terminalStatus, result: "inconclusive" };
      return;
    }
    const { passRate } = summarize(run);
    run.end = {
      status: "completed",
      result: passRate * 100 >= run.minimumPassRate ? "passed" : "failed",
    };
  };

  return (path: string, project: string, body: unknown): Answer => {
    const request = asRecord(body);
    if (path === "capabilities")
      return ok({ capabilities: FAKE_MCPJAM_CAPABILITIES });
    if (path === "artifacts")
      return ok({ storageId: `storage_${++artifactCount}` });
    if (path === "report" || path === "runs/start") {
      const { run, reused } = open(project, request);
      if (path === "report") {
        append(run, asList(request.results));
        end(run, undefined);
      }
      const answer = describe(run);
      return { ...answer, body: { ...answer.body, reused } };
    }
    const run = runs.get(String(request.runId));
    if (!run || run.projectId !== project)
      return {
        status: 404,
        body: { ok: false, error: `No run ${String(request.runId)}` },
      };
    if (path === "runs/iterations")
      return ok(append(run, asList(request.results)));
    if (path === "runs/finalize") {
      end(run, request.terminalStatus);
      return describe(run);
    }
    return ok({
      runId: run.runId,
      persistedCases: asList(request.evaluations).length,
    });
  };
}

export async function startFakeMcpjam() {
  const calls = {
    startRuns: 0,
    payments: 0,
    other: [] as string[],
    reports: [] as FakeMcpjamReport[],
  };
  const failures: number[] = [];
  /** Answer the next `times` reporting requests with `status` and an error body. */
  const failNext = (status: number, times = 1) => {
    if (!Number.isInteger(status) || status < 400 || status > 599)
      throw new RangeError(`failNext needs a 4xx or 5xx status, got ${status}`);
    if (!Number.isInteger(times) || times < 1)
      throw new RangeError(`failNext needs a positive count, got ${times}`);
    for (let index = 0; index < times; index++) failures.push(status);
  };
  const answerReport = createReportingLedger();

  const route = (req: http.IncomingMessage, body: unknown): Answer => {
    const parsed = asRecord(body);
    const url = req.url ?? "/";
    if (req.method === "GET" && url === "/__calls")
      return { status: 200, body: calls };
    if (req.method === "POST" && url === "/__fail-next") {
      failNext(Number(parsed.status), Number(parsed.times ?? 1));
      return ok({ pending: failures.length });
    }
    const project = decodeURIComponent(
      /\/projects\/([^/]+)\//.exec(url)?.[1] ?? "default"
    );
    const suffix = /\/eval-ingest\/([^?]+)/.exec(url)?.[1];
    if (suffix === "start-run") {
      calls.startRuns += 1;
      return ok({
        runStartId: parsed.runStartId,
        organizationId: "fixture-org",
        projectId: project,
      });
    }
    if (suffix === "pay-iteration") {
      calls.payments += 1;
      return ok({
        runStartId: parsed.runStartId,
        iterationKey: parsed.iterationKey,
        paymentId: `pay_${randomUUID()}`,
        billableSteps: parsed.billableSteps,
      });
    }
    if (req.method === "POST" && suffix && REPORTING_PATHS.has(suffix)) {
      const injected = failures.length > 0 ? failures.shift() : undefined;
      const answer = !/^Bearer sk_/.test(req.headers.authorization ?? "")
        ? { status: 401, body: { ok: false, error: "Expected an sk_ API key" } }
        : injected !== undefined
          ? {
              status: injected,
              body: { ok: false, error: `Injected failure (${injected})` },
            }
          : answerReport(suffix, project, body);
      calls.reports.push({
        path: suffix,
        project,
        status: answer.status,
        body,
      });
      return answer;
    }
    calls.other.push(`${req.method} ${url}`);
    return {
      status: 404,
      body: { ok: false, error: "Not served by the fixture" },
    };
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let answer: Answer;
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        const type = req.headers["content-type"] ?? "";
        const isJson = !type || type.includes("json");
        answer = route(req, raw && isJson ? JSON.parse(raw) : raw);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        answer = { status: 400, body: { ok: false, error: message } };
      }
      res.writeHead(answer.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    failNext,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
