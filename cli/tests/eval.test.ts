import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  EVAL_RUN_DECISION_SUMMARY_SCHEMA_VERSION,
  evalRunDecisionSummarySchema,
} from "@mcpjam/sdk";
import { evalStageAnalyticsSchema } from "@mcpjam/sdk/contract";
import type { PlatformRunCompare } from "@mcpjam/sdk/platform";
import { main } from "../src/index.js";
import { formatDisclosureNotice } from "../src/lib/disclosure-notice.js";

/**
 * One materialized stage-analytics document, read from the SHARED golden
 * fixture rather than hand-written here.
 *
 * A trimmed copy was the first attempt and it did not validate: it dropped
 * `sourceIterationCount` and the per-stage `reasons`, and its document totals
 * disagreed with the `overall` slice it kept. Serving a document the contract
 * would reject means the CLI test proves the command routes SOMETHING, not
 * that it routes the document callers actually get. The ids are the only
 * override, so the fixture matches this file's run and suite.
 */
const STAGE_ANALYTICS_DOCUMENT = {
  ...(JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          "../../sdk/tests/fixtures/stage-analytics-golden.json",
          import.meta.url
        )
      ),
      "utf8"
    )
  ) as Record<string, unknown>),
  runId: "run-failed",
  suiteId: "suite-1",
};

// The guard the trimmed copy lacked: a fixture that stops satisfying the
// contract fails HERE, not silently at whatever reads it.
{
  const parsed = evalStageAnalyticsSchema.safeParse(STAGE_ANALYTICS_DOCUMENT);
  if (!parsed.success) {
    throw new Error(
      `STAGE_ANALYTICS_DOCUMENT does not satisfy evalStageAnalyticsSchema: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`
    );
  }
}

const telemetryDisabled = {
  env: {
    ...process.env,
    MCPJAM_TELEMETRY_DISABLED: "1",
  },
};

async function captureProcessOutput<T>(fn: () => Promise<T>): Promise<{
  result: T;
  stdout: string;
  stderr: string;
}> {
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  let stdout = "";
  let stderr = "";

  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stdout += chunk;
      return true;
    }
    return (originalStdoutWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stderr += chunk;
      return true;
    }
    return (originalStderrWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stderr.write;

  try {
    const result = await fn();
    return { result, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

const PROJECTS = [
  {
    id: "proj-alpha",
    name: "Alpha",
    description: null,
    icon: null,
    organizationId: "org-1",
    visibility: null,
    createdAt: 1,
    updatedAt: 200,
  },
];

const SERVERS = [
  {
    id: "srv-ready",
    projectId: "proj-alpha",
    name: "Ready Server",
    enabled: true,
    transportType: "http",
    url: "https://ready.example.com/mcp",
    useOAuth: false,
    hasClientSecret: false,
    createdAt: null,
    updatedAt: null,
  },
  {
    id: "srv-stdio",
    projectId: "proj-alpha",
    name: "Stdio Server",
    enabled: true,
    transportType: "stdio",
    url: null,
    useOAuth: false,
    hasClientSecret: false,
    createdAt: null,
    updatedAt: null,
  },
];

const ENVIRONMENTS = [
  {
    id: "env-staging",
    projectId: "proj-alpha",
    name: "Staging",
    hostId: "host-1",
    revision: 4,
    archived: false,
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: "env-prod",
    projectId: "proj-alpha",
    name: "Prod",
    hostId: "host-1",
    revision: 2,
    archived: false,
    createdAt: 1,
    updatedAt: 2,
  },
];

const STEP_RESULTS = [
  { stepId: "s1", stepIndex: 0, kind: "prompt", status: "ok", reason: null },
  {
    stepId: "s2",
    stepIndex: 1,
    kind: "assert",
    status: "fail",
    reason: "clear-cart never called",
    evidence: { screenshotUrl: "https://blob/s2.png", source: "scripted" },
  },
];

const TRACE = {
  traceVersion: 1,
  messages: [{ role: "user", content: "hi" }],
  videoUrl: "https://blob.example.com/run.webm",
  widgetRenderObservations: [],
  browserInteractionSteps: [],
};

const FAILED_ITERATION = {
  id: "iter-failed",
  testCaseId: "case-1",
  title: "Fetch order",
  iterationNumber: 1,
  status: "completed",
  result: "failed",
  model: null,
  provider: null,
  startedAt: 1,
  durationMs: 10,
  tokensUsed: null,
  usage: null,
  actualToolCalls: [{ toolName: "fetch_order" }],
  expectedToolCalls: [{ toolName: "fetch_order" }],
  error: "server rejected arguments",
  stageResults: [
    { stage: "connection", state: "passed", reason: "observed" },
    { stage: "discovery", state: "passed", reason: "observed" },
    { stage: "selection", state: "passed", reason: "observed" },
    { stage: "call", state: "failed", reason: "argumentMismatch" },
    { stage: "response", state: "notReached", reason: "earlierStageFailed" },
    { stage: "userValue", state: "notReached", reason: "earlierStageFailed" },
  ],
  firstFailedStage: "call",
  failureCategory: "arguments",
  stageAnalyzerVersion: 2,
};

const SETUP_ABORT_ITERATION = {
  ...FAILED_ITERATION,
  id: "iter-setup",
  title: "Setup abort",
  error: "could not connect",
  actualToolCalls: [],
  stageResults: [
    { stage: "connection", state: "notMeasured", reason: "setupAborted" },
    { stage: "discovery", state: "notMeasured", reason: "setupAborted" },
    { stage: "selection", state: "notMeasured", reason: "setupAborted" },
    { stage: "call", state: "notMeasured", reason: "setupAborted" },
    { stage: "response", state: "notMeasured", reason: "setupAborted" },
    { stage: "userValue", state: "notMeasured", reason: "setupAborted" },
  ],
  firstFailedStage: undefined,
  failureCategory: "setup",
};

/**
 * A policy-v2 run the platform declined to decide, and the decision summary the
 * endpoint serves for it — both taken from the SHARED golden corpus.
 *
 * Shared rather than hand-written on purpose: the corpus is what the SDK
 * contract test and the API route test check, so a fixture copied from it keeps
 * the CLI's rendering pinned to the object the API actually returns instead of
 * to a lookalike only this file knows about.
 */
const DECISION_CORPUS = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../sdk/tests/fixtures/eval-run-decision-summary-fixtures.json",
        import.meta.url
      )
    ),
    "utf8"
  )
) as {
  cases: Array<{
    __name: string;
    input: { run: { verdictSummary?: unknown } };
    expected: unknown;
  }>;
};
const INCONCLUSIVE_CORPUS_CASE = DECISION_CORPUS.cases.find(
  (row) => row.__name === "inconclusive-evaluator-errors-above-ceiling"
)!;
const INCONCLUSIVE_DECISION = INCONCLUSIVE_CORPUS_CASE.input.run.verdictSummary;
const INCONCLUSIVE_DECISION_SUMMARY = INCONCLUSIVE_CORPUS_CASE.expected;

/**
 * How the fixture's suite presents itself to the run ops, which read the suite
 * DETAIL to decide what a run targets.
 *
 * Default: NOTHING attached — the bare-rerun shape most of these tests are
 * about, and the one whose request body must stay byte-identical.
 */
interface EvalFixtureOptions {
  /**
   * Publish `secretGrants: true` from the environment-capabilities route.
   *
   * Absent is the DEFAULT and it is the interesting case: a deployment that
   * predates credential grants does not publish the flag at all, and the CLI
   * must refuse a grant with a sentence rather than let it die in a backend
   * validator.
   */
  environmentSecretGrants?: boolean;
  /** Publish `modelSelections: true`; absent is a deployment that predates it. */
  environmentModelSelections?: boolean;
  suiteDetail?: {
    settings?: Record<string, unknown>;
    revisionNumber?: number;
    environmentIds?: string[];
    hosts?: Array<{ id: string; name: string }>;
  };
  /** Target ids the grouped-launch endpoint should report as failures. */
  groupFailures?: Record<
    string,
    { code: string; message: string; recovery?: unknown }
  >;
  runCaseResult?: "passed" | "failed" | "inconclusive" | null;
  /** The `creditRecovery` a credit stop left on `run-case`. */
  runCaseCreditRecovery?: Record<string, unknown>;
  /** The cases the backend would resume on `run-case`. */
  runCaseResumeSelection?: { caseIds: string[]; totalCaseCount: number };
  runCaseResumeRefusal?: { reason: string };
  /** The execution record `run-case`'s iteration carries (absent: none). */
  runCaseExecution?: Record<string, unknown>;
  /** Non-terminal keeps `--wait` polling until its deadline. */
  runCaseStatus?:
    | "running"
    | "grading"
    | "completed"
    | "cancelled"
    | "timed_out"
    | "failed";
  /**
   * A status PER POLL, so a test can watch a run move.
   *
   * The last entry repeats once the sequence is exhausted, which is what lets
   * a "still grading forever" fixture be one short array. Overrides
   * `runCaseStatus` when supplied.
   */
  runCaseStatusSequence?: ReadonlyArray<
    "running" | "grading" | "completed" | "cancelled" | "timed_out" | "failed"
  >;
  /** Stamp the fixture's `run-case` as decided under verdict policy 2. */
  runCasePolicyVersion2?: boolean;
  runCaseIterationFetchError?: boolean;
  /**
   * The run exists and has NO stage-analytics document — an enveloped 404,
   * which is the only footing on which "unmeasured" is honest.
   */
  stageAnalyticsAbsent?: boolean;
  /**
   * The DEPLOYMENT does not serve the route — a bare 404 with no envelope.
   * A different fact from the one above, and it must never render as
   * unmeasured.
   */
  stageAnalyticsRouteMissing?: boolean;
  /** Like `runCaseIterationFetchError`, but the wire code is UNAUTHORIZED. */
  runCaseIterationFetchAuthError?: boolean;
  /**
   * The stored suite quality-gate report `GET /eval-runs/run-1/gate` answers.
   * Absent leaves the route unimplemented, so the fixture's generic enveloped
   * 404 stands — which the CLI reads as "no report", never as a failure.
   */
  runOneSuiteGate?: unknown;
  /** Makes the gate route answer 500: a transport failure, not a verdict. */
  runOneSuiteGateError?: boolean;
  runOneResult?: "passed" | "failed" | "inconclusive";
  /** A terminal execution state distinct from the result verdict. */
  runOneStatus?: "completed" | "cancelled" | "grading";
  /**
   * A status PER POLL for `run-1`, so an `eval gate --wait` test can watch a
   * run move. The last entry repeats once exhausted; overrides `runOneStatus`.
   */
  runOneStatusSequence?: ReadonlyArray<
    "running" | "grading" | "completed" | "cancelled"
  >;
  /** Makes `GET /eval-runs/run-1/iterations` answer 500. */
  runOneIterationFetchError?: boolean;
  /**
   * The `importEligibility` projection `GET /eval-runs/run-1` reports.
   *
   * Absent means the field is OMITTED entirely — an older deployment with no
   * opinion, which must behave exactly as it did before the field existed.
   */
  runOneImportEligibility?: Record<string, unknown>;
  /**
   * The `importEligibility` the BASELINE run reports.
   *
   * Distinct from `importEligibility`, which is the run under test: a gate
   * rests on both, and only one of them is `run-1`.
   */
  baselineImportEligibility?: unknown;
  /** The active `gateWaiver` `GET /eval-runs/run-1` reports, if any. */
  runOneGateWaiver?: Record<string, unknown>;
  /** Makes the run-disclosure endpoint answer 422 contract_unavailable. */
  disclosureUnavailable?: boolean;
  disclosureDigest?: () => string;
  /** Overrides the JSON body returned by the run-disclosure endpoint. */
  disclosurePayload?: Record<string, unknown>;
  /**
   * Drives `GET /eval-runs/run-1/compare` for `eval gate --baseline` /
   * `eval compare` tests. Absent means the endpoint is never hit.
   */
  compare?: {
    /** 404 with `details.reason: "BASELINE_NOT_FOUND"`, no baseline resolves. */
    notFound?: boolean;
    basePassed?: number;
    baseTotal?: number;
    comparePassed?: number;
    compareTotal?: number;
    environmentSummary?: PlatformRunCompare["environmentSummary"];
    /** Adds a `new_case` row, breaking the population rule. */
    caseSetChanged?: boolean;
    /**
     * Baseline-match ambiguity the backend reports for a SHA lookup.
     * `matchCount` is present ONLY when uniqueness could not be established;
     * `truncated` marks the count a FLOOR rather than a total.
     */
    matchCount?: number;
    matchCountTruncated?: boolean;
  };
  /**
   * Per-target-run overrides for a grouped (`--all-targets` / `--host` x2)
   * launch, keyed by the fixture's deterministic `run-group-<n>` id.
   * Anything not named here defaults to `status: "completed"`,
   * `result: "passed"` — the shape most fan-out tests do not care about.
   */
  groupRunOverrides?: Record<
    string,
    {
      status?: string;
      result?: string | null;
      creditRecovery?: Record<string, unknown>;
      /** The launch returns this run as one a keyed retry already started. */
      deduped?: boolean;
    }
  >;
  /**
   * `"launch"` — the launch POST (single-target `/eval-runs`, grouped
   * `/eval-run-groups`) returns 401 UNAUTHORIZED before any run exists.
   * `"poll"` — the launch succeeds, but `GET .../run-case` returns
   * "running" on its FIRST call and 401 UNAUTHORIZED on every call after
   * that, simulating a token that expired mid-wait.
   */
  authFailure?: "launch" | "poll";
  /**
   * Make the single-target launch POST (`/eval-runs`) fail with this wire
   * error instead of succeeding — the shape a real `PlatformApiError`
   * carries. A single-target launch throws rather than reporting a per-
   * target failure, which is exactly the case `classifyLaunchErrorExitCode`
   * exists to classify.
   */
  singleRunLaunchError?: {
    code: string;
    message: string;
    status?: number;
    details?: Record<string, unknown>;
  };
  /**
   * Tear the fixture server down shortly after the single-target launch
   * response is flushed, so the first `getEvalRun` poll fails to connect —
   * a mid-wait NETWORK_ERROR the CLI observes after evaluation has already
   * started.
   */
  closeAfterLaunch?: boolean;
  /**
   * Delete `process.env.MCPJAM_API_KEY` the moment the single-target launch
   * POST is handled, simulating a credential that dies in the window
   * between the launch preflight and the wait phase's own recheck. Only
   * meaningful when the caller resolves its credential from that env var
   * (no `--api-key` flag) — see `evalArgvNoKey`.
   */
  deleteCredentialAfterLaunch?: boolean;
  /** `accounts` on the `run-1` and `run-case` reads. */
  runAccounts?: unknown[];
}

async function startEvalFixture(options: EvalFixtureOptions = {}): Promise<{
  baseUrl: string;
  authHeaders: string[];
  createBodies: unknown[];
  runBodies: unknown[];
  groupBodies: unknown[];
  composeBodies: unknown[];
  attachBodies: unknown[];
  disclosureRequests: Array<{
    caseIds: string | null;
    environmentId: string | null;
    environmentIds: string | null;
    host: string | null;
  }>;
  /** Every path the CLI asked for, so a test can pin WHICH read happened. */
  requests: string[];
  requestUrls: string[];
  stageAnalyticsListQueries: string[];
  close: () => Promise<void>;
}> {
  const authHeaders: string[] = [];
  const createBodies: unknown[] = [];
  const runBodies: unknown[] = [];
  const groupBodies: unknown[] = [];
  const composeBodies: unknown[] = [];
  const attachBodies: unknown[] = [];
  const disclosureRequests: Array<{
    caseIds: string | null;
    environmentId: string | null;
    environmentIds: string | null;
    host: string | null;
  }> = [];
  const requests: string[] = [];
  /**
   * The same requests WITH their query strings.
   *
   * Kept beside `requests` rather than folded into it: a dozen assertions read
   * `requests` with `endsWith("/decision-summary")`, and appending `?limit=1`
   * to those would fail every one of them for a reason that has nothing to do
   * with what they pin. Paging is asserted against this one.
   */
  const requestUrls: string[] = [];
  const stageAnalyticsListQueries: string[] = [];
  const UNAUTHORIZED_BODY = JSON.stringify({
    code: "UNAUTHORIZED",
    message: "token expired",
  });
  let runCasePollCount = 0;
  let runOnePollCount = 0;
  let networkFailureArmed = false;
  const sockets = new Set<import("node:net").Socket>();
  const server: Server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
    }
    authHeaders.push(req.headers.authorization ?? "");
    const url = new URL(req.url ?? "/", "http://fixture");
    requests.push(url.pathname);
    requestUrls.push(`${url.pathname}${url.search}`);
    res.setHeader("content-type", "application/json");

    if (url.pathname === "/api/v1/projects") {
      res.end(JSON.stringify({ items: PROJECTS }));
      return;
    }
    if (
      url.pathname === "/api/v1/organizations/org-1/eval-check-repos" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          organizationId: "org-1",
          available: true,
          items: [
            {
              id: "cfg-1",
              repo: "acme/widgets",
              enabled: true,
              suiteId: "suite-1",
              projectId: "proj-alpha",
              outagePolicy: null,
              createdAt: 1,
              updatedAt: 2,
            },
          ],
          connectable: [{ repo: "acme/widgets" }],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/organizations/org-1/eval-check-repos" &&
      req.method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      createBodies.push(body);
      res.statusCode = 201;
      res.end(
        JSON.stringify({
          id: "cfg-2",
          organizationId: "org-1",
          projectId: body.projectId,
          suiteId: body.suiteId,
          repo: body.repo,
          outagePolicy: body.outagePolicy,
        })
      );
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/servers") {
      res.end(JSON.stringify({ items: SERVERS }));
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/environments/capabilities"
    ) {
      res.end(
        JSON.stringify({
          modelOverrides: true,
          modelMatrix: true,
          ephemeralEnvironmentLaunch: true,
          ...(options.environmentSecretGrants ? { secretGrants: true } : {}),
          ...(options.environmentModelSelections
            ? { modelSelections: true }
            : {}),
        })
      );
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/environments") {
      res.end(JSON.stringify({ items: ENVIRONMENTS }));
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/hosts") {
      res.end(
        JSON.stringify({
          items: [{ id: "host-claude", name: "Claude Code" }],
        })
      );
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/images") {
      res.end(
        JSON.stringify({ items: [{ id: "img-default", name: "default" }] })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/environments/ensure-adhoc" &&
      req.method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      composeBodies.push(body);
      const modelId =
        typeof body.modelId === "string" ? body.modelId : undefined;
      // Content-addressed like the backend: a selection's effort is part of
      // the row, so two efforts of one model are two environments.
      const effort = body.modelSelection?.settings?.reasoningEffort;
      const id = modelId
        ? `env-adhoc-${modelId.replace(/[^a-z0-9]+/gi, "-")}${
            typeof effort === "string" ? `-${effort}` : ""
          }`
        : "env-adhoc";
      res.end(
        JSON.stringify({
          environment: {
            id,
            projectId: "proj-alpha",
            name: null,
            adhoc: true,
            hostId: "host-claude",
            ...(modelId ? { modelId } : {}),
            revision: 1,
            archived: false,
            createdAt: 1,
            updatedAt: 1,
          },
          created: true,
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-1/environments" &&
      req.method === "POST"
    ) {
      attachBodies.push(raw ? JSON.parse(raw) : {});
      res.end(
        JSON.stringify({
          suiteId: "suite-1",
          attached: true,
          environmentIds: ["env-adhoc"],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites/suite-1" &&
      req.method === "PATCH"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      createBodies.push(body);
      res.end(
        JSON.stringify({
          id: "suite-1",
          name: "Smoke",
          environmentIds: body.environmentIds ?? [],
          settings: {},
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites" &&
      req.method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      createBodies.push(body);
      res.statusCode = 201;
      res.end(
        JSON.stringify({
          suiteId: "suite-created",
          name: body.name ?? null,
          servers: (body.serverIds ?? []).map((id: string) => ({ id })),
          caseUpsert: { committed: [{ name: "case-1" }], failed: [] },
        })
      );
      return;
    }

    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-1/iterations/iter-1/steps" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify({ items: STEP_RESULTS }));
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-1/iterations/iter-1/trace" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify(TRACE));
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-failed/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify({ items: [FAILED_ITERATION] }));
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-setup/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify({ items: [SETUP_ABORT_ITERATION] }));
      return;
    }
    // Stage analytics: one run's funnel, and the suite listing of them. Both
    // routes are additive and newer than most deployments, which is what the
    // `--suite`/`--run` XOR and the absence tests below exercise.
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-failed/stage-analytics" &&
      (req.method ?? "GET") === "GET"
    ) {
      if (options.stageAnalyticsAbsent) {
        res.statusCode = 404;
        res.end(
          JSON.stringify({ code: "NOT_FOUND", message: "no analytics row" })
        );
        return;
      }
      if (options.stageAnalyticsRouteMissing) {
        // A BARE 404 — no v1 envelope at all, which is what a router that
        // never learned this path answers.
        res.statusCode = 404;
        res.setHeader("content-type", "text/plain");
        res.end("Not Found");
        return;
      }
      res.end(JSON.stringify(STAGE_ANALYTICS_DOCUMENT));
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-1/stage-analytics" &&
      (req.method ?? "GET") === "GET"
    ) {
      stageAnalyticsListQueries.push(url.search);
      res.end(JSON.stringify({ items: [STAGE_ANALYTICS_DOCUMENT] }));
      return;
    }
    // Description experiments: the propose route, answering the receipt the
    // real route answers — a `proposing` document the caller polls.
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-failed/description-experiments" &&
      (req.method ?? "GET") === "POST"
    ) {
      res.statusCode = 202;
      res.end(
        JSON.stringify({
          id: "exp-1",
          suiteId: "suite-1",
          sourceRunId: "run-failed",
          toolName: "tool_a",
          status: "proposing",
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "suite-1",
              name: "Smoke",
              projectId: "proj-alpha",
              createdAt: 1,
              updatedAt: 2,
              latestRun: null,
              totals: { passed: 0, failed: 0, runs: 0 },
              passRateTrend: [],
            },
          ],
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-1/cases" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          items: [{ id: "case-1", suiteId: "suite-1", title: "echo works" }],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites/suite-1" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          id: "suite-1",
          name: "Smoke",
          description: null,
          projectId: "proj-alpha",
          environment: { servers: [] },
          executionConfig: null,
          hosts: options.suiteDetail?.hosts ?? [],
          environmentIds: options.suiteDetail?.environmentIds ?? [],
          settings: options.suiteDetail?.settings ?? {
            policy: "legacy",
            minimumIterations: 2,
          },
          revisionNumber: options.suiteDetail?.revisionNumber,
          schedule: {},
          createdAt: 1,
          updatedAt: 2,
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-1/run-disclosure" &&
      (req.method ?? "GET") === "GET"
    ) {
      disclosureRequests.push({
        caseIds: url.searchParams.get("caseIds"),
        environmentId: url.searchParams.get("environmentId"),
        environmentIds: url.searchParams.get("environmentIds"),
        host: url.searchParams.get("host"),
      });
      if (options.disclosureUnavailable) {
        res.statusCode = 422;
        res.end(
          JSON.stringify({
            code: "FEATURE_NOT_SUPPORTED",
            message: "This deployment predates the disclosure contract",
            details: { reason: "contract_unavailable" },
          })
        );
        return;
      }
      if (options.disclosurePayload) {
        res.end(JSON.stringify(options.disclosurePayload));
        return;
      }
      res.end(
        JSON.stringify({
          contractVersion: 1,
          computedAt: 1_700_000_000_000,
          digest: options.disclosureDigest ? options.disclosureDigest() : "deadbeef",
          execution: {
            engine: "emulated",
            sandbox: { engaged: false, because: "no sandbox needed" },
            locus: { known: true, hosted: false },
            models: [
              {
                modelId: "openai/gpt-5.4-mini",
                provider: "openai",
                tenantEgress: "mcpjam-hosted",
                rail: {
                  managed: true,
                  possibleDestinations: ["gateway", "openrouter"],
                  outcomeIfRunNow: {
                    destination: "gateway",
                    observedAt: 1_700_000_000_000,
                    volatile: true,
                  },
                  inputs: {
                    mode: "auto",
                    gatewayEligible: true,
                    hasOpenRouterFallback: null,
                  },
                  ruleLocation:
                    "convex/lib/chatProvider.ts#resolveChatProvider",
                  authoritativePerRequestRecord: "llmUsageRecord",
                },
              },
            ],
          },
          analysis: [
            {
              touchpoint: "goalCompletion",
              label: "Goal-completion judge",
              model: "openai/gpt-5.4-mini",
              rail: { fixed: "openrouter", because: "x" },
              destinations: ["OpenRouter (openrouter.ai)"],
              evidenceSent: ["case prompt"],
              fires: "explicit-request-only",
            },
            {
              touchpoint: "runInsights",
              label: "Run insights report",
              model: "openai/gpt-5.4-mini",
              rail: { fixed: "openrouter", because: "x" },
              destinations: ["A wholly different destination"],
              evidenceSent: ["failure signatures"],
              fires: "auto-on-completion",
            },
          ],
          capture: {
            captureLevel: "full",
            reportingMode: "standard",
            tiersImplemented: false,
            redaction: {
              kind: "credential-shaped",
              module: "convex/lib/evalIngestRedaction.ts",
              isDlp: false,
              limitation: "not DLP",
              appliesTo: [],
              providerRetention: {
                openrouter: { data_collection: "deny", zdr: true },
                gateway: {
                  disallowPromptTraining: true,
                  zeroDataRetention: true,
                },
                zeroDataRetention: true,
                appliesTo: ["every analysis call"],
                notAppliedTo: ["customer Playground chat"],
                note: "provider, not MCPJam",
              },
            },
            exportDefaults: {
              includeContent: false,
              ruleLocation: "convex/traceExport.ts",
              note: "redacted by default",
            },
          },
          retention: {
            planName: "free",
            policyDays: 30,
            source: "plan entitlements",
            enforced: true,
            enforcementBlockers: [],
            effectiveToday: "swept-after-policy-days",
            evidentiaryClasses: [],
            backupStatement: {
              vendor: "Convex",
              capturedAt: "2026-08-23",
              sourceUrl: "https://docs.convex.dev/database/backup-restore",
              statements: [],
            },
          },
          region: {
            stated: false,
            reason: "no deployment region is derivable",
          },
          subprocessors: [],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-run-groups" &&
      req.method === "POST"
    ) {
      if (options.authFailure === "launch") {
        res.statusCode = 401;
        res.end(UNAUTHORIZED_BODY);
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      groupBodies.push(body);
      let started = 0;
      let failed = 0;
      const targets = (
        body.targets as Array<{ environmentId?: string; namedHostId?: string }>
      ).map((target, index) => {
        const id = target.environmentId ?? target.namedHostId ?? "";
        const failure = options.groupFailures?.[id];
        if (failure) {
          failed += 1;
          return { target, status: "failed", error: failure };
        }
        started += 1;
        const runId = `run-group-${index + 1}`;
        return {
          target,
          status: "started",
          runId,
          ...(options.groupRunOverrides?.[runId]?.deduped
            ? { deduped: true }
            : {}),
          runStatus: "running",
          servers: [{ id: "srv-ready", name: "Ready Server" }],
          environment: null,
        };
      });
      const first = targets.find((entry) => entry.status === "started") as
        | { runId: string }
        | undefined;
      res.statusCode = 202;
      res.end(
        JSON.stringify({
          runGroupId: "grp-1",
          suiteId: body.suiteId,
          outcome:
            started === 0 ? "failed" : failed > 0 ? "partial" : "started",
          startedCount: started,
          failedCount: failed,
          targets,
          ...(first ? { runId: first.runId, status: "running" } : {}),
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs" &&
      req.method === "POST"
    ) {
      if (options.authFailure === "launch") {
        res.statusCode = 401;
        res.end(UNAUTHORIZED_BODY);
        return;
      }
      if (options.singleRunLaunchError) {
        res.statusCode = options.singleRunLaunchError.status ?? 400;
        res.end(
          JSON.stringify({
            code: options.singleRunLaunchError.code,
            message: options.singleRunLaunchError.message,
            ...(options.singleRunLaunchError.details
              ? { details: options.singleRunLaunchError.details }
              : {}),
          })
        );
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      createBodies.push(body);
      runBodies.push(body);
      res.statusCode = 202;
      res.end(
        JSON.stringify({
          runId: "run-case",
          suiteId: "suite-1",
          status: "running",
          caseUpsert: { committed: [], failed: [] },
          servers: [{ id: "srv-ready", name: "Ready Server" }],
          environment: body.environmentId
            ? { id: body.environmentId, name: "Staging", revision: 4 }
            : null,
        })
      );
      // Armed AFTER this response is queued, so the launch itself always
      // succeeds — only the FOLLOWING poll request hits the failure.
      if (options.closeAfterLaunch) {
        networkFailureArmed = true;
      }
      if (options.deleteCredentialAfterLaunch) {
        delete process.env.MCPJAM_API_KEY;
      }
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-case" &&
      (req.method ?? "GET") === "GET"
    ) {
      runCasePollCount += 1;
      if (networkFailureArmed) {
        // No response at all — the client sees a connection failure, not an
        // HTTP error. Deterministic: this only fires on the poll AFTER the
        // launch response was already queued, never on the launch itself.
        req.socket.destroy();
        return;
      }
      if (options.authFailure === "poll" && runCasePollCount > 1) {
        res.statusCode = 401;
        res.end(UNAUTHORIZED_BODY);
        return;
      }
      const result =
        options.authFailure === "poll"
          ? undefined
          : options.runCaseResult ?? "passed";
      const sequenced = options.runCaseStatusSequence
        ? options.runCaseStatusSequence[
            Math.min(
              runCasePollCount - 1,
              options.runCaseStatusSequence.length - 1
            )
          ] ?? "completed"
        : undefined;
      const status =
        options.authFailure === "poll"
          ? "running"
          : sequenced ?? options.runCaseStatus ?? "completed";
      const policy2 =
        options.runCasePolicyVersion2 || result === "inconclusive";
      res.end(
        JSON.stringify({
          id: "run-case",
          suiteId: "suite-1",
          runNumber: 4,
          status,
          result: result ?? null,
          summary:
            result === "failed"
              ? { total: 1, passed: 0, failed: 1, passRate: 0 }
              : { total: 1, passed: 1, failed: 0, passRate: 1 },
          source: "api",
          notes: null,
          createdAt: 10,
          completedAt: 20,
          ...(options.runAccounts ? { accounts: options.runAccounts } : {}),
          ...(options.runCaseCreditRecovery
            ? { creditRecovery: options.runCaseCreditRecovery }
            : {}),
          ...(options.runCaseResumeSelection
            ? { resumeSelection: options.runCaseResumeSelection }
            : {}),
          ...(options.runCaseResumeRefusal
            ? { resumeRefusal: options.runCaseResumeRefusal }
            : {}),
          ...(policy2
            ? {
                verdictPolicyVersion: 2,
                verdictSummary: {
                  decision: result,
                  reasons:
                    result === "inconclusive"
                      ? ["completionRate below minCompletionRate"]
                      : [],
                },
              }
            : {}),
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-case/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      if (options.runCaseIterationFetchError) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            code: "ITERATIONS_FETCH_FAILED",
            message: "iteration results unavailable",
          })
        );
        return;
      }
      if (options.runCaseIterationFetchAuthError) {
        res.statusCode = 401;
        res.end(UNAUTHORIZED_BODY);
        return;
      }
      const result = options.runCaseResult ?? "passed";
      res.end(
        JSON.stringify({
          items: [
            {
              id: "iter-case",
              testCaseId: "case-1",
              title: "echo works",
              iterationNumber: 1,
              status: "completed",
              result: result === "inconclusive" ? "passed" : result,
              model: null,
              provider: null,
              startedAt: 10,
              durationMs: 10,
              tokensUsed: null,
              usage: null,
              actualToolCalls: [],
              expectedToolCalls: [],
              error:
                result === "failed" ? "Authorization: Bearer top-secret" : null,
              ...(options.runCaseExecution
                ? { execution: options.runCaseExecution }
                : {}),
            },
          ],
        })
      );
      return;
    }
    const groupRunMatch =
      /^\/api\/v1\/projects\/proj-alpha\/eval-runs\/(run-group-\d+)$/.exec(
        url.pathname
      );
    if (groupRunMatch && (req.method ?? "GET") === "GET") {
      const runId = groupRunMatch[1]!;
      const override = options.groupRunOverrides?.[runId];
      const status = override?.status ?? "completed";
      const result =
        override && "result" in override ? override.result : "passed";
      res.end(
        JSON.stringify({
          id: runId,
          suiteId: "suite-1",
          runNumber: 5,
          status,
          result,
          summary:
            result === "failed"
              ? { total: 1, passed: 0, failed: 1, passRate: 0 }
              : { total: 1, passed: 1, failed: 0, passRate: 1 },
          source: "api",
          notes: null,
          createdAt: 10,
          completedAt: 20,
          ...(override?.creditRecovery
            ? { creditRecovery: override.creditRecovery }
            : {}),
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-group-1/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "iter-group-1",
              testCaseId: "case-1",
              title: "echo works",
              iterationNumber: 1,
              status: "completed",
              result: "passed",
              model: null,
              provider: null,
              startedAt: 10,
              durationMs: 10,
              tokensUsed: null,
              usage: null,
              actualToolCalls: [],
              expectedToolCalls: [],
              error: null,
            },
          ],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-1/gate" &&
      (req.method ?? "GET") === "GET"
    ) {
      if (options.runOneSuiteGateError) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({ code: "INTERNAL", message: "gate read exploded" })
        );
        return;
      }
      if (options.runOneSuiteGate !== undefined) {
        res.end(JSON.stringify(options.runOneSuiteGate));
        return;
      }
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-1" &&
      (req.method ?? "GET") === "GET"
    ) {
      runOnePollCount += 1;
      const status = options.runOneStatusSequence
        ? options.runOneStatusSequence[
            Math.min(
              runOnePollCount - 1,
              options.runOneStatusSequence.length - 1
            )
          ] ?? "completed"
        : options.runOneStatus ?? "completed";
      // A cancelled run is an EXECUTION state, not a verdict: it carries no
      // result at all, distinct from an inconclusive result on a completed
      // run — both are "incomplete" gate-wise, for different reasons. A run
      // held in `grading` carries no verdict either — its `result` is the
      // backend's `pending`, which is not one of the four this fixture emits.
      const result =
        status === "cancelled" || status === "grading" || status === "running"
          ? null
          : options.runOneResult ?? "passed";
      res.end(
        JSON.stringify({
          id: "run-1",
          suiteId: "suite-1",
          runNumber: 3,
          status,
          result,
          summary:
            result === "failed"
              ? { total: 2, passed: 1, failed: 1, passRate: 0.5 }
              : { total: 2, passed: 2, failed: 0, passRate: 1 },
          source: "api",
          notes: null,
          createdAt: 1,
          completedAt: 2,
          ...(options.runAccounts ? { accounts: options.runAccounts } : {}),
          ...(options.runOneImportEligibility
            ? { importEligibility: options.runOneImportEligibility }
            : {}),
          ...(options.runOneGateWaiver
            ? { gateWaiver: options.runOneGateWaiver }
            : {}),
          ...(result === "inconclusive"
            ? {
                verdictPolicyVersion: 2,
                verdictSummary: INCONCLUSIVE_DECISION,
              }
            : {}),
          judges: {
            goalCompletion: {
              status: "completed",
              errorCode: null,
              summary: "Both answers hit the goal.",
              generatedAt: 9,
              modelUsed: "openai/gpt-5.4-mini",
              threshold: 0.7,
              cases: [
                {
                  caseKey: "a",
                  score: 0.9,
                  passed: true,
                  reason: "ok",
                  rubricHits: [],
                },
                {
                  caseKey: "b",
                  score: 0.4,
                  passed: false,
                  reason: "missed",
                  rubricHits: [],
                },
              ],
            },
            // Never requested — the CLI must print nothing for it.
            groundedness: {
              status: null,
              errorCode: null,
              summary: null,
              generatedAt: null,
              modelUsed: null,
              threshold: null,
              cases: [],
            },
          },
        })
      );
      return;
    }
    // A run whose RUNNER died. Terminal, but its recorded counts describe the
    // trials it happened to reach — so there is no verdict to report.
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-crashed" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          id: "run-crashed",
          suiteId: "suite-1",
          runNumber: 5,
          status: "failed",
          result: null,
          summary: { total: 1, passed: 0, failed: 1, passRate: 0 },
          source: "api",
          notes: null,
          createdAt: 1,
          completedAt: 2,
          judges: {},
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-crashed/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify({ items: [FAILED_ITERATION] }));
      return;
    }
    // A policy-v2 run the platform declined to decide, served by the
    // decision-summary ENDPOINT — the primary surface, which a modern
    // deployment answers and an older one 404s.
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-inconclusive" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(
        JSON.stringify({
          id: "run-inconclusive",
          suiteId: "suite-1",
          runNumber: 6,
          status: "completed",
          result: "inconclusive",
          summary: { total: 1, passed: 0, failed: 0, passRate: 0 },
          source: "api",
          notes: null,
          createdAt: 1,
          completedAt: 2,
          verdictPolicyVersion: 2,
          verdictSummary: INCONCLUSIVE_DECISION,
          judges: {},
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-inconclusive/decision-summary" &&
      (req.method ?? "GET") === "GET"
    ) {
      res.end(JSON.stringify(INCONCLUSIVE_DECISION_SUMMARY));
      return;
    }
    if (
      (url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-failed" ||
        url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-setup") &&
      (req.method ?? "GET") === "GET"
    ) {
      const setup = url.pathname.endsWith("run-setup");
      res.end(
        JSON.stringify({
          id: setup ? "run-setup" : "run-failed",
          suiteId: "suite-1",
          runNumber: 4,
          // `completed` + `result: "failed"` is what a GRADED failure looks
          // like. `status: "failed"` would mean the runner itself died, which
          // is a different claim — see the crashed-run test below.
          status: "completed",
          result: "failed",
          summary: { total: 1, passed: 0, failed: 1, passRate: 0 },
          source: "api",
          notes: null,
          createdAt: 1,
          completedAt: 2,
          judges: {},
        })
      );
      return;
    }
    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-runs/run-1/iterations" &&
      (req.method ?? "GET") === "GET"
    ) {
      if (options.runOneIterationFetchError) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            code: "ITERATIONS_FETCH_FAILED",
            message: "iteration results unavailable",
          })
        );
        return;
      }
      const result = options.runOneResult ?? "passed";
      res.end(
        JSON.stringify({
          items: [
            {
              id: "iter-1",
              testCaseId: "case-1",
              title: "echo works",
              iterationNumber: 1,
              status: "completed",
              result: result === "inconclusive" ? "passed" : result,
              model: null,
              provider: null,
              startedAt: 1,
              durationMs: 1,
              tokensUsed: null,
              usage: null,
              actualToolCalls: [],
              expectedToolCalls: [],
              error: result === "failed" ? "goal completion failed" : null,
            },
          ],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-1/compare" &&
      (req.method ?? "GET") === "GET"
    ) {
      if (options.compare?.notFound) {
        res.statusCode = 404;
        res.end(
          JSON.stringify({
            code: "NOT_FOUND",
            message: "no baseline resolves for this run",
            details: { reason: "BASELINE_NOT_FOUND" },
          })
        );
        return;
      }
      const cmp = options.compare ?? {};
      // Mirrors the real route: the two selectors are mutually exclusive, and
      // a SHA resolves server-side to a run id the client never sent.
      const baseCommitSha = url.searchParams.get("baseCommitSha");
      if (
        baseCommitSha !== null &&
        url.searchParams.get("baseRunId") !== null
      ) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            code: "VALIDATION_ERROR",
            message: "Pass either baseRunId or baseCommitSha, not both.",
          })
        );
        return;
      }
      const baseRunId =
        url.searchParams.get("baseRunId") ??
        (baseCommitSha !== null ? "run-resolved-from-sha" : "run-baseline");
      // These defaults are the SAME oracle-pinned 56/70 -> 48/80 regression
      // `eval-compare-exit-code.test.ts` checks against statsmodels, reused
      // here rather than re-derived. They deliberately do NOT track run-1's
      // own (tiny, 1-2 iteration) `/eval-runs/run-1` summary: the code under
      // test never cross-checks the two summaries against each other — one
      // feeds `reportForRun`'s threshold gate, the other feeds
      // `evaluateBaselineComparison`'s comparative gate — and collapsing them
      // to the same small sample would make every baseline test below
      // "insufficient_data" instead of exercising a real regression.
      const baseTotal = cmp.baseTotal ?? 70;
      const compareTotal = cmp.compareTotal ?? 80;
      const basePassed = cmp.basePassed ?? 56;
      const comparePassed = cmp.comparePassed ?? 48;
      const zero = {
        base: null,
        compare: null,
        delta: null,
        percentDelta: null,
      };
      const caseSide = (iterationId: string) => ({
        outcome: "passed" as const,
        iterationIds: [iterationId],
        representativeIterationId: iterationId,
        error: null,
      });
      res.end(
        JSON.stringify({
          suite: { id: "suite-1", name: "Smoke" },
          environmentSummary: cmp.environmentSummary,
          baseline:
            baseCommitSha !== null
              ? {
                  policy: "commit_sha",
                  baseRunId,
                  baseCommitSha,
                  ...(cmp.matchCount !== undefined
                    ? { matchCount: cmp.matchCount }
                    : {}),
                  ...(cmp.matchCountTruncated
                    ? { matchCountTruncated: true }
                    : {}),
                }
              : { policy: "run", baseRunId },
          baseRun: {
            id: baseRunId,
            runNumber: 2,
            result: "passed",
            createdAt: 1,
            completedAt: 2,
            summary: {
              total: baseTotal,
              passed: basePassed,
              failed: baseTotal - basePassed,
              passRate: basePassed / baseTotal,
            },
          },
          compareRun: {
            id: "run-1",
            runNumber: 3,
            result: comparePassed === compareTotal ? "passed" : "failed",
            createdAt: 3,
            completedAt: 4,
            summary: {
              total: compareTotal,
              passed: comparePassed,
              failed: compareTotal - comparePassed,
              passRate: comparePassed / compareTotal,
            },
          },
          passSummary: {
            passRatePercent: zero,
            total: zero,
            passed: zero,
            failed: zero,
          },
          metrics: {
            wallDurationMs: zero,
            totalTokens: zero,
            estimatedCostUsd: zero,
          },
          scoreContract: {
            base: {
              evaluationConfigHash: "cfg",
              scoreIntegrity: "valid",
              scoredIterations: baseTotal,
              quarantinedIterations: 0,
            },
            compare: {
              evaluationConfigHash: "cfg",
              scoreIntegrity: "valid",
              scoredIterations: compareTotal,
              quarantinedIterations: 0,
            },
            evaluationConfigChanged: false,
            scorers: [],
          },
          cases: cmp.caseSetChanged
            ? [
                {
                  caseKey: "ck_a",
                  title: "Case A",
                  status: "unchanged_passed",
                  configChanged: false,
                  evaluationConfigChanged: false,
                  scoreDeltas: [],
                  base: caseSide("b1"),
                  compare: caseSide("c1"),
                },
                {
                  caseKey: "ck_new",
                  title: "Case New",
                  status: "new_case",
                  configChanged: false,
                  evaluationConfigChanged: false,
                  scoreDeltas: [],
                  base: {
                    outcome: "absent",
                    iterationIds: [],
                    representativeIterationId: null,
                    error: null,
                  },
                  compare: caseSide("c2"),
                },
              ]
            : [
                {
                  caseKey: "ck_a",
                  title: "Case A",
                  status: "unchanged_passed",
                  configChanged: false,
                  evaluationConfigChanged: false,
                  scoreDeltas: [],
                  base: caseSide("b1"),
                  compare: caseSide("c1"),
                },
              ],
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-1/judge" &&
      req.method === "POST"
    ) {
      createBodies.push(raw ? JSON.parse(raw) : {});
      res.statusCode = 202;
      res.end(
        JSON.stringify({
          runId: "run-1",
          projectId: "proj-alpha",
          status: "pending",
        })
      );
      return;
    }
    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs/run-1/cancel" &&
      req.method === "POST"
    ) {
      res.end(
        JSON.stringify({
          id: "run-1",
          suiteId: "suite-created",
          runNumber: 1,
          status: "cancelled",
          result: "cancelled",
          summary: null,
          source: "api",
          notes: null,
          createdAt: 1,
          completedAt: 2,
        })
      );
      return;
    }

    // ANY OTHER single run, read by id — in practice the BASELINE a
    // `--baseline` gate resolved to. The real route serves every run this way,
    // and `evaluateBaselineComparison` reads the baseline's own
    // `importEligibility` through it, so a fixture without this would report
    // every baseline unreadable.
    const runById = url.pathname.match(
      /^\/api\/v1\/projects\/proj-alpha\/eval-runs\/([^/]+)$/
    );
    if (runById && (req.method ?? "GET") === "GET") {
      res.end(
        JSON.stringify({
          id: decodeURIComponent(runById[1]),
          status: "completed",
          result: "passed",
          createdAt: 1,
          completedAt: 2,
          ...(options.baselineImportEligibility
            ? { importEligibility: options.baselineImportEligibility }
            : {}),
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ code: "NOT_FOUND", message: "no route" }));
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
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
    authHeaders,
    createBodies,
    runBodies,
    groupBodies,
    composeBodies,
    attachBodies,
    disclosureRequests,
    requests,
    requestUrls,
    stageAnalyticsListQueries,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function evalArgv(fixtureUrl: string, ...args: string[]): string[] {
  return [
    "node",
    "mcpjam",
    "cloud",
    "eval",
    ...args,
    "--api-key",
    "sk_test",
    "--api-url",
    fixtureUrl,
  ];
}

/** Like {@link evalArgv}, but omits `--api-key` — for missing-credential tests. */
function evalArgvNoKey(fixtureUrl: string, ...args: string[]): string[] {
  return ["node", "mcpjam", "cloud", "eval", ...args, "--api-url", fixtureUrl];
}

/**
 * Run one `main()` invocation with NO stored/env credential visible: no
 * `--api-key` flag, `MCPJAM_API_KEY` unset, and `MCPJAM_AUTH_FILE` pointed at
 * a path that does not exist. `preflightCloudCredentials` resolves through
 * real `process.env` (not `dependencies.telemetry.env`), so this mutates and
 * restores the actual process environment around the call — same pattern as
 * `auth-commands.test.ts`.
 */
async function withNoCredential<T>(fn: () => Promise<T>): Promise<T> {
  const originalApiKey = process.env.MCPJAM_API_KEY;
  const originalAuthFile = process.env.MCPJAM_AUTH_FILE;
  delete process.env.MCPJAM_API_KEY;
  process.env.MCPJAM_AUTH_FILE = path.join(
    os.tmpdir(),
    `mcpjam-no-auth-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
  );
  try {
    return await fn();
  } finally {
    if (originalApiKey === undefined) delete process.env.MCPJAM_API_KEY;
    else process.env.MCPJAM_API_KEY = originalApiKey;
    if (originalAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = originalAuthFile;
  }
}

/**
 * Run one `main()` invocation with a credential that starts VALID (read
 * from `MCPJAM_API_KEY`, not a `--api-key` flag, so it can disappear
 * mid-flight) and a safe, nonexistent `MCPJAM_AUTH_FILE` so there is no
 * stored-login fallback masking the deletion. Pairs with
 * `deleteCredentialAfterLaunch` on the fixture, which removes the env var
 * the moment the launch POST is handled.
 */
async function withDyingCredential<T>(fn: () => Promise<T>): Promise<T> {
  const originalApiKey = process.env.MCPJAM_API_KEY;
  const originalAuthFile = process.env.MCPJAM_AUTH_FILE;
  process.env.MCPJAM_API_KEY = "sk_test";
  process.env.MCPJAM_AUTH_FILE = path.join(
    os.tmpdir(),
    `mcpjam-dying-auth-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}.json`
  );
  try {
    return await fn();
  } finally {
    if (originalApiKey === undefined) delete process.env.MCPJAM_API_KEY;
    else process.env.MCPJAM_API_KEY = originalApiKey;
    if (originalAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = originalAuthFile;
  }
}

test("eval create posts an authored suite and echoes the new suite id", async () => {
  const fixture = await startEvalFixture();
  try {
    const definition = {
      project: "proj-alpha",
      name: "Authored smoke",
      servers: ["Ready Server"],
      model: "anthropic/claude-haiku-4.5",
      cases: [
        {
          title: "echo works",
          steps: [
            { id: "s1", kind: "prompt", prompt: "say hi" },
            {
              id: "s2",
              kind: "assert",
              assertion: {
                type: "toolCalledWith",
                toolName: "echo",
                args: { args: {} },
              },
            },
          ],
          advancedConfig: { system: "be terse", temperature: 0.1 },
        },
      ],
    };
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "create",
            "--json",
            JSON.stringify(definition)
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.equal(fixture.createBodies.length, 1);
    const body = fixture.createBodies[0] as Record<string, any>;
    assert.equal(body.name, "Authored smoke");
    assert.deepEqual(body.serverIds, ["srv-ready"]);
    assert.deepEqual(body.serverNames, ["Ready Server"]);
    assert.equal(body.model, "anthropic/claude-haiku-4.5");
    assert.equal(body.tests.length, 1);
    assert.equal(body.tests[0].title, "echo works");
    // Advanced authoring fields forward instead of being stripped.
    assert.deepEqual(body.tests[0].advancedConfig, {
      system: "be terse",
      temperature: 0.1,
    });

    assert.ok(fixture.authHeaders.includes("Bearer sk_test"));
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.suite.id, "suite-created");
  } finally {
    await fixture.close();
  }
});

test("eval create lets --server override the file's servers", async () => {
  const fixture = await startEvalFixture();
  try {
    const definition = {
      name: "Override",
      servers: ["Stdio Server"],
      model: "anthropic/claude-haiku-4.5",
      cases: [
        { title: "t", steps: [{ id: "s1", kind: "prompt", prompt: "q" }] },
      ],
    };
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--project",
          "proj-alpha",
          "--json",
          JSON.stringify(definition),
          "--server",
          "Ready Server"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const body = fixture.createBodies[0] as Record<string, any>;
    assert.deepEqual(body.serverIds, ["srv-ready"]);
  } finally {
    await fixture.close();
  }
});

test("eval create forwards a --provider override for bare model ids", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--project",
          "proj-alpha",
          "--name",
          "Bare model",
          "--model",
          "my-local-model",
          "--provider",
          "custom",
          "--server",
          "Ready Server",
          "--json",
          JSON.stringify({
            cases: [
              {
                title: "t",
                steps: [{ id: "s1", kind: "prompt", prompt: "q" }],
              },
            ],
          })
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const body = fixture.createBodies[0] as Record<string, any>;
    assert.equal(body.model, "my-local-model");
    assert.equal(body.provider, "custom");
  } finally {
    await fixture.close();
  }
});

test("eval create rejects stdio servers before any write", async () => {
  const fixture = await startEvalFixture();
  try {
    const definition = {
      project: "proj-alpha",
      name: "Bad",
      servers: ["Stdio Server"],
      model: "anthropic/claude-haiku-4.5",
      cases: [
        { title: "t", steps: [{ id: "s1", kind: "prompt", prompt: "q" }] },
      ],
    };
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--json",
          JSON.stringify(definition)
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.equal(fixture.createBodies.length, 0);
    assert.match(run.stderr, /stdio/i);
  } finally {
    await fixture.close();
  }
});

test("eval create --json with schemaVersion points at eval run --file", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--json",
          JSON.stringify({
            schemaVersion: "1",
            mode: "agentWorkflow",
            suite: { id: "s_billing", name: "Billing" },
          })
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.equal(fixture.createBodies.length, 0);
    assert.match(run.stderr, /eval run --file/);
  } finally {
    await fixture.close();
  }
});

test("eval create rejects an invalid suite definition as a usage error", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--json",
          JSON.stringify({ name: "No cases", servers: ["Ready Server"] })
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.equal(fixture.createBodies.length, 0);
    assert.match(run.stderr, /USAGE_ERROR/);
  } finally {
    await fixture.close();
  }
});

test("eval create rejects an unknown --json key as a usage error", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "create",
          "--json",
          JSON.stringify({
            project: "proj-alpha",
            name: "Authored smoke",
            servers: ["Ready Server"],
            model: "anthropic/claude-haiku-4.5",
            cases: [
              {
                title: "t",
                steps: [{ id: "s1", kind: "prompt", prompt: "q" }],
              },
            ],
            hostz: [],
          })
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.equal(fixture.createBodies.length, 0);
    assert.match(run.stderr, /USAGE_ERROR/);
    assert.match(run.stderr, /hostz/);
  } finally {
    await fixture.close();
  }
});

test("eval create rejects malformed JSON in --json", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(evalArgv(fixture.baseUrl, "create", "--json", "{ not json"), {
        telemetry: telemetryDisabled,
      })
    );

    assert.equal(run.result.exitCode, 2);
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval steps returns per-authored-step results for an iteration", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "steps",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--iteration",
            "iter-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout) as {
      runId: string;
      iterationId: string;
      steps: Array<{ stepId: string; status: string }>;
    };
    assert.equal(payload.runId, "run-1");
    assert.equal(payload.iterationId, "iter-1");
    assert.deepEqual(
      payload.steps.map((s) => [s.stepId, s.status]),
      [
        ["s1", "ok"],
        ["s2", "fail"],
      ]
    );
  } finally {
    await fixture.close();
  }
});

test("eval video surfaces the iteration's resolved replay URL", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "video",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--iteration",
            "iter-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout) as {
      runId: string;
      iterationId: string;
      videoUrl: string;
    };
    assert.equal(payload.runId, "run-1");
    assert.equal(payload.iterationId, "iter-1");
    assert.equal(payload.videoUrl, "https://blob.example.com/run.webm");
  } finally {
    await fixture.close();
  }
});

test("eval cancel POSTs the cancel and echoes the cancelled run", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "cancel",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout) as {
      run: { id: string; status: string; result: string };
    };
    assert.equal(payload.run.id, "run-1");
    assert.equal(payload.run.status, "cancelled");
    assert.equal(payload.run.result, "cancelled");
  } finally {
    await fixture.close();
  }
});

test("eval cases run starts a persisted single-case run with caseIds", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "cases",
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--case",
            "case-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout) as {
      runId: string;
      case: { id: string };
    };
    assert.equal(payload.runId, "run-case");
    assert.equal(payload.case.id, "case-1");
    // The run-create POST carried the single-case filter.
    const runBody = fixture.createBodies.at(-1) as { caseIds?: string[] };
    assert.deepEqual(runBody.caseIds, ["case-1"]);
  } finally {
    await fixture.close();
  }
});

test("eval cases run --mode frozen starts a frozen run", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "cases",
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--case",
            "case-1",
            "--mode",
            "frozen"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const runBody = fixture.createBodies.at(-1) as { mode?: string };
    assert.equal(runBody.mode, "frozen");
  } finally {
    await fixture.close();
  }
});

test("eval run refuses a --mode other than live or frozen before launching", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--mode",
          "replay"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /live, frozen/);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run --environment resolves the name and reports the pinned revision", async () => {
  // ATTACHED to the suite, because the op checks attachment client-side now:
  // a fan-out issues one launch per target, so an unattached one has to fail
  // before its siblings start spending rather than after.
  const fixture = await startEvalFixture({
    suiteDetail: { environmentIds: ["env-staging"] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--environment",
            "staging"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout) as {
      environment: { id: string; name: string; revision: number } | null;
    };
    assert.deepEqual(payload.environment, {
      id: "env-staging",
      name: "Staging",
      revision: 4,
    });
    const runBody = fixture.createBodies.at(-1) as { environmentId?: string };
    assert.equal(runBody.environmentId, "env-staging");
  } finally {
    await fixture.close();
  }
});

test("eval run rejects --environment together with --server before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--environment",
          "Staging",
          "--server",
          "Ready Server"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /either environment or servers/);
    // The CLI calls the operation directly, so this guard has to live in the
    // execute body — a schema-only refine would never fire here.
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update rejects an unknown --json key as a usage error", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "update",
          "--suite",
          "suite-1",
          "--json",
          JSON.stringify({ hostz: [] })
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.equal(fixture.createBodies.length, 0);
    assert.match(run.stderr, /USAGE_ERROR/);
    assert.match(run.stderr, /hostz/);
  } finally {
    await fixture.close();
  }
});

/**
 * The flag REPLACES the body's attachment list, as it always did.
 *
 * `--client` writes the operation's `clients` field while a `--json` body
 * carrying the pre-rename `hosts` would stay put beside it. Two replace-all
 * attachment lists is a refusal by design, so leaving both would turn a body
 * that used to be silently overridden into a hard failure.
 */
test("eval update --client replaces a --json body's hosts rather than colliding", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--json",
            JSON.stringify({ hosts: [{ host: "From The File" }] }),
            "--client",
            "From The Flag"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      hosts?: Array<{ host: string }>;
    };
    assert.deepEqual(patchBody.hosts, [{ host: "From The Flag" }]);
  } finally {
    await fixture.close();
  }
});

test("eval update --host replaces a --json body's hosts too", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--json",
            JSON.stringify({ hosts: [{ host: "From The File" }] }),
            "--host",
            "From The Flag"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      hosts?: Array<{ host: string }>;
    };
    assert.deepEqual(patchBody.hosts, [{ host: "From The Flag" }]);
  } finally {
    await fixture.close();
  }
});

test("eval update --judge on writes enabled AND autoRun together", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--judge",
            "on",
            "--judge-threshold",
            "0.8"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { judge?: Record<string, unknown> };
    };
    // `enabled` alone is a no-op — it already defaults on, and the grader
    // gates on `autoRun`. One flag, both fields, matching the app's switch.
    assert.deepEqual(patchBody.settings?.judge, {
      enabled: true,
      autoRun: true,
      threshold: 0.8,
    });
  } finally {
    await fixture.close();
  }
});

test("eval update --judge off turns autoRun off with it", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--judge",
            "off"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { judge?: Record<string, unknown> };
    };
    assert.deepEqual(patchBody.settings?.judge, {
      enabled: false,
      autoRun: false,
    });
  } finally {
    await fixture.close();
  }
});

test("eval update rejects an unusable --judge-threshold before any write", async () => {
  const fixture = await startEvalFixture();
  try {
    // "" and "   " are the interesting ones: `Number("")` is 0, a perfectly
    // valid threshold, so a blank flag would otherwise pass the range check
    // and silently set "every case passes" (`passed = score >= 0`).
    for (const value of ["80", "", "   ", "abc", "-0.1"]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--judge-threshold",
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );

      assert.notEqual(
        run.result.exitCode,
        0,
        `accepted ${JSON.stringify(value)}`
      );
      assert.match(
        run.stderr,
        /--judge-threshold must be a number between 0 and 1/
      );
    }
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update still accepts an explicit --judge-threshold 0", async () => {
  // Rejecting blank must not reject a threshold someone deliberately set to 0.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--judge-threshold",
            "0"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { judge?: Record<string, unknown> };
    };
    assert.equal(patchBody.settings?.judge?.threshold, 0);
  } finally {
    await fixture.close();
  }
});

test("eval environments set PATCHes the resolved ids in the given order", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "environments",
            "set",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--environment",
            "Prod",
            "env-staging"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      environmentIds?: string[] | null;
    };
    assert.deepEqual(patchBody.environmentIds, ["env-prod", "env-staging"]);
  } finally {
    await fixture.close();
  }
});

test("eval environments clear sends an explicit null", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "environments",
            "clear",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      environmentIds?: string[] | null;
    };
    assert.equal(patchBody.environmentIds, null);
  } finally {
    await fixture.close();
  }
});

test("eval environments set rejects an unknown environment before any write", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "environments",
          "set",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--environment",
          "Staging",
          "ghost"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    // The failure names the bad selector AND enumerates the real choices, so a
    // typo is one round trip to fix rather than a bare "not found". Quotes are
    // matched loosely because the payload is JSON-encoded here.
    assert.match(run.stderr, /Project environment .*ghost.* was not found/);
    assert.match(run.stderr, /Staging \(id: env-staging\)/);
    assert.match(run.stderr, /Prod \(id: env-prod\)/);
    // Resolution failing means nothing is PATCHed — a partially-attached suite
    // is worse than an unattached one.
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run appends a View link in human format", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1"
          ),
          // Explicit: the CLI resolves the default format from TTY-ness, and
          // a captured test stream is never a TTY (so it defaults to json).
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const lines = run.stdout.trimEnd().split("\n");
    assert.equal(
      lines[lines.length - 1],
      "View: http://127.0.0.1:" +
        new URL(fixture.baseUrl).port +
        "/evaluate/suite/suite-1/runs/run-case?project=proj-alpha"
    );
  } finally {
    await fixture.close();
  }
});

test("eval status appends a View link in human format", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const lines = run.stdout.trimEnd().split("\n");
    assert.equal(
      lines.at(-1),
      "View: http://127.0.0.1:" +
        new URL(fixture.baseUrl).port +
        "/evaluate/suite/suite-1/runs/run-1?project=proj-alpha"
    );
  } finally {
    await fixture.close();
  }
});

test("eval status renders an actionable decision summary for failed runs", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-failed"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    // The canonical contract, rendered through its labels. The count carries
    // the population it counted — this run was decided by the suite-wide
    // accuracy threshold, so its
    // stored summary counts TRIALS, and saying "cases" would be a different
    // claim about the same numbers.
    assert.match(
      run.stdout,
      /Decision summary: failed \(suite accuracy threshold\) — 0\/1 iteration passed/
    );
    assert.match(run.stdout, /First failed stage: Tool call/);
    assert.match(run.stdout, /Failure category: call arguments/);
    assert.match(
      run.stdout,
      /Next action: review the authored arguments against the tool input schema/
    );
    // The evidence pointer links straight to the iteration in the app.
    assert.match(
      run.stdout,
      new RegExp(
        `Trace: http://127\\.0\\.0\\.1:${new URL(fixture.baseUrl).port}/evaluate/suite/suite-1/runs/run-failed\\?iteration=iter-failed&project=proj-alpha`
      )
    );
    assert.match(run.stdout, /View: /);
    assert.equal(run.stderr.includes("Decision summary:"), false);
    // Raw wire enums never reach a human.
    assert.equal(run.stdout.includes("argumentMismatch"), false);
  } finally {
    await fixture.close();
  }
});

test("eval status reports a crashed run as undecided, not as a regression", async () => {
  // `status: "failed"` is an EXECUTION failure: the runner died, so the counts
  // it recorded describe the trials it happened to reach rather than the run it
  // was asked to perform. Reporting that as a verdict is fail-open, which is
  // exactly the reading `eval gate` already refuses.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-crashed"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.match(run.stdout, /Decision summary: no verdict established/);
    assert.match(run.stdout, /Why: the run stopped before it finished/);
    // Not a failure, and no counts: the numbers it recorded describe a decision
    // nobody took.
    assert.doesNotMatch(run.stdout, /Decision summary: failed/);
    assert.doesNotMatch(run.stdout, /iterations passed/);
    // The diagnostics still render — evidence under a withheld verdict is
    // still evidence.
    assert.match(run.stdout, /First failed stage: Tool call/);
  } finally {
    await fixture.close();
  }
});

test("eval status prefers the decision-summary endpoint when the API has one", async () => {
  // The endpoint is the primary surface; the client-side assembly exists for
  // deployments that predate it. Both go through the same assembler, so this
  // pins WHICH read happened rather than what it produced.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-inconclusive"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.ok(
      fixture.requests.some((path) =>
        path.endsWith("/eval-runs/run-inconclusive/decision-summary")
      ),
      "expected the CLI to call the decision-summary endpoint"
    );
    // An INCONCLUSIVE run is not a failure, and the decision's own reasons are
    // the only place that says which validity check withheld the verdict.
    assert.match(run.stdout, /Decision summary: inconclusive/);
    assert.match(
      run.stdout,
      /Why: the evaluator failed too often for this run to describe the server/
    );
    assert.doesNotMatch(run.stdout, /Decision summary: failed/);
  } finally {
    await fixture.close();
  }
});

test("eval stage-analytics reads one run's funnel", async () => {
  // Stage analytics was reachable from the web app and from nowhere else: the
  // route and the client method both existed and no CLI command wrapped them.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "stage-analytics",
          "--project",
          "proj-alpha",
          "--run",
          "run-failed",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const document = JSON.parse(run.stdout.trim());
    assert.equal(document.analyticsState, "measured");
    assert.equal(document.runId, "run-failed");
    assert.equal(document.suiteId, "suite-1");
    // VERBATIM: reshaping the funnel here would be a second reading of it.
    assert.deepEqual(document.analytics, STAGE_ANALYTICS_DOCUMENT);
  } finally {
    await fixture.close();
  }
});

test("eval description-experiment propose resolves the project like its siblings", async () => {
  // The propose input schema REQUIRES `project`, and the command validates
  // before the cloud CLI fills it in — so without `projectOptional`, omitting
  // --project was a usage error on the one command where it should not be.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "description-experiment",
          "propose",
          "--run",
          "run-failed",
          "--tool",
          "tool_a",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0, run.stderr);
    const document = JSON.parse(run.stdout.trim());
    assert.equal(document.project.id, "proj-alpha");
    assert.equal(document.experiment.id, "exp-1");
    assert.equal(document.experiment.status, "proposing");
    assert.ok(
      fixture.requestUrls.includes(
        "/api/v1/projects/proj-alpha/eval-runs/run-failed/description-experiments"
      ),
      fixture.requestUrls.join("\n")
    );
  } finally {
    await fixture.close();
  }
});

test("eval description-experiment start refuses out-of-range flags before any request", async () => {
  // The operation schema holds the documented limits; the command validates
  // against it so a bad flag is a usage error, not a request.
  const fixture = await startEvalFixture();
  try {
    for (const [flag, value, field] of [
      ["--iterations", "11", "iterationOverride"],
      ["--repetitions", "11", "iterationOverride"],
      ["--max-iterations", "401", "maxTrials"],
      ["--max-trials", "401", "maxTrials"],
      ["--case-scope", "some", "caseScope"],
    ] as const) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "description-experiment",
            "start",
            "--experiment",
            "exp-1",
            flag,
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(
        run.result.exitCode,
        2,
        `accepted ${flag} ${value}: ${run.stderr}`
      );
      assert.match(run.stderr, new RegExp(`Invalid input:.*${field}`));
    }
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("both spellings of a count flag are a usage error, not a precedence rule", async () => {
  // `--iterations` is canonical and `--repetitions` its legacy spelling; a
  // script passing both mid-migration must stop, not silently launch with one.
  const fixture = await startEvalFixture();
  try {
    for (const [argv, message] of [
      [
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--iterations",
          "1",
          "--repetitions",
          "2"
        ),
        /Use --iterations or --repetitions, not both — they are two spellings of one flag\./,
      ],
      [
        evalArgv(
          fixture.baseUrl,
          "description-experiment",
          "start",
          "--experiment",
          "exp-1",
          "--max-iterations",
          "10",
          "--max-trials",
          "20"
        ),
        /Use --max-iterations or --max-trials, not both — they are two spellings of one flag\./,
      ],
    ] as const) {
      const run = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(run.result.exitCode, 2, run.stderr);
      assert.match(run.stderr, message);
    }
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval stage-analytics lists a suite's runs and forwards paging", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "stage-analytics",
          "--project",
          "proj-alpha",
          "--suite",
          "Smoke",
          "--limit",
          "5",
          "--cursor",
          "page-2",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const page = JSON.parse(run.stdout.trim());
    // ONE DOCUMENT PER RUN. A listing is a trend series, never an aggregate,
    // so the shape a caller gets back is a list of complete documents.
    assert.deepEqual(page.items, [STAGE_ANALYTICS_DOCUMENT]);
    assert.deepEqual(page.suite, { id: "suite-1", name: "Smoke" });
    const query = fixture.stageAnalyticsListQueries[0] ?? "";
    assert.match(query, /[?&]limit=5(&|$)/);
    assert.match(query, /[?&]cursor=page-2(&|$)/);
  } finally {
    await fixture.close();
  }
});

test("eval stage-analytics refuses both selectors and neither", async () => {
  // `--run` and `--suite` address two genuinely different reads. "Neither" has
  // nothing to fetch; "both" would silently pick one and answer a question the
  // caller did not ask.
  const fixture = await startEvalFixture();
  try {
    for (const args of [
      [] as string[],
      ["--run", "run-failed", "--suite", "Smoke"],
    ]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "stage-analytics",
            "--project",
            "proj-alpha",
            ...args
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 2, JSON.stringify(args));
    }
    // Paging flags belong to the listing: a single run has ONE document, and
    // accepting them there would imply pages that do not exist.
    const paged = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "stage-analytics",
          "--project",
          "proj-alpha",
          "--run",
          "run-failed",
          "--limit",
          "5"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(paged.result.exitCode, 2);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval stage-analytics tells an absent document from an absent route", async () => {
  // THE WHOLE RISK OF THIS COMMAND, in one test. Both arrive as 404 and only
  // one of them is a fact about the run.
  const absent = await startEvalFixture({ stageAnalyticsAbsent: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          absent.baseUrl,
          "stage-analytics",
          "--project",
          "proj-alpha",
          "--run",
          "run-failed",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0, "an unmeasured run is not an error");
    const document = JSON.parse(run.stdout.trim());
    assert.equal(document.analyticsState, "unmeasured");
    assert.equal(document.analytics, null);
    // Still addressable: a reader told "unmeasured" can still open the run.
    assert.equal(document.runId, "run-failed");
  } finally {
    await absent.close();
  }

  const missing = await startEvalFixture({ stageAnalyticsRouteMissing: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          missing.baseUrl,
          "stage-analytics",
          "--project",
          "proj-alpha",
          "--run",
          "run-failed",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    // An ERROR, not a document. Rendering this as "never measured" would
    // report every run on the deployment as unmeasured — a claim about our
    // rollout dressed up as a claim about their evals.
    assert.notEqual(run.result.exitCode, 0);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]!);
    assert.match(failure.error.message, /does not serve eval stage analytics/);
    assert.match(failure.error.message, /not about the run/);
    assert.equal(run.stdout.includes("unmeasured"), false);
  } finally {
    process.exitCode = 0;
    await missing.close();
  }
});

test("eval status pages its diagnostics on request", async () => {
  // Without flags the command silently returned the first 20 diagnostics of a
  // run that might have two hundred, and `diagnostics.complete: false` was the
  // only hint — one a reader who never learned the field exists cannot act on.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "status",
          "--project",
          "proj-alpha",
          "--run",
          "run-inconclusive",
          "--diagnostics-limit",
          "1",
          "--diagnostics-cursor",
          "page-2",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const asked = fixture.requestUrls.find((path) =>
      path.includes("/eval-runs/run-inconclusive/decision-summary")
    );
    assert.ok(asked, "expected the decision-summary endpoint to be called");
    assert.match(asked!, /[?&]limit=1(&|$)/);
    assert.match(asked!, /[?&]cursor=page-2(&|$)/);
  } finally {
    await fixture.close();
  }
});

test("eval status rejects a garbage diagnostics limit as a usage error", async () => {
  // Exit 2, before any network call: a bad flag is the caller's mistake and
  // must not be reported as a verdict or an outage. The schema's own 1..200
  // bound is what a value like 500 fails against — the cast this replaced
  // would have carried it to the wire.
  const fixture = await startEvalFixture();
  try {
    for (const bad of ["0", "-1", "2.5", "banana"]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-failed",
            "--diagnostics-limit",
            bad
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 2, `--diagnostics-limit ${bad}`);
    }
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "status",
          "--project",
          "proj-alpha",
          "--run",
          "run-failed",
          "--diagnostics-limit",
          "500"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2, "above the schema's 1..200 bound");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval status leads with the first break, and expands the chain on --stages", async () => {
  const fixture = await startEvalFixture();
  try {
    const compact = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-failed"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    // DEFAULT-ON. The chain line is the answer the summary owes a reader, not
    // an enrichment behind a flag, and it sits above the per-trial detail.
    assert.match(
      compact.stdout,
      /First break: Tool call — the call arguments did not match what the case expects \(1 of 1 measured iteration\)/
    );
    // The six rows are the DETAILED layer and stay off by default, so an
    // existing caller's output volume does not grow underneath it.
    assert.equal(compact.stdout.includes("Chain:"), false);

    const detailed = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-failed",
            "--stages"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.match(detailed.stdout, /Chain:/);
    assert.match(detailed.stdout, /Connection: passed/);
    assert.match(
      detailed.stdout,
      /Response: never ran \(an earlier stage failed\)/
    );
    // Every value through the label maps, on the detailed layer too.
    assert.equal(detailed.stdout.includes("notReached"), false);
    assert.equal(detailed.stdout.includes("argumentMismatch"), false);
  } finally {
    await fixture.close();
  }
});

test("eval status does not invent a stage for a setup abort", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-setup"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.match(
      run.stdout,
      /First failed stage: none was established — the run never reached the server's stages/
    );
    // A setup abort still has a category and an action; what it does NOT have
    // is a stage, and manufacturing one to hang the evidence link on would be a
    // claim about where the run broke that nothing established.
    assert.match(run.stdout, /Failure category: setup/);
    assert.doesNotMatch(run.stdout, /Evidence at /);
  } finally {
    await fixture.close();
  }
});

test("--format json output stays byte-identical — no View line", async () => {
  const fixture = await startEvalFixture();
  try {
    for (const args of [
      ["run", "--project", "proj-alpha", "--suite", "suite-1"],
      ["status", "--project", "proj-alpha", "--run", "run-1"],
    ]) {
      const run = await captureProcessOutput(() =>
        main([...evalArgv(fixture.baseUrl, ...args), "--format", "json"], {
          telemetry: telemetryDisabled,
        })
      );

      assert.equal(run.result.exitCode, 0);
      // Scripts parse this stream. One line, still valid JSON end to end.
      assert.equal(run.stdout.trimEnd().split("\n").length, 1);
      assert.doesNotThrow(() => JSON.parse(run.stdout));
      assert.ok(!run.stdout.includes("View:"));
    }
  } finally {
    await fixture.close();
  }
});

test("eval run --format json emits exactly one document, containing disclosure", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.equal(run.stdout.trimEnd().split("\n").length, 1);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.disclosure.contractVersion, 1);
    assert.equal(parsed.disclosure.execution.engine, "emulated");
    assert.equal(fixture.disclosureRequests.length, 1);
  } finally {
    await fixture.close();
  }
});

async function withTempAuthFile<T>(
  fn: (configDir: string) => Promise<T>
): Promise<T> {
  const prevAuthFile = process.env.MCPJAM_AUTH_FILE;
  const configDir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eftw64-cfg-"));
  process.env.MCPJAM_AUTH_FILE = path.join(configDir, "auth.json");
  try {
    return await fn(configDir);
  } finally {
    if (prevAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = prevAuthFile;
  }
}

test("eval run prints the disclosure block in human mode, before the run link", async () => {
  await withTempAuthFile(async () => {
    const fixture = await startEvalFixture();
    try {
      const run = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 0);
      const viewIndex = run.stdout.indexOf("View:");
      const disclosureIndex = run.stdout.indexOf("Pre-run disclosure:");
      assert.notEqual(viewIndex, -1);
      assert.notEqual(disclosureIndex, -1);
      // Pre-run disclosure prints before the launch (and therefore before View:).
      assert.ok(disclosureIndex < viewIndex);
      assert.match(run.stdout, /Execution: emulated · your own machine/);
      assert.match(
        run.stdout,
        /Model: openai\/gpt-5\.4-mini — gateway or openrouter \(currently: gateway\)/
      );
      assert.match(run.stdout, /Capture: full · reporting standard/);
      assert.match(run.stdout, /Redaction: credential-shaped — NOT a DLP system/);
      assert.match(
        run.stdout,
        /Analysis providers: zero data retention and no training required on platform-key analysis calls — NOT applied to: customer Playground chat/
      );
      assert.match(run.stdout, /Export defaults: excludes content/);
      assert.match(
        run.stdout,
        /Analysis: Goal-completion judge fires only if explicitly requested, may send evidence to OpenRouter \(openrouter\.ai\)/
      );
      assert.match(
        run.stdout,
        /Analysis: Run insights report fires automatically on completion, may send evidence to A wholly different destination/
      );
      assert.match(run.stdout, /Retention: swept after 30 day\(s\)/);
      assert.match(run.stdout, /Region: not stated/);
      assert.equal(run.stdout.includes("kept-indefinitely"), false);
    } finally {
      await fixture.close();
    }
  });
});

test("eval run --host prints a disclosure block, forwarding the host (G4c)", async () => {
  // Before G4c a `--host` run printed NO disclosure block at all: the SDK
  // skipped the fetch because the contract had no host selector. The human
  // renderer never needed a change — it prints whatever comes back — so this
  // asserts the un-refusal end to end: the host reaches the query, and the
  // block appears for a host-targeted launch exactly as for an ordinary one.
  await withTempAuthFile(async () => {
    const fixture = await startEvalFixture({
      suiteDetail: { hosts: [{ id: "host-claude", name: "Claude" }] },
    });
    try {
      const run = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1",
              "--host",
              "Claude"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 0);
      assert.equal(fixture.disclosureRequests.length, 1);
      assert.equal(fixture.disclosureRequests[0]?.host, "host-claude");
      // ONE AXIS — never a host and an environment in the same query.
      assert.equal(fixture.disclosureRequests[0]?.environmentId, null);
      assert.equal(fixture.disclosureRequests[0]?.environmentIds, null);
      assert.notEqual(run.stdout.indexOf("Pre-run disclosure:"), -1);
      assert.match(run.stdout, /Execution: emulated · your own machine/);
      // WHAT WAS DISCLOSED IS WHAT RAN. Asserting only the disclosure query
      // would still pass if the launch dropped the host or picked a different
      // one — the exact divergence this contract exists to rule out.
      const launched = fixture.runBodies.at(-1) as Record<string, unknown>;
      assert.equal(launched.namedHostId, "host-claude");
      assert.equal(launched.environmentId, undefined);
    } finally {
      await fixture.close();
    }
  });
});

test("eval run prints a disclosure-unavailable line in human mode when the fetch fails", async () => {
  // An absent disclosure with NO output at all is indistinguishable from "no
  // disclosure feature on this build" — this is the failure counterpart to
  // the happy-path block above.
  const fixture = await startEvalFixture({ disclosureUnavailable: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.match(
      run.stdout,
      /Pre-run disclosure unavailable: this deployment predates the pre-run disclosure contract/
    );
    assert.equal(run.stdout.includes("Pre-run disclosure:"), false);
  } finally {
    await fixture.close();
  }
});

test("eval run --wait writes failed JSON and JUnit reports before returning", async () => {
  const fixture = await startEvalFixture({ runCaseResult: "failed" });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const jsonPath = path.join(directory, "report.json");
  const junitPath = path.join(directory, "report.xml");
  try {
    const jsonRun = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--reporter",
          "json-summary",
          "--out",
          jsonPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const jsonRaw = await readFile(jsonPath, "utf8");
    const json = JSON.parse(jsonRaw);

    // A run that COMPLETED having FAILED its cases is the one and only
    // producer of exit 1 under --wait's six-code contract.
    assert.equal(jsonRun.result.exitCode, 1);
    assert.deepEqual(
      {
        schemaVersion: json.schemaVersion,
        kind: json.kind,
        passed: json.passed,
        summary: json.summary,
        caseCount: json.cases.length,
      },
      {
        schemaVersion: 1,
        kind: "eval-run",
        passed: false,
        summary: {
          total: 1,
          passed: 0,
          failed: 1,
          byCategory: {
            eval: { total: 1, passed: 0, failed: 1 },
          },
        },
        caseCount: 1,
      }
    );
    assert.equal(json.cases[0].error, "Authorization: [REDACTED]");
    assert.equal(jsonRaw.includes("top-secret"), false);
    // A reporter's stdout output must stay ONE parseable document: the
    // pre-run disclosure block prints from `onDisclosure` on this same
    // stream, and if it isn't suppressed for a reporter run it prepends
    // "Pre-run disclosure:" prose ahead of the JSON, breaking a CI caller
    // that parses stdout as JSON.
    assert.equal(jsonRun.stdout.includes("Pre-run disclosure:"), false);
    JSON.parse(jsonRun.stdout);

    const junitRun = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--reporter",
          "junit-xml",
          "--out",
          junitPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const junit = await readFile(junitPath, "utf8");

    assert.equal(junitRun.result.exitCode, 1);
    assert.match(junit, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.equal(junit.match(/<testcase /g)?.length, 1);
    assert.match(junit, /tests="1"/);
    assert.match(junit, /failures="1"/);
    assert.match(junit, /<failure message="Authorization: \[REDACTED\]"/);
    assert.equal(junit.includes("top-secret"), false);
    assert.equal(junitRun.stdout.includes("Pre-run disclosure:"), false);
    assert.match(junitRun.stdout, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  } finally {
    await fixture.close();
  }
});

test("eval run --format human --reporter redirects the disclosure block to stderr, not stdout", async () => {
  // A CI user on --reporter is the population most likely to want a record
  // of what a run discloses, and the fetch happens regardless of whether
  // anyone consumes it — fully suppressing the block would leave them no
  // route to it at all. stderr keeps stdout a single parseable document
  // while still surfacing the disclosure somewhere visible.
  await withTempAuthFile(async () => {
    const fixture = await startEvalFixture({ runCaseResult: "failed" });
    const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
    const jsonPath = path.join(directory, "report.json");
    try {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait",
            "--reporter",
            "json-summary",
            "--out",
            jsonPath,
            "--format",
            "human"
          ),
          { telemetry: telemetryDisabled }
        )
      );

      // A completed run with a failed verdict is the sole producer of exit 1
      // under --wait's six-code contract (E1) — unrelated to this test's own
      // concern (where the disclosure block gets routed).
      assert.equal(run.result.exitCode, 1);
      assert.equal(run.stdout.includes("Pre-run disclosure:"), false);
      JSON.parse(await readFile(jsonPath, "utf8"));
      assert.match(run.stderr, /Pre-run disclosure:/);
      assert.match(run.stderr, /Execution: emulated · your own machine/);
    } finally {
      // A nonzero exit code otherwise leaks into `process.exitCode` for
      // whichever `main()` call in this file runs last.
      process.exitCode = 0;
      await fixture.close();
    }
  });
});

test("eval run --wait --format human prints verdict and View link first, Trace as an app URL, and omits raw JSON", async () => {
  await withTempAuthFile(async () => {
    const fixture = await startEvalFixture({ runCaseResult: "failed" });
    try {
      const run = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1",
              "--wait"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 1);
      const verdictIndex = run.stdout.indexOf("Decision summary:");
      const viewIndex = run.stdout.indexOf("View:");
      const disclosureIndex = run.stdout.indexOf("Pre-run disclosure:");
      assert.notEqual(verdictIndex, -1);
      assert.notEqual(viewIndex, -1);
      assert.notEqual(disclosureIndex, -1);
      // Pre-run disclosure prints ahead of launch; post-run output leads with
      // verdict before the View link.
      assert.ok(
        disclosureIndex < verdictIndex,
        "pre-run disclosure must precede verdict"
      );
      assert.ok(verdictIndex < viewIndex, "verdict must precede View link");
      // Human output must not dump raw JSON payload.
      assert.equal(run.stdout.includes('"launch":'), false);
      // Trace line must be a clickable app URL, not an API-relative path.
      const port = new URL(fixture.baseUrl).port;
      assert.match(
        run.stdout,
        new RegExp(
          `Trace: http://127\\.0\\.0\\.1:${port}/evaluate/suite/suite-1/runs/run-case\\?iteration=iter-case&project=proj-alpha`
        )
      );
    } finally {
      process.exitCode = 0;
      await fixture.close();
    }
  });
});

test("eval run --wait --format human shows the data-handling notice once per disclosure digest", async () => {
  await withTempAuthFile(async () => {
    let currentDigest = "digest-v1";
    const fixture = await startEvalFixture({
      disclosureDigest: () => currentDigest,
    });
    try {
      const argv = [
        ...evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait"
        ),
        "--format",
        "human",
      ];
      const first = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(first.result.exitCode, 0);
      assert.match(first.stdout, /Pre-run disclosure:/);
      assert.match(first.stdout, /Execution: emulated · your own machine/);
      assert.ok(
        first.stdout.indexOf("Pre-run disclosure:") <
          first.stdout.indexOf("Decision summary:")
      );

      const second = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(second.result.exitCode, 0);
      assert.equal(second.stdout.includes("Pre-run disclosure:"), false);
      assert.equal(second.stdout.includes("Execution: emulated"), false);
      assert.ok(second.stdout.startsWith("Decision summary:"));

      // When the disclosure digest changes, the full block shows once for the new version.
      currentDigest = "digest-v2";
      const third = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(third.result.exitCode, 0);
      assert.match(third.stdout, /Pre-run disclosure:/);
      assert.match(third.stdout, /Execution: emulated · your own machine/);

      const fourth = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(fourth.result.exitCode, 0);
      assert.equal(fourth.stdout.includes("Pre-run disclosure:"), false);
    } finally {
      await fixture.close();
    }
  });
});

test("formatDisclosureNotice prints 'Retention: not stated' when retention days are missing", () => {
  const rendered = formatDisclosureNotice({
    contractVersion: 1,
    computedAt: 1_700_000_000_000,
    digest: "digest-missing-days",
    executionAbsence: { kind: "ingested-run", reason: "ingested locally" },
    capture: {
      captureLevel: "full",
      reportingMode: "standard",
      tiersImplemented: false,
      redaction: {
        kind: "credential-shaped",
        module: "credential-shaped-ingest-redaction",
        isDlp: false,
        limitation: "not DLP",
        appliesTo: [],
      },
      exportDefaults: {
        includeContent: false,
        ruleLocation: "trace-export-redaction",
        note: "redacts content by default",
      },
    },
    analysis: [],
    retention: {
      planName: "free",
      policyDays: null,
      source: "Organization plan entitlements",
      enforced: true,
      enforcementBlockers: [],
      effectiveToday: "swept-after-policy-days",
      evidentiaryClasses: [],
      backupStatement: {
        vendor: "Convex",
        capturedAt: "2026-08-23",
        sourceUrl: "https://docs.convex.dev/database/backup-restore",
        statements: [],
      },
    },
    region: { stated: false, reason: "not configured" },
    subprocessors: [
      {
        vendor: "OpenRouter",
        role: "Model routing",
        dataCategories: ["prompts"],
        capturedAt: "2026-08-23",
        sourceUrl: "https://openrouter.ai/privacy",
        statements: [],
        engaged: true,
        because: "used by run",
      },
    ],
  });
  assert.match(rendered, /Retention: not stated/);
  assert.match(rendered, /Subprocessors: OpenRouter/);
  assert.equal(rendered.includes("? day(s)"), false);
});

test("eval run survives a malformed disclosure payload, prints fallback, exits 0, and prints View:", async () => {
  await withTempAuthFile(async () => {
    const fixture = await startEvalFixture({
      disclosurePayload: {
        contractVersion: 1,
        computedAt: 1_700_000_000_000,
        digest: "malformed-digest",
      },
    });
    try {
      const run = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 0);
      assert.match(
        run.stdout,
        /Pre-run disclosure unavailable: the disclosure could not be displayed/
      );
      assert.match(run.stdout, /View: http:\/\//);
    } finally {
      await fixture.close();
    }
  });
});

test("eval run --format human fails open on corrupt or unwritable disclosure-seen.json", async () => {
  await withTempAuthFile(async (configDir) => {
    await writeFile(
      path.join(configDir, "disclosure-seen.json"),
      "{not valid json",
      "utf8"
    );
    const fixture = await startEvalFixture();
    try {
      const corruptRun = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(corruptRun.result.exitCode, 0);
      assert.match(corruptRun.stdout, /Pre-run disclosure:/);
      assert.match(corruptRun.stdout, /View: http:\/\//);

      // Point MCPJAM_AUTH_FILE under a regular file so writing disclosure-seen.json fails even as root.
      const blockingFile = path.join(configDir, "not-a-dir");
      await writeFile(blockingFile, "block", "utf8");
      process.env.MCPJAM_AUTH_FILE = path.join(blockingFile, "auth.json");
      const unwritableRun = await captureProcessOutput(() =>
        main(
          [
            ...evalArgv(
              fixture.baseUrl,
              "run",
              "--project",
              "proj-alpha",
              "--suite",
              "suite-1"
            ),
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(unwritableRun.result.exitCode, 0);
      assert.match(unwritableRun.stdout, /Pre-run disclosure:/);
      assert.match(unwritableRun.stdout, /View: http:\/\//);
    } finally {
      await fixture.close();
    }
  });
});

// The record stays on the iteration, but `--wait` no longer prints it.
test("eval run --wait does not print what each iteration ran on", async () => {
  const fixture = await startEvalFixture({
    runCaseExecution: {
      requested: { source: "legacy", modelId: "anthropic/claude-sonnet-4.5" },
      resolved: {
        rail: "openrouter",
        wireModelId: "anthropic/claude-sonnet-4.5",
        offering: { rail: "openrouter", providerKey: "openrouter" },
      },
      effectiveSettings: { maxOutputTokens: 0 },
      attempts: [],
      deviation: {
        kind: "provider_fallback",
        reason: "The openrouter fallback served the request.",
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.match(run.stdout, /View:/);
    assert.doesNotMatch(run.stdout, /Iteration provenance/);
    assert.doesNotMatch(run.stdout, /Ran on/);
    assert.doesNotMatch(run.stdout, /Deviation:/);
    assert.doesNotMatch(run.stderr, /Iteration provenance|Ran on/);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait --reporter html writes the artifact atomically and to stdout", async () => {
  const fixture = await startEvalFixture({ runCaseResult: "failed" });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const htmlPath = path.join(directory, "report.html");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--reporter",
          "html",
          "--out",
          htmlPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const html = await readFile(htmlPath, "utf8");

    // A completed run with a failed verdict is the sole producer of exit 1
    // under --wait's six-code contract (E1) — unrelated to this test's own
    // concern (whether the html reporter/artifact wiring works).
    assert.equal(run.result.exitCode, 1);
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /Authorization: \[REDACTED\]/);
    assert.equal(html.includes("top-secret"), false);
    assert.equal(/<script/i.test(html), false);
    // Written to the file AND stdout — `--out` and `--reporter` are two
    // terminals for the same run.
    assert.match(run.stdout, /^<!doctype html>/i);
    assert.equal(run.stdout, html);
  } finally {
    // A nonzero exit code otherwise leaks into `process.exitCode` for
    // whichever `main()` call in this file runs last.
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --reporter html without --wait is still a usage error", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--reporter",
          "html"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /--reporter and --out require --wait\./);
  } finally {
    await fixture.close();
  }
});

test("eval run writes an error report after a completed-run reporting failure", async () => {
  const fixture = await startEvalFixture({
    runCaseIterationFetchError: true,
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const jsonPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--out",
          jsonPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const report = JSON.parse(await readFile(jsonPath, "utf8"));

    // The run itself passed; only its report could not be assembled — "no
    // valid verdict OBSERVED" (5), never the verdict-failure code (1) and
    // never an infrastructure code (4) for something the CLI observed after
    // evaluation had already run.
    assert.equal(run.result.exitCode, 5);
    assert.equal(report.passed, false);
    assert.equal(report.cases.length, 1);
    assert.partialDeepStrictEqual(report.cases[0], {
      id: "run-case:iterations",
      category: "reporting",
      passed: false,
    });
    assert.match(report.cases[0].error, /iteration results unavailable/);
    assert.equal(report.metadata.runs[0].status, "completed");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run exits 3, not 5, when the report-fetch failure is auth-shaped", async () => {
  // Same shape as the previous test, but the iteration fetch failed with a
  // real 401 (the credential died between the terminal poll and the report
  // fetch) rather than a generic infra error. That must read as 3 (auth),
  // not 5 (no valid verdict observed) — a token that expired is a
  // different, more actionable claim than "the report never assembled".
  const fixture = await startEvalFixture({
    runCaseIterationFetchAuthError: true,
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const jsonPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--out",
          jsonPath
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OPERATIONAL_ERROR");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run writes completed cases and launch failures before a partial exit", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude Code" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": { code: "HOST_OFFLINE", message: "host unavailable" },
    },
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const jsonPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--out",
          jsonPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const report = JSON.parse(await readFile(jsonPath, "utf8"));

    // A partial fan-out whose started run PASSED is a setup defect the CLI
    // observed directly (one target never launched) — 4, not the verdict
    // code 1. See "Partial fan-out whose started runs all passed" in E1.
    assert.equal(run.result.exitCode, 4);
    assert.equal(report.passed, false);
    assert.deepEqual(
      report.cases
        .map(
          (entry: { category: string; passed: boolean; error?: string }) => ({
            category: entry.category,
            passed: entry.passed,
            ...(entry.error ? { error: entry.error } : {}),
          })
        )
        .sort((left: { category: string }, right: { category: string }) =>
          left.category.localeCompare(right.category)
        ),
      [
        { category: "eval", passed: true },
        { category: "launch", passed: false, error: "host unavailable" },
      ]
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait explains a failed run in human format, after the receipt", async () => {
  // Without this, a failing `--wait` printed a receipt and an exit code and
  // nothing about WHY — the one thing the person watching CI actually needs.
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.match(run.stdout, /Decision summary:/);
    // The receipt carries the launched run ids and must reach stdout FIRST: it
    // is the only record of a run the caller has already paid for.
    assert.ok(
      run.stdout.indexOf("run-1") < run.stdout.indexOf("Decision summary:"),
      "expected the launch receipt before the decision summary"
    );
  } finally {
    await fixture.close();
  }
});

test("eval run --wait --format json stays exactly one document", async () => {
  // The summary now travels INSIDE that document rather than being dropped for
  // JSON callers. The prose block still goes only to the human terminal — a
  // block appended after the JSON would make the stream unparseable for the CI
  // callers that read it, which is what this asserts.
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.stdout.trimEnd().split("\n").length, 1);
    assert.doesNotThrow(() => JSON.parse(run.stdout));
  } finally {
    await fixture.close();
  }
});

test("eval run --wait --format json carries the decision summary", async () => {
  // The machine consumer is the one that cannot ask a follow-up question, and
  // it was the one surface `--wait` never told what the run decided: the fetch
  // guard read `format === "human"`, so `--format json` got run ids, a status
  // and an exit code, and had to make a second call for the verdict.
  const fixture = await startEvalFixture({ runCaseResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    const receipt = JSON.parse(run.stdout.trim());
    assert.ok(
      receipt.decisionSummary,
      "expected a decisionSummary in the receipt"
    );
    // The CONTRACT shape, not a CLI-local restatement of it: same schema
    // version, same verdict vocabulary, same diagnostics envelope the API
    // returns and `get_eval_run` hands a model.
    assert.equal(
      receipt.decisionSummary.schemaVersion,
      EVAL_RUN_DECISION_SUMMARY_SCHEMA_VERSION
    );
    assert.equal(receipt.decisionSummary.runId, "run-case");
    assert.equal(receipt.decisionSummary.verdict, "failed");
    assert.ok(Array.isArray(receipt.decisionSummary.diagnostics.items));
    // WIRE ENUMS, deliberately. JSON is the stable contract; the words live in
    // the label maps every renderer reads from.
    assert.doesNotThrow(() =>
      evalRunDecisionSummarySchema.parse(receipt.decisionSummary)
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait --format human never leaks the wire enums", async () => {
  // `writeResult` pretty-prints the SAME object in human format, so a
  // `decisionSummary` left ungated lands on the terminal as raw JSON directly
  // above the label-aware block written to replace it — the narrative twice,
  // once unreadably. `eval status` has always stripped it here; these two
  // commands must too.
  const fixture = await startEvalFixture({ runCaseResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    // The prose block is still there — this is not a revert of the feature.
    assert.match(run.stdout, /Decision summary:/);
    // But the machine document is not.
    assert.equal(
      run.stdout.includes('"decisionSummary"'),
      false,
      "the raw summary must not ride on the human receipt"
    );
    for (const wire of [
      "notEstablished",
      "caseVariant",
      "argumentMismatch",
      "userValue",
    ]) {
      assert.equal(
        run.stdout.includes(wire),
        false,
        `raw ${wire} leaked into human output`
      );
    }
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval compare --format human never leaks the wire enums", async () => {
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "compare",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.match(run.stderr, /Decision summary:/);
    assert.equal(
      run.stdout.includes('"decisionSummary"'),
      false,
      "the raw summary must not ride on the human compare document"
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait still prints the launch receipt when the wait times out", async () => {
  // The run ids are the only handle a caller has on runs it has already PAID
  // for. Raising the timeout before the receipt is written left
  // `--wait --format json > out.json` holding an empty file.
  const fixture = await startEvalFixture({ runCaseStatus: "running" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--wait-timeout",
          "1",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // A wait deadline with the run still non-terminal is "no valid verdict
    // observed" (5), not the launch/completion code (1).
    assert.equal(run.result.exitCode, 5);
    const receipt = JSON.parse(run.stdout.trim());
    assert.equal(receipt.launch.targets[0].runId, "run-case");
    assert.deepEqual(receipt.runs, []);
    // The failure itself is still reported, and names the runs machine-readably
    // so a pipeline never has to parse English out of stderr.
    // stderr also carries the cloud-context announce line; the error document
    // is the last thing written to it.
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OPERATIONAL_ERROR");
    assert.deepEqual(failure.error.details.runIds, ["run-case"]);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

/**
 * B10e — the wait polls THROUGH a run held for its gating judge.
 *
 * `grading` means every trial finished and the run is waiting for the judge
 * that may still take a green away. A CLI that stopped there would report a run
 * with no verdict — and a CLI that let its default budget expire during the
 * hold would report a run whose verdict is minutes away as a timeout, which is
 * an infrastructure answer to a question the platform is about to answer.
 */
test("eval run --wait keeps polling through `grading` and reports the judge's verdict", async () => {
  const fixture = await startEvalFixture({
    runCaseStatusSequence: ["running", "grading", "completed"],
    runCaseResult: "passed",
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // The verdict the judge produced, not a timeout and not a "still grading".
    assert.equal(run.result.exitCode, 0);
    const receipt = JSON.parse(run.stdout.trim());
    assert.equal(receipt.runs[0].status, "completed");
    assert.equal(receipt.runs[0].result, "passed");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait with an explicit --wait-timeout does not extend for grading", async () => {
  // A caller who named a budget meant it. Silently spending 31 more minutes of
  // a CI job's wall clock is not a favour, so the extension is default-only.
  const fixture = await startEvalFixture({ runCaseStatus: "grading" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--wait-timeout",
          "1",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // Exit 5: no valid verdict observed. NEVER 1 — a judge that has not
    // answered is an absence of verdict, not a regression.
    assert.equal(run.result.exitCode, 5);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OPERATIONAL_ERROR");
    // The per-run cause names the status it gave up on, so a reader learns the
    // run was WAITING FOR ITS JUDGE rather than stuck mid-execution.
    assert.match(failure.error.details.waitErrors[0].error, /still grading/);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run keeps a lowercase launch failure code out of the redactor", async () => {
  // `billing_limit_reached` and friends are the v1 API's real vocabulary. Under
  // the key name `code` the telemetry redactor read them as OAuth authorization
  // codes and replaced every one with "[REDACTED]" — the out-of-credits case
  // included. SCREAMING_SNAKE codes survived either way, which is why the
  // sibling test above never caught it.
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude Code" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": {
        code: "billing_limit_reached",
        message: "out of credits",
      },
    },
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const jsonPath = path.join(directory, "report.json");
  try {
    await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--out",
          jsonPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const report = JSON.parse(await readFile(jsonPath, "utf8"));
    const launchCase = report.cases.find(
      (entry: { category: string }) => entry.category === "launch"
    );

    assert.equal(launchCase.error, "out of credits");
    assert.equal(launchCase.details.errorCode, "billing_limit_reached");
  } finally {
    await fixture.close();
  }
});

test("eval gate writes its JUnit report before a gate-failure exit", async () => {
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-gate-"));
  const junitPath = path.join(directory, "report.xml");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--min-pass-rate-percent",
          "100",
          "--reporter",
          "junit-xml",
          "--out",
          junitPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const junit = await readFile(junitPath, "utf8");

    assert.equal(run.result.exitCode, 1);
    assert.match(junit, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(junit, /<failure message="1\/2 iterations passed"/);
    assert.match(junit, /goal completion failed/);
  } finally {
    await fixture.close();
  }
});

test("eval gate exits 3 on incomplete import evidence, even though the run PASSED", async () => {
  // The run's own verdict is a clean pass and the policy is satisfied. The
  // only thing stopping it is that its imported cases do not carry the
  // decisions a gate would rely on — evidence eligibility, not a measurement
  // of the server, so exit 3 rather than exit 1.
  const fixture = await startEvalFixture({
    runOneImportEligibility: {
      status: "incomplete",
      gateable: false,
      importedCaseCount: 2,
      claimedExactCaseIds: [],
      approvedApproximationCaseIds: [],
      approvedApproximationReceipts: [],
      issues: [{ code: "APPROXIMATION_NOT_APPROVED", caseKey: "ui_abc" }],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3, run.stdout + run.stderr);
    const body = JSON.parse(run.stdout) as {
      gate: {
        outcome: string;
        verdicts: Array<{ gate: string; status: string; message: string }>;
      };
      exitCode: number;
    };
    assert.equal(body.gate.outcome, "incomplete");
    assert.equal(body.exitCode, 3);
    assert.equal(body.gate.verdicts[0].gate, "import");
    assert.equal(body.gate.verdicts[0].status, "non_gateable");
    assert.match(body.gate.verdicts[0].message, /not a test failure/);
    assert.match(body.gate.verdicts[0].message, /APPROXIMATION_NOT_APPROVED/);
  } finally {
    await fixture.close();
  }
});

test("a waiver cannot buy a green release out of incomplete import evidence", async () => {
  // The fail-open case, end to end. A waiver overrides a measured VERDICT;
  // nothing was measured here, so there is nothing to override — and flipping
  // exit 3 to 0 would let a waiver granted because the evals regressed become
  // consent to ship on evidence nobody finished reviewing.
  const fixture = await startEvalFixture({
    runOneResult: "failed",
    runOneImportEligibility: {
      status: "incomplete",
      gateable: false,
      importedCaseCount: 1,
      claimedExactCaseIds: [],
      approvedApproximationCaseIds: [],
      approvedApproximationReceipts: [],
      issues: [{ code: "APPROXIMATION_NOT_APPROVED", caseKey: "ui_abc" }],
    },
    runOneGateWaiver: {
      id: "wv_1",
      suiteId: "suite-1",
      runId: "run-1",
      reason: "hotfix ships today; tracked in ENG-1",
      expiresAt: Date.now() + 86_400_000,
      createdAt: Date.now() - 1000,
      createdBy: "usr_1",
      createdByEmail: "alice@example.com",
      active: true,
      revokedAt: null,
      policySnapshot: null,
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3, run.stdout + run.stderr);
    const body = JSON.parse(run.stdout) as {
      gate: { outcome: string; waiver?: { id: string } };
    };
    assert.equal(body.gate.outcome, "incomplete");
    // …and the waiver is still ATTACHED, so the artifact names it even though
    // it decided nothing.
    assert.equal(body.gate.waiver?.id, "wv_1");
  } finally {
    await fixture.close();
  }
});

test("eval gate is unchanged by legacy import evidence, and by none at all", async () => {
  for (const eligibility of [
    undefined,
    {
      status: "legacy",
      gateable: true,
      importedCaseCount: 0,
      claimedExactCaseIds: [],
      approvedApproximationCaseIds: [],
      approvedApproximationReceipts: [],
      issues: [],
    },
  ]) {
    const fixture = await startEvalFixture(
      eligibility ? { runOneImportEligibility: eligibility } : {}
    );
    try {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--min-pass-rate-percent",
            "100"
          ),
          { telemetry: telemetryDisabled }
        )
      );
      // A native suite gating green must keep gating green — both when the
      // platform says "no imported cases" and when it says nothing at all.
      assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
    } finally {
      await fixture.close();
    }
  }
});

test("eval gate prints the decision summary to stderr, keeping stdout parseable", async () => {
  // Human-format gate output goes to stderr on purpose: `--format human` still
  // writes ONE JSON-ish result document to stdout, and prose mixed into it is
  // how a pipeline stops being able to parse the stream.
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--min-pass-rate-percent",
            "100"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    assert.match(run.stderr, /Decision summary:/);
    assert.match(run.stderr, /Diagnostics: /);
    assert.equal(run.stdout.includes("Decision summary:"), false);
  } finally {
    await fixture.close();
  }
});

test("eval gate's own verdict is unaffected by the summary it prints", async () => {
  // The summary EXPLAINS the run; the gate's policy decides the exit code. The
  // failure mode this guards is the summary's verdict quietly becoming the
  // gate's — a run the gate passes must not exit 1 because the summary
  // described a failing trial underneath a passing case.
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--min-pass-rate-percent",
            "10"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.match(run.stderr, /Decision summary:/);
  } finally {
    await fixture.close();
  }
});

test("eval gate --reporter html --out writes an HTML report before a gate-failure exit", async () => {
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-gate-"));
  const htmlPath = path.join(directory, "report.html");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--min-pass-rate-percent",
          "100",
          "--reporter",
          "html",
          "--out",
          htmlPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const html = await readFile(htmlPath, "utf8");

    assert.equal(run.result.exitCode, 1);
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /1\/2 iterations passed/);
    assert.match(html, /goal completion failed/);
    assert.equal(/<script/i.test(html), false);
    // A measured gate failure — MUST stay red, not the neutral incomplete
    // color a fetch/wait failure gets below.
    assert.match(html, /badge-fail">failed/);
  } finally {
    await fixture.close();
  }
});

// A gate that never got to evaluate (network/auth/timeout, or an unreadable
// run) is INCOMPLETE, not a measured failure — the whole reason it exits 3
// and not 1. `--reporter`/`--out` must still be honored on this path, and the
// HTML verdict must render neutral, never the same red a real failure gets.
test("eval gate --reporter html --out honors the reporter on a fetch failure, and renders it neutral", async () => {
  const fixture = await startEvalFixture();
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-gate-"));
  const htmlPath = path.join(directory, "report.html");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          // No route mocks this run id: the fixture's default 404 makes
          // `getEvalRun` throw, landing in the fetch-failure catch path.
          "--run",
          "run-does-not-exist",
          "--reporter",
          "html",
          "--out",
          htmlPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const html = await readFile(htmlPath, "utf8");

    assert.equal(run.result.exitCode, 3);
    assert.match(html, /^<!doctype html>/i);
    assert.match(run.stdout, /^<!doctype html>/i);
    assert.equal(run.stdout, html);
    assert.match(html, /badge-neutral">inconclusive/);
    assert.equal(html.includes('badge-fail">'), false);
  } finally {
    await fixture.close();
  }
});

// `--out` and `--reporter` are two terminals for the same artifact for every
// other reporting command (`eval run`, `eval gate`) — `eval compare` must not
// be the one place `--out` always writes raw JSON regardless of `--reporter`.
test("eval compare prints the compare side's decision summary to stderr", async () => {
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "compare",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.match(run.stderr, /Decision summary:/);
    // Read from the RUN DETAIL, not from the compare wire's run side. The
    // compare projection reports 48/80 for this run and carries no `status` or
    // `verdictSummary` at all, so a summary assembled from it would both quote
    // the wrong population and label a policy-v2 run "legacy". The detail's own
    // (much smaller) counts are the proof of which source was read.
    assert.doesNotMatch(run.stderr, /\/80 iterations passed/);
    assert.match(
      run.stderr,
      /Decision summary: failed \(suite accuracy threshold\) — 1\/2 iterations passed/
    );
    // One parseable document on stdout, as every `--format human` command
    // promises.
    assert.equal(run.stdout.includes("Decision summary:"), false);
  } finally {
    await fixture.close();
  }
});

test("eval compare --format json carries the compare side's decision summary", async () => {
  // The gate verdict without the run's verdict is half an answer, and JSON was
  // the half that never got the other one: the summary was built, handed to the
  // human block on stderr and to the reporter artifact, and dropped on the
  // floor for the one consumer that cannot ask a follow-up question.
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "compare",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    const document = JSON.parse(run.stdout.trim());
    assert.ok(document.compare, "the gate report still leads the document");
    assert.equal(Object.hasOwn(document, "environmentSummary"), false);
    assert.equal(typeof document.exitCode, "number");
    assert.ok(document.decisionSummary, "expected a decisionSummary beside it");
    assert.equal(
      document.decisionSummary.schemaVersion,
      EVAL_RUN_DECISION_SUMMARY_SCHEMA_VERSION
    );
    // THE COMPARE SIDE, never the baseline: the baseline's failures are a
    // different run's diagnostics and would read here as this run's.
    assert.equal(document.decisionSummary.runId, "run-1");
    assert.doesNotThrow(() =>
      evalRunDecisionSummarySchema.parse(document.decisionSummary)
    );
    // Still exactly one document, and the human prose still only on stderr.
    assert.equal(run.stdout.trimEnd().split("\n").length, 1);
    assert.equal(run.stdout.includes("Decision summary:"), false);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval compare emits the preview summary without changing the CI decision", async () => {
  const environmentSummary = {
    client: "same",
    model: "changed",
    serverVersions: "unknown",
    skillPins: "same",
    accounts: "redacted",
  } satisfies PlatformRunCompare["environmentSummary"];
  const released = await startEvalFixture({});
  const preview = await startEvalFixture({ compare: { environmentSummary } });
  const compare = (baseUrl: string) =>
    captureProcessOutput(() =>
      main(
        [
          ...evalArgv(baseUrl, "compare", "--project", "proj-alpha", "--run", "run-1", "--gate-regressions"),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
  try {
    const oldOutput = JSON.parse((await compare(released.baseUrl)).stdout);
    const oldExitCode = process.exitCode;
    const newOutput = JSON.parse((await compare(preview.baseUrl)).stdout);
    assert.equal(process.exitCode, oldExitCode);
    assert.equal(newOutput.exitCode, 1);
    assert.deepEqual(newOutput, { ...oldOutput, environmentSummary });
  } finally {
    process.exitCode = 0;
    await Promise.all([released.close(), preview.close()]);
  }
});

test("eval compare --reporter html --out writes the reporter-selected format to the file", async () => {
  const fixture = await startEvalFixture({ compare: { notFound: true } });
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-compare-")
  );
  const htmlPath = path.join(directory, "report.html");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "compare",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--reporter",
          "html",
          "--out",
          htmlPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const html = await readFile(htmlPath, "utf8");

    // Incomplete (no baseline), not a regression: exit code says so, and the
    // rendered verdict must agree — neutral, never the red a real failure
    // gets, even though `passed` is false either way.
    assert.match(html, /^<!doctype html>/i);
    assert.equal(/<script/i.test(html), false);
    assert.match(run.stdout, /^<!doctype html>/i);
    assert.equal(run.stdout, html);
    assert.match(html, /badge-neutral">inconclusive/);
    assert.equal(html.includes('badge-fail">'), false);
  } finally {
    await fixture.close();
  }
});

// ── eval gate --baseline ────────────────────────────────────────────────────

/** A 40-hex commit SHA, the shape CI hands `--baseline-sha`. */
const SHA_BASELINE = "9f1a2b3c4d5e6f70819293a4b5c6d7e8f9a0b1c2";

test("eval gate REDIRECTS a SHA-shaped --baseline to --baseline-sha", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline",
          "a".repeat(40)
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    // SHA baselines ARE supported now — under their own flag. The shape check
    // survives as a redirect so a caller who pastes a commit SHA into the
    // run-id flag is told which flag to use, instead of sending a doomed run
    // lookup that comes back as `incomplete` (exit 3) and reads as "no
    // baseline exists".
    assert.match(run.stderr, /--baseline-sha/);
    // A usage error caught before parsing must never spend a request.
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate rejects a blank --baseline, e.g. an unset CI variable interpolated into the flag", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline",
          ""
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /must not be blank/);
    // A usage error caught before parsing must never spend a request, and
    // MUST NOT silently fall through to a threshold-only, exit-0 gate.
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate rejects using the gated run as its own baseline", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline",
          "run-1"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /cannot be its own baseline/);
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate rejects a comparative tuning flag without --baseline", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-sample-size",
          "10"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /pass --baseline/);
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline exits 3 when no baseline resolves", async () => {
  const fixture = await startEvalFixture({ compare: { notFound: true } });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--wait",
            "--baseline",
            "run-baseline"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.gate.outcome, "incomplete");
    assert.match(
      payload.gate.verdicts
        .map((v: { message: string }) => v.message)
        .join("; "),
      /no baseline to compare against/
    );
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline exits 3 when the BASELINE's import evidence cannot gate", async () => {
  // The same oracle-pinned 56/70 -> 48/80 regression as the test below, which
  // on its own is exit 1. Here the BASELINE is the run whose imported cases
  // carry no usable decision — so there is no trustworthy "before" to measure
  // against, and a confident regression verdict would rest on it.
  const fixture = await startEvalFixture({
    baselineImportEligibility: {
      status: "incomplete",
      gateable: false,
      importedCaseCount: 2,
      claimedExactCaseIds: [],
      approvedApproximationCaseIds: [],
      approvedApproximationReceipts: [],
      issues: [{ code: "APPROXIMATION_NOT_APPROVED", testCaseId: "tc_1" }],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--wait",
            "--baseline",
            "run-baseline"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    // 3, not 1: incomplete evidence is not a measured regression, and exit 1
    // would report a verdict this comparison is not entitled to produce.
    assert.equal(run.result.exitCode, 3, run.stdout + run.stderr);
    const body = JSON.parse(run.stdout) as {
      gate: { outcome: string; verdicts: Array<{ gate: string }> };
    };
    assert.equal(body.gate.outcome, "incomplete");
    assert.equal(body.gate.verdicts[0]?.gate, "baseline");
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline exits 1 on a statistically significant regression", async () => {
  // `run-1` passes its own (absent) threshold trivially; the baseline's
  // 56/70 -> 48/80 is the oracle-pinned regression from `eval-compare-exit-
  // code.test.ts`, so the merged exit code comes ENTIRELY from the
  // comparative half.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--wait",
            "--baseline",
            "run-baseline"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.gate.outcome, "failed");
    const regression = payload.gate.verdicts.find(
      (v: { gate: string }) => v.gate === "passRateRegression"
    );
    assert.equal(regression?.status, "failed");
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline still evaluates the comparison when the run's own iterations fail to fetch", async () => {
  // `--out` forces the iteration fetch for `run-1` itself (needed for the
  // report), and that fetch fails. `/compare` is a SEPARATE request that
  // does not depend on those iterations — the regression it finds must still
  // reach exit 1, not be silently downgraded to exit 3 by an unrelated fetch
  // hiccup on the other half of the report.
  const fixture = await startEvalFixture({ runOneIterationFetchError: true });
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-baseline-fetch-error-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--baseline",
          "run-baseline",
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1, run.stderr);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const gateCase = report.cases.find((c: { id: string }) => c.id === "gate");
    const gates = gateCase.details.verdicts.map(
      (v: { gate: string }) => v.gate
    );
    // Both survive: the local fetch failure AND the real regression.
    assert.ok(gates.includes("fetch"));
    assert.ok(gates.includes("passRateRegression"));
    const regression = gateCase.details.verdicts.find(
      (v: { gate: string }) => v.gate === "passRateRegression"
    );
    assert.equal(regression.status, "failed");
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline: a threshold miss and a baseline regression fold into one report", async () => {
  const fixture = await startEvalFixture({ runOneResult: "failed" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--wait",
            "--min-pass-rate-percent",
            "100",
            "--baseline",
            "run-baseline"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1);
    const payload = JSON.parse(run.stdout);
    const gates = payload.gate.verdicts.map((v: { gate: string }) => v.gate);
    // Both families' verdicts survive the merge — neither buries the other.
    assert.ok(gates.includes("minimumPassRate"));
    assert.ok(gates.includes("passRateRegression"));
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline-sha resolves a SHA end to end and gates on it", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline-sha",
          SHA_BASELINE
        ),
        { telemetry: telemetryDisabled }
      )
    );
    // The SHA resolved to a real run and the regression gate ran on it: a
    // verdict, not a comparability excuse.
    assert.equal(run.result.exitCode, 1);
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline-sha records the SHA AND the run it resolved to", async () => {
  const fixture = await startEvalFixture();
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-sha-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline-sha",
          `  ${SHA_BASELINE}  `,
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const provenance = report.metadata.baselineComparison;
    // The pin says a gate records baseline run id / source SHA. BOTH: the SHA
    // is what CI asked for, the run id is what the verdict was computed
    // against, and an archived report needs to answer either question.
    assert.equal(provenance.requestedBaselineKind, "commitSha");
    // Trimmed — the padded flag value never reached the wire.
    assert.equal(provenance.requestedBaselineCommitSha, SHA_BASELINE);
    assert.equal(provenance.resolvedBaselineCommitSha, SHA_BASELINE);
    assert.equal(provenance.baseRunId, "run-resolved-from-sha");
    // Nothing ambiguous was reported, so the match is recorded as unique —
    // and no count is invented to say so.
    assert.equal(provenance.baselineMatchUnique, true);
    assert.equal(provenance.baselineMatchCount, undefined);
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline-sha surfaces an AMBIGUOUS match in the report", async () => {
  const fixture = await startEvalFixture({ compare: { matchCount: 4 } });
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-sha-ambiguous-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline-sha",
          SHA_BASELINE,
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const provenance = report.metadata.baselineComparison;
    assert.equal(provenance.baselineMatchCount, 4);
    assert.equal(provenance.baselineMatchUnique, false);
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline-sha: a TRUNCATED count of 1 is not recorded as unique", async () => {
  // The case the flag exists for: a floor of 1 is not a proof of 1. Recording
  // it as an established unique match would be a false claim, and a
  // regression verdict rests on exactly that claim.
  const fixture = await startEvalFixture({
    compare: { matchCount: 1, matchCountTruncated: true },
  });
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-sha-truncated-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline-sha",
          SHA_BASELINE,
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const provenance = report.metadata.baselineComparison;
    assert.equal(provenance.baselineMatchCount, 1);
    // The flag travels WITH the count. Rendering the 1 alone would assert a
    // uniqueness nobody checked.
    assert.equal(provenance.baselineMatchCountTruncated, true);
    assert.equal(provenance.baselineMatchUnique, false);
  } finally {
    await fixture.close();
  }
});

test("eval gate: an UNRESOLVABLE --baseline-sha exits 3, never 1", async () => {
  // "We looked and established nothing" must stay distinct from "the evals
  // regressed". A mistyped SHA that exited 1 would fail a build for a
  // regression nobody observed.
  const fixture = await startEvalFixture({ compare: { notFound: true } });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline-sha",
          SHA_BASELINE
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3);
    assert.notEqual(run.result.exitCode, 1);
  } finally {
    await fixture.close();
  }
});

test("eval gate rejects --baseline and --baseline-sha together, before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--baseline",
          "run-baseline",
          "--baseline-sha",
          SHA_BASELINE
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /mutually exclusive/);
    // A usage error caught before parsing must never spend a request.
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval compare rejects --base-run and --base-sha together", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "compare",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--base-run",
          "run-baseline",
          "--base-sha",
          SHA_BASELINE
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /mutually exclusive/);
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline writes provenance into the JSON report, notRecorded included", async () => {
  const fixture = await startEvalFixture();
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-baseline-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--baseline",
          "run-baseline",
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const provenance = report.metadata.baselineComparison;
    assert.equal(provenance.requestedBaselineKind, "run");
    assert.equal(provenance.requestedBaselineRunId, "run-baseline");
    assert.equal(provenance.baseRunId, "run-baseline");
    assert.equal(provenance.compareRunId, "run-1");
    assert.equal(provenance.compatibility.caseSetChanged, false);
    // The pin names "comparable case ids" explicitly — not just the boolean.
    assert.deepEqual(provenance.compatibility.comparableCaseIds, ["ck_a"]);
    assert.deepEqual(provenance.compatibility.incompatibleCases, []);
    // Dimensions the pinned contract requires but the `/compare` wire does not
    // carry yet must be explicit, never silently dropped.
    assert.equal(provenance.notRecorded.modelProvider, "notRecorded");
    assert.equal(provenance.notRecorded.hostHarness, "notRecorded");
    assert.equal(
      provenance.notRecorded.serverEnvironmentIdentity,
      "notRecorded"
    );
    // The same provenance rides on the "gate" case row, so `--reporter
    // junit-xml` (which has no metadata section) still carries it.
    const gateCase = report.cases.find((c: { id: string }) => c.id === "gate");
    assert.equal(
      gateCase.details.baseline.notRecorded.modelProvider,
      "notRecorded"
    );
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline sends the TRIMMED value on the wire, not the padded one", async () => {
  // Validation checks the trimmed value; if the raw one were forwarded
  // instead, `baseRunId` on the wire (and so the provenance echoed back)
  // would still carry the padding — observable proof of the bug even though
  // this fixture's mock backend does not itself reject an unknown run id.
  const fixture = await startEvalFixture();
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "mcpjam-eval-gate-baseline-trim-")
  );
  const reportPath = path.join(directory, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--baseline",
          "  run-baseline  ",
          "--reporter",
          "json-summary",
          "--out",
          reportPath
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const provenance = report.metadata.baselineComparison;
    assert.equal(provenance.requestedBaselineKind, "run");
    assert.equal(provenance.requestedBaselineRunId, "run-baseline");
    assert.equal(provenance.baseRunId, "run-baseline");
  } finally {
    await fixture.close();
  }
});

test("eval gate --baseline exits 3 when the case set changed, not 1", async () => {
  // Same regressed pass-rate numbers as the exit-1 test above, but the case
  // set churned — the population rule makes the whole-run rate incomparable,
  // and that must never read as a regression.
  const fixture = await startEvalFixture({ compare: { caseSetChanged: true } });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "gate",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--wait",
            "--baseline",
            "run-baseline"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.gate.outcome, "incomplete");
    const regression = payload.gate.verdicts.find(
      (v: { gate: string }) => v.gate === "passRateRegression"
    );
    assert.equal(regression?.status, "non_gateable");
  } finally {
    await fixture.close();
  }
});

test("eval judge POSTs the per-run override and echoes the pending receipt", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "judge",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--force",
            "--enable",
            "--judge-model",
            "openai/gpt-5",
            "--judge-threshold",
            "0.8"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.createBodies.at(-1), {
      force: true,
      enable: true,
      model: "openai/gpt-5",
      threshold: 0.8,
    });
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.judge.status, "pending");
  } finally {
    await fixture.close();
  }
});

test("eval judge sends an empty body when no override was asked for", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "judge",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    // An empty body means "grade with the suite's config" — sending
    // `enable: false` or a null model would state something the caller did not.
    assert.deepEqual(fixture.createBodies.at(-1), {});
  } finally {
    await fixture.close();
  }
});

test("eval judge rejects an out-of-range --judge-threshold before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "judge",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--judge-threshold",
          "1.5"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(
      run.stderr,
      /--judge-threshold must be a number between 0 and 1/
    );
    // It SPENDS — a bad flag must not reach the wire.
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval judge rejects a blank --judge-threshold before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    for (const value of ["", "   "]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "judge",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--judge-threshold",
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.notEqual(
        run.result.exitCode,
        0,
        `accepted ${JSON.stringify(value)}`
      );
      assert.match(
        run.stderr,
        /--judge-threshold must be a number between 0 and 1/
      );
    }
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval judge rejects a blank --judge-model before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "judge",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--judge-model",
          "   "
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2, run.stderr);
    assert.match(run.stderr, /Invalid input:.*model/);
    assert.equal(fixture.createBodies.length, 0);
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval iterations rejects a bad --limit before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    for (const value of ["abc", "0", "201", "-1"]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "iterations",
            "--project",
            "proj-alpha",
            "--run",
            "run-1",
            "--limit",
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(
        run.result.exitCode,
        2,
        `accepted --limit ${JSON.stringify(value)}: ${run.stderr}`
      );
      assert.match(run.stderr, /Invalid input:.*limit/);
    }
    assert.equal(fixture.authHeaders.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval status summarizes the judges that graded, and stays silent about the rest", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const lines = run.stdout.trimEnd().split("\n");
    assert.equal(
      lines.at(-2),
      "Judge goal completion: 1/2 passed at threshold 0.7 — openai/gpt-5.4-mini"
    );
    // groundedness was never requested, so it gets no SUMMARY line — listing
    // it would turn a status read into a catalog of judges the platform could
    // have run. (It is still in the JSON payload above, which is the point:
    // the envelope is complete, the summary is only what happened.)
    assert.ok(!run.stdout.includes("Judge groundedness"));
    // The View link stays the closing line.
    assert.match(lines.at(-1) ?? "", /^View: /);
  } finally {
    await fixture.close();
  }
});

// Fake values only. `srv-gone` is not among the project's servers, so its
// line names the server by id.
const RUN_ACCOUNTS = [
  {
    serverId: "srv-ready",
    accountId: "conn-1",
    name: "test-automation-1",
    kind: "personal",
    tokenUploaded: true,
    tokenStoredAt: 1763372820000,
    identity: {
      source: "profile",
      name: "Test Automation",
      email: "test-automation-1@example.com",
      emailSource: "profile",
    },
  },
  { serverId: "srv-gone", name: "QA bot", kind: "project" },
];

test("eval status names the account each server used", async () => {
  const fixture = await startEvalFixture({ runAccounts: RUN_ACCOUNTS });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const lines = run.stdout.trimEnd().split("\n");
    // After the payload, before the judge summary and the closing View link.
    assert.deepEqual(lines.slice(-4, -2), [
      "Account on Ready Server: test-automation-1 (personal, test-automation-1@example.com)",
      "Account on srv-gone: QA bot (project)",
    ]);
    assert.match(lines.at(-2) ?? "", /^Judge goal completion: /);
    assert.ok(fixture.requests.includes("/api/v1/projects/proj-alpha/servers"));
  } finally {
    await fixture.close();
  }
});

test("eval status --format json carries the accounts and no account lines", async () => {
  const fixture = await startEvalFixture({ runAccounts: RUN_ACCOUNTS });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "status",
            "--project",
            "proj-alpha",
            "--run",
            "run-1"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    // One document, so a pipeline can parse stdout whole.
    const body = JSON.parse(run.stdout);
    assert.deepEqual(body.run.accounts, RUN_ACCOUNTS);
    assert.ok(!run.stdout.includes("Account on"));
    // No server-name read for output nobody reads as prose.
    assert.ok(!fixture.requests.includes("/api/v1/projects/proj-alpha/servers"));
  } finally {
    await fixture.close();
  }
});

test("eval run --wait names the account each server used", async () => {
  const fixture = await startEvalFixture({ runAccounts: RUN_ACCOUNTS });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait"
          ),
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0, run.stderr);
    const lines = run.stdout.split("\n");
    assert.ok(
      lines.includes(
        "Account on Ready Server: test-automation-1 (personal, test-automation-1@example.com)"
      ),
      run.stdout
    );
    assert.ok(lines.includes("Account on srv-gone: QA bot (project)"));
  } finally {
    await fixture.close();
  }
});

test("eval update --min-iterations off sends an explicit null", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--min-iterations",
            "off"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { minimumIterations?: number | null };
    };
    // NOT undefined: `undefined` means "leave alone" the whole way down, so a
    // dropped null would make "off" a no-op that still reports success.
    assert.ok("minimumIterations" in (patchBody.settings ?? {}));
    assert.equal(patchBody.settings?.minimumIterations, null);
  } finally {
    await fixture.close();
  }
});

test("eval update --min-iterations sends the number", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--min-iterations",
            "3"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { minimumIterations?: number | null };
    };
    assert.equal(patchBody.settings?.minimumIterations, 3);
  } finally {
    await fixture.close();
  }
});

test("eval update rejects an out-of-range --min-iterations before any write", async () => {
  const fixture = await startEvalFixture();
  try {
    for (const value of ["0", "11", "2.5"]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--min-iterations",
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.notEqual(run.result.exitCode, 0);
      assert.match(
        run.stderr,
        /--min-iterations must be a whole number from 1 to 10/
      );
    }
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update --pass-threshold sends the per-case fraction", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      settings: {
        policy: "v2",
        verdictPolicyVersion: 2,
        verdictPolicyDefaults: { repetitions: 1, passThreshold: 1 },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "update",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--pass-threshold",
          "0.9"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { passThreshold?: number; minimumAccuracy?: number };
    };
    assert.equal(patchBody.settings?.passThreshold, 0.9);
    // The suite-wide percent is NOT written alongside it. Sending both is what
    // the route refuses, and they are different criteria rather than two units
    // of one number.
    assert.equal(patchBody.settings?.minimumAccuracy, undefined);
  } finally {
    await fixture.close();
  }
});

test("eval update --iterations sends the per-case default count", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      settings: {
        policy: "v2",
        verdictPolicyVersion: 2,
        verdictPolicyDefaults: { repetitions: 1, passThreshold: 1 },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "update",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--iterations",
          "5"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0);
    const patchBody = fixture.createBodies.at(-1) as {
      settings?: { repetitions?: number; minimumIterations?: number | null };
    };
    assert.equal(patchBody.settings?.repetitions, 5);
    assert.equal(patchBody.settings?.minimumIterations, undefined);
  } finally {
    await fixture.close();
  }
});

test("eval update rejects a percent typed into --pass-threshold", async () => {
  // `--pass-threshold 90` would reach the wire as a 9000% per-case bar. The
  // route refuses it, but only after the request, and its error would name a
  // field the caller did spell correctly.
  const fixture = await startEvalFixture();
  try {
    for (const value of ["90", "-0.1", "1.5"]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--pass-threshold",
            value
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.notEqual(run.result.exitCode, 0);
      assert.match(
        run.stderr,
        /--pass-threshold must be a fraction from 0 to 1 \(0\.9, not 90\)/
      );
    }
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update refuses both criterion flags rather than preferring one", async () => {
  // A precedence rule here is invisible: a script that passes both because
  // somebody half-finished a migration keeps running, and the suite it edits is
  // decided by whichever of two DIFFERENT bars this happened to prefer, with
  // the other flag reported as accepted.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "update",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--min-accuracy",
          "90",
          "--pass-threshold",
          "0.9"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(
      run.stderr,
      /Use either --min-accuracy or --pass-threshold, not both/
    );
    // And the sentence says WHY, so a reader does not conclude the two are the
    // same number in different units.
    assert.match(run.stderr, /different criteria, not two units of one number/);
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update refuses both iteration flags rather than preferring one", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "update",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--min-iterations",
          "3",
          "--iterations",
          "5"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(
      run.stderr,
      /Use either --min-iterations or --iterations, not both/
    );
    // A floor RAISES a case's own count and a case's own count overrides a
    // default, so a case at 2 resolves to 3 under a floor of 3 and to 2 under a
    // default of 3.
    assert.match(run.stderr, /raises a case's own count/);
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval update --computer-image sends the selector, off sends null", async () => {
  const fixture = await startEvalFixture();
  try {
    const set = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--computer-image",
            "Playwright"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(set.result.exitCode, 0);
    let patchBody = fixture.createBodies.at(-1) as {
      environment?: Record<string, unknown>;
    };
    // The server resolves name-or-id; the CLI forwards the selector as typed
    // and does NOT restate servers, which is what preserves them.
    assert.deepEqual(patchBody.environment, {
      computerEnvironment: "Playwright",
    });

    const cleared = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--computer-image",
            "off"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(cleared.result.exitCode, 0);
    patchBody = fixture.createBodies.at(-1) as {
      environment?: Record<string, unknown>;
    };
    assert.deepEqual(patchBody.environment, { computerEnvironment: null });
  } finally {
    await fixture.close();
  }
});

/**
 * `cloud eval github` is the canonical subgroup; `cloud eval checks` is the
 * name it shipped under and still works.
 *
 * The rename is the whole point: `checks` under `cloud eval` already meant a
 * case's GRADING RULES — the suite's checks, the app's Checks section,
 * `create_eval_case`'s `checks` — while these two commands manage GITHUB
 * checks. One noun was covering two resources.
 */
test("eval github list is the same command as the deprecated eval checks list", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "github",
            "list",
            "--project",
            "proj-alpha"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.checks.available, true);
    assert.equal(payload.checks.items[0].repo, "acme/widgets");
    assert.deepEqual(payload.checks.connectable, [{ repo: "acme/widgets" }]);
  } finally {
    await fixture.close();
  }
});

test("eval github connect writes the same body as eval checks connect", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "github",
            "connect",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--repo",
            "acme/widgets",
            "--outage-policy",
            "fail-closed"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.createBodies.at(-1), {
      projectId: "proj-alpha",
      suiteId: "suite-1",
      repo: "acme/widgets",
      outagePolicy: "fail_closed",
    });
  } finally {
    await fixture.close();
  }
});

test("eval github connect refuses an unknown outage policy, same as its alias", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "github",
          "connect",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--repo",
          "acme/widgets",
          "--outage-policy",
          "fail-sideways"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /--outage-policy must be/);
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval checks list reports connected and connectable repositories", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "checks",
            "list",
            "--project",
            "proj-alpha"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.checks.available, true);
    assert.equal(payload.checks.items[0].repo, "acme/widgets");
    // An unchosen policy stays null rather than being reported as fail_open.
    assert.equal(payload.checks.items[0].outagePolicy, null);
    assert.deepEqual(payload.checks.connectable, [{ repo: "acme/widgets" }]);
  } finally {
    await fixture.close();
  }
});

test("eval checks connect maps the hyphenated policy onto the wire spelling", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "checks",
            "connect",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--repo",
            "acme/widgets",
            "--outage-policy",
            "fail-closed"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.createBodies.at(-1), {
      projectId: "proj-alpha",
      suiteId: "suite-1",
      repo: "acme/widgets",
      outagePolicy: "fail_closed",
    });
  } finally {
    await fixture.close();
  }
});

test("eval checks connect refuses an unknown outage policy before any write", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "checks",
          "connect",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--repo",
          "acme/widgets",
          "--outage-policy",
          "maybe"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--outage-policy must be/);
    // It reaches a shared repository — a bad flag must not get that far.
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval checks connect requires an outage policy at all", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "checks",
          "connect",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--repo",
          "acme/widgets"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.equal(fixture.createBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run refuses to guess a target when several are attached", async () => {
  // The whole point of the explicit-fan-out rule: guessing here is guessing
  // how much of the caller's money to spend, so the CLI exits non-zero with
  // the op's own message and starts nothing.
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /TARGET_REQUIRED/);
    // The message already enumerates the choices — the CLI does not
    // re-implement that list and cannot drift from it.
    assert.match(run.stderr, /Claude/);
    assert.match(run.stderr, /ChatGPT/);
    assert.equal(fixture.runBodies.length, 0);
    assert.equal(fixture.groupBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run --all-targets hits the grouped endpoint exactly once", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--all-targets"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    // ONE grouped launch, never N single ones: those would each be metered
    // separately and could not fit under the concurrency cap.
    assert.equal(fixture.groupBodies.length, 1);
    assert.equal(fixture.runBodies.length, 0);
    assert.deepEqual((fixture.groupBodies[0] as { targets: unknown }).targets, [
      { namedHostId: "host-claude" },
      { namedHostId: "host-chatgpt" },
    ]);

    // EXACTLY ONE JSON document, so a CI caller can parse stdout directly.
    const payload = JSON.parse(run.stdout) as {
      outcome: string;
      startedCount: number;
      runGroupId: string;
      runId: string;
      targets: unknown[];
    };
    assert.equal(payload.outcome, "started");
    assert.equal(payload.startedCount, 2);
    assert.equal(payload.runGroupId, "grp-1");
    // The deprecated top-level mirror survives for scripts reading `runId`.
    assert.equal(payload.runId, "run-group-1");
    assert.equal(payload.targets.length, 2);
  } finally {
    await fixture.close();
  }
});

test("eval run exits non-zero and names each failure on a partial fan-out", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": { code: "VALIDATION_ERROR", message: "no servers" },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // Exiting 0 would let a pipeline read "1 of 2 runs never started" as a
    // clean launch.
    assert.equal(run.result.exitCode, 1);
    assert.match(run.stdout, /Started 1\/2 runs \(group grp-1\)/);
    assert.match(run.stdout, /View: .*\/runs\/run-group-1/);
    assert.match(run.stderr, /Failed: ChatGPT — VALIDATION_ERROR: no servers/);
  } finally {
    await fixture.close();
  }
});

test("eval run --wait exits 6 and replays the group for its credit-refused target", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": {
        code: "FORBIDDEN",
        message: "Out of credits.",
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/billing",
        },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--idempotency-key",
          "k1",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    // The launch was partial (4 alone), but the failure is one a person can
    // clear, so the block wins.
    assert.equal(run.result.exitCode, 6);
    assert.match(
      run.stdout,
      /Recovery: Buy credits to keep going: https:\/\/app\.mcpjam\.com\/billing\n/
    );
    assert.match(
      run.stdout,
      /Resume: mcpjam cloud eval run --suite suite-1 --project proj-alpha --client host-claude --client host-chatgpt --wait --idempotency-key k1 --resume\n/
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait --reporter prints a credit stop's resume on stderr", async () => {
  const fixture = await startEvalFixture({
    runCaseStatus: "failed",
    runCaseResult: "failed",
    runCaseCreditRecovery: {
      version: 1,
      reason: "allowance_exhausted",
      action: "buy_credits",
      actor: "caller",
      url: "https://app.mcpjam.com/billing",
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--reporter",
          "json-summary"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 6, run.stderr);
    assert.equal(JSON.parse(run.stdout).kind, "eval-run");
    assert.match(
      run.stderr,
      /Recovery: Buy credits to keep going: https:\/\/app\.mcpjam\.com\/billing\n/
    );
    assert.match(
      run.stderr,
      /Resume: mcpjam cloud eval run --suite suite-1 --project proj-alpha --wait --reporter json-summary --idempotency-key resume:run-case --resume --resume-from run-case\n/
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

for (const reporter of ["json-summary", "junit-xml"] as const) {
  test(`eval run --wait --reporter ${reporter} keeps a non-resumable credit stop`, async () => {
    const fixture = await startEvalFixture({
      runCaseStatus: "failed",
      runCaseResult: "failed",
      runCaseCreditRecovery: {
        version: 1,
        reason: "allowance_exhausted",
        action: "buy_credits",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
      },
      runCaseResumeRefusal: { reason: "RESUME_SOURCE_TOO_LARGE" },
    });
    try {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait",
            "--reporter",
            reporter
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 6, run.stderr);
      assert.match(
        run.stderr,
        /Recovery: Buy credits to keep going: .*\/billing/
      );
      assert.match(run.stderr, /Can't resume run run-case: .*smaller run/);
      assert.doesNotMatch(run.stderr, /Resume:/);
      assert.doesNotMatch(run.stdout, /Recovery: Buy credits|Can't resume run/);
      if (reporter === "json-summary") {
        const report = JSON.parse(run.stdout);
        assert.equal(report.kind, "eval-run");
        const [block] = report.metadata.creditBlocks;
        assert.equal(block.creditRecovery.action, "buy_credits");
        assert.equal(block.resumeWithheld.reason, "RESUME_SOURCE_TOO_LARGE");
        assert.equal(block.resumeCommand, undefined);
        assert.equal(block.resumeArgv, undefined);
      } else {
        assert.match(run.stdout, /^<\?xml[\s\S]*<\/testsuites>\s*$/);
      }
    } finally {
      process.exitCode = 0;
      await fixture.close();
    }
  });
}

test("eval run --resume refused again drops the per-target resume call too", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": {
        code: "FORBIDDEN",
        message: "Out of credits.",
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/billing",
        },
      },
    },
  });
  const launch = (...extra: string[]) =>
    captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--client",
          "host-claude",
          "--client",
          "host-chatgpt",
          "--idempotency-key",
          "k1",
          ...extra,
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
  type Payload = {
    targets: Array<{ status: string; resume?: unknown }>;
    creditBlocks: Array<{ stillBlocked?: true; resumeCommand?: string }>;
  };
  const refusedTarget = (payload: Payload) =>
    payload.targets.find((target) => target.status === "failed")!;
  try {
    const first = await launch();
    assert.equal(first.result.exitCode, 6, first.stderr);
    assert.ok(refusedTarget(JSON.parse(first.stdout) as Payload).resume);

    const again = await launch("--resume");
    assert.equal(again.result.exitCode, 6, again.stderr);
    const payload = JSON.parse(again.stdout) as Payload;
    assert.equal(payload.creditBlocks[0]!.stillBlocked, true);
    assert.equal(payload.creditBlocks[0]!.resumeCommand, undefined);
    assert.equal(refusedTarget(payload).resume, undefined);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait offers no resume when nothing is left to run", async () => {
  // Every unfinished case was deleted: the backend's selection is empty and
  // it would refuse the resume with RESUME_NOTHING_TO_RESUME, as `eval status`
  // already knows.
  const fixture = await startEvalFixture({
    runCaseStatus: "failed",
    runCaseResult: "failed",
    runCaseCreditRecovery: {
      version: 1,
      reason: "allowance_exhausted",
      action: "buy_credits",
      actor: "caller",
      url: "https://app.mcpjam.com/billing",
    },
    runCaseResumeSelection: { caseIds: [], totalCaseCount: 1 },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 6, run.stderr);
    assert.match(run.stdout, /No unfinished cases are left to resume/);
    assert.match(
      run.stdout,
      /Recovery: Buy credits to keep going: https:\/\/app\.mcpjam\.com\/billing\n/
    );
    assert.doesNotMatch(run.stdout, /Resume:/);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --suite refused for credits prints the key the SDK minted", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "FORBIDDEN",
      message: "Out of credits.",
      status: 403,
      details: {
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/billing",
        },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 6, run.stderr);
    const document = JSON.parse(run.stdout) as {
      error: { code: string; details?: { recovery?: unknown } };
      resumeCommand: string;
      resumeArgv: string[];
    };
    // The structured error keeps its details (and any request id in them).
    assert.equal(document.error.code, "FORBIDDEN");
    assert.ok(document.error.details?.recovery, run.stdout);
    // Without the minted key, two pastes of the command would start two runs.
    const [flag, key, resume] = document.resumeArgv.slice(-3);
    assert.equal(flag, "--idempotency-key");
    assert.match(String(key), /^[0-9a-f-]{36}$/);
    assert.equal(resume, "--resume");
    assert.ok(
      document.resumeCommand.endsWith(`--idempotency-key ${key} --resume`),
      document.resumeCommand
    );
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --all-targets refused on a bare suite does not replay onto later attachments", async () => {
  const refusal = {
    code: "FORBIDDEN",
    message: "Out of credits.",
    status: 403,
    details: {
      recovery: {
        version: 1,
        reason: "allowance_exhausted",
        action: "upgrade_plan",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
      },
    },
  };
  const bare = await startEvalFixture({ singleRunLaunchError: refusal });
  let resumeArgv: string[];
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          bare.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 6, run.stderr);
    resumeArgv = (JSON.parse(run.stdout) as { resumeArgv: string[] })
      .resumeArgv;
    assert.ok(
      resumeArgv.includes("--require-no-attachments"),
      resumeArgv.join(" ")
    );
    assert.ok(!resumeArgv.includes("--all-targets"), resumeArgv.join(" "));
  } finally {
    process.exitCode = 0;
    await bare.close();
  }

  // Two environments attached before the user runs the printed command.
  const attached = await startEvalFixture({
    suiteDetail: { environmentIds: ["env-stg", "env-prod"] },
  });
  try {
    const replay = await captureProcessOutput(() =>
      main(evalArgv(attached.baseUrl, ...resumeArgv.slice(3)), {
        telemetry: telemetryDisabled,
      })
    );
    assert.notEqual(replay.result.exitCode, 0);
    assert.match(replay.stderr, /has an environment or client attached now/);
    assert.equal(attached.runBodies.length, 0);
    assert.equal(attached.groupBodies.length, 0);
  } finally {
    process.exitCode = 0;
    await attached.close();
  }
});

test("eval run --resume-from refuses --case before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--case",
          "case-1",
          "--resume-from",
          "run-original"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /--resume-from cannot be combined with --case/);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --resume-from refuses several targets before any request", async () => {
  const fixture = await startEvalFixture();
  try {
    for (const selectors of [
      ["--environment", "env-a", "--environment", "env-b"],
      ["--environment", "env-a", "--client", "host-claude"],
      ["--all-targets"],
    ]) {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            ...selectors,
            "--resume-from",
            "run-original"
          ),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 2, selectors.join(" "));
      assert.match(run.stderr, /--resume-from cannot be combined with/);
    }
    assert.equal(fixture.runBodies.length, 0);
    assert.equal(fixture.groupBodies.length, 0);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --resume --wait does not report a replayed target's earlier stop", async () => {
  // The replay returns the target that had started as its earlier run, which
  // still carries the first launch's credit stop. The first launch reported
  // that stop; the resume must not call itself still blocked over it.
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupRunOverrides: {
      "run-group-1": {
        status: "failed",
        result: null,
        deduped: true,
        creditRecovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/billing",
        },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--client",
          "host-claude",
          "--client",
          "host-chatgpt",
          "--wait",
          "--idempotency-key",
          "k1",
          "--resume",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.doesNotMatch(run.stdout + run.stderr, /Still blocked/);
    // The earlier run has no verdict (5); it is not a new block (6).
    assert.equal(run.result.exitCode, 5, run.stdout + run.stderr);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --resume-from refused for credits is still blocked and starts nothing", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "FORBIDDEN",
      message: "Out of credits.",
      status: 403,
      details: {
        recovery: {
          version: 1,
          reason: "allowance_exhausted",
          action: "buy_credits",
          actor: "caller",
          url: "https://app.mcpjam.com/billing",
        },
      },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--idempotency-key",
          "launch-1",
          "--resume-from",
          "run-original",
          "--format",
          "human"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 6, run.stderr);
    assert.match(
      run.stderr,
      /Still blocked: Buy credits to keep going: https:\/\/app\.mcpjam\.com\/billing\n/
    );
    assert.doesNotMatch(run.stderr, /Resume:/);

    const launch = async (...flags: string[]) => {
      const json = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            ...flags,
            "--format",
            "json"
          ),
          { telemetry: telemetryDisabled }
        )
      );
      return JSON.parse(json.stdout) as {
        stillBlocked?: true;
        error: { details: { resume?: unknown; recovery?: unknown } };
      };
    };
    assert.ok((await launch()).error.details.resume);
    const again = await launch("--resume");
    assert.equal(again.stillBlocked, true);
    assert.ok(again.error.details.recovery);
    assert.equal(again.error.details.resume, undefined);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run maps every knob flag onto the request body", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--iterations",
            "3",
            "--case",
            "echo works",
            "--exclude-skills",
            "--notes",
            "nightly",
            "--min-pass-rate",
            "80",
            "--match-options",
            '{"toolCallOrder":"exact"}',
            "--idempotency-key",
            "key-1",
            "--mode",
            "frozen"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      iterationOverride: 3,
      caseIds: ["case-1"],
      matchOptionsOverride: { toolCallOrder: "exact" },
      skillsOverride: "exclude",
      notes: "nightly",
      passCriteria: { minimumPassRate: 80 },
      idempotencyKey: "key-1",
      mode: "frozen",
    });
  } finally {
    await fixture.close();
  }
});

test("eval run rejects malformed --match-options with a usage error", async () => {
  // The op's schema would reject the parsed value with a field-level message,
  // which is unhelpful when the real problem is a missing quote in the shell.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--match-options",
          "{not json"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--match-options must be valid JSON/);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run --host resolves an attached host by name", async () => {
  // The mis-attribution fix from the caller's side: without a host the run
  // used to execute under the suite's default config and report the wrong one.
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--host",
            "Claude"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      namedHostId: "host-claude",
    });
    // ONE host is a single run, not a group.
    assert.equal(fixture.groupBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

/**
 * `--client` is the canonical spelling under `cloud eval`; `--host` is the
 * alias it replaced. Both reach the same wire field, and both at once is a
 * refusal rather than a precedence rule — a script that passes two possibly
 * different clients must not silently PAY for whichever one wins.
 */
test("eval run --client resolves an attached client by name", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--client",
            "Claude"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      namedHostId: "host-claude",
    });
    assert.equal(fixture.groupBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run refuses --client and --host together", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: { hosts: [{ id: "host-claude", name: "Claude" }] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--client",
          "Claude",
          "--host",
          "ChatGPT"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
    assert.match(run.stderr, /--client or its deprecated --host alias/);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

/**
 * The `--host` collision, converted from a dead end into an instruction.
 *
 * `mcpjam tools --host claude` takes a host-compat CATALOG id; `cloud eval run
 * --host` takes a SAVED PROJECT ROW. A reader who came from the compatibility
 * docs and typed the first here used to get a bare not-found naming neither
 * fact.
 */
test("eval run names --client when --host is given a host-compat catalog id", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: { hosts: [{ id: "host-1", name: "My Client" }] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--host",
          "claude"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /host-compat catalog id/);
    assert.match(run.stderr, /--client/);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run does not blame the client for an unrelated not-found", async () => {
  // The hint answers "your --host is a catalog id, not a saved client". A
  // MISSING SUITE is a different failure, and a run resolves the suite before
  // it ever looks at the client — so wrapping the whole operation would tell
  // someone their mistyped suite name is a host-compat catalog id.
  const fixture = await startEvalFixture({
    suiteDetail: { hosts: [{ id: "host-1", name: "claude" }] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "no-such-suite",
          "--host",
          "claude"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.doesNotMatch(run.stderr, /host-compat catalog id/);
  } finally {
    await fixture.close();
  }
});

test("eval run leaves an ordinary not-found alone", async () => {
  // The hint fires ONLY for a catalog id. A plain typo still gets the
  // resolver's own message, with no advice that does not apply to it.
  const fixture = await startEvalFixture({
    suiteDetail: { hosts: [{ id: "host-1", name: "My Client" }] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--client",
          "My Cleint"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.doesNotMatch(run.stderr, /host-compat catalog id/);
  } finally {
    await fixture.close();
  }
});

test("eval run --host with two values fans out through the group endpoint", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--host",
            "Claude",
            "ChatGPT"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.equal(fixture.groupBodies.length, 1);
    assert.deepEqual((fixture.groupBodies[0] as { targets: unknown }).targets, [
      { namedHostId: "host-claude" },
      { namedHostId: "host-chatgpt" },
    ]);
  } finally {
    await fixture.close();
  }
});

test("eval cases run forwards --host, --iterations and --idempotency-key", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: { hosts: [{ id: "host-claude", name: "Claude" }] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "cases",
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--case",
            "echo works",
            "--host",
            "Claude",
            "--iterations",
            "2",
            "--idempotency-key",
            "key-2"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      caseIds: ["case-1"],
      namedHostId: "host-claude",
      iterationOverride: 2,
      idempotencyKey: "key-2",
    });
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-* mints ephemerally and does not attach", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-computer",
            "default",
            "--compose-model",
            "anthropic/claude-haiku-4.5"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.composeBodies.at(-1), {
      hostId: "host-claude",
      serverAttachmentId: "group-pinned",
      sandboxImageId: "img-default",
      modelId: "anthropic/claude-haiku-4.5",
    });
    assert.equal(fixture.attachBodies.length, 0);
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      environmentId: "env-adhoc-anthropic-claude-haiku-4-5",
      ephemeralEnvironment: true,
    });
    const payload = JSON.parse(run.stdout) as {
      composed: { environment: { created: boolean }; attachment: unknown };
    };
    assert.equal(payload.composed.environment.created, true);
    assert.deepEqual(payload.composed.attachment, { attached: false });
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-secret grants a credential to the composed cell", async () => {
  // The gap this closes: a composed stack had no secrets axis at all, so a
  // harness run that needed a token could only be launched from a NAMED
  // environment. The flag has to survive three hops that each drop unknown
  // keys — the CLI's compose object, the op's zod schema, and the compose
  // resolver — so the assertion is on the ensure-adhoc BODY, not on exit 0.
  const fixture = await startEvalFixture({ environmentSecretGrants: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-secret",
            "secret-vercel-token"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.composeBodies.at(-1), {
      hostId: "host-claude",
      serverAttachmentId: "group-pinned",
      secretSelection: {
        mode: "explicit",
        secretIds: ["secret-vercel-token"],
      },
    });
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-secret still needs --compose-client", async () => {
  // Same rule as every other refinement: the client is what makes it a
  // composed run, so a lone credential flag is a usage error rather than a
  // silently ignored one.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-secret",
          "secret-vercel-token"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--compose-\* flags need --compose-client/);
    assert.equal(fixture.composeBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

/**
 * Composed launches check secret-grant support using the same capability
 * response they already read for model overrides.
 *
 * The failure it replaces is the worst kind: the backend's rejection of an
 * unknown `secretSelection` is a bare argument-validator error, NOT a
 * `ConvexError` with a code and a remedy, so the v1 write translator cannot
 * classify it and answers its terminal 500. The user gets `INTERNAL_ERROR`
 * for a client-version skew, and the on-call gets paged for it.
 *
 * The refusal lives in the SDK's compose policy rather than in these two
 * commands, so the CLI, the remote MCP surface and the in-app agent all get
 * it — the same placement the model-override refusal already has.
 */
test("eval run --compose-secret refuses a deployment that cannot grant", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-host",
          "Claude Code",
          "--compose-server-group",
          "group-pinned",
          "--compose-secret",
          "secret-vercel-token"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /does not support environment secret grants/);
    // Refused BEFORE anything was composed or launched: no half-built stack,
    // no run row, nothing to clean up.
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval cases run --compose-secret refuses a deployment that cannot grant", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "cases",
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--case",
          "echo works",
          "--compose-host",
          "Claude Code",
          "--compose-server-group",
          "group-pinned",
          "--compose-secret",
          "secret-vercel-token"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /does not support environment secret grants/);
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval cases run --compose-model-selection with an empty value is refused before launch", async () => {
  const fixture = await startEvalFixture({ environmentModelSelections: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "cases",
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--case",
          "echo works",
          "--compose-host",
          "Claude Code",
          "--compose-server-group",
          "group-pinned",
          "--compose-model-selection",
          ""
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.notEqual(run.result.exitCode, 0);
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-secret spends no EXTRA round trip to check", async () => {
  // The cost objection, answered by measurement. A composed launch ALREADY
  // reads `/environments/capabilities` — `probeComposeCapabilities` needs
  // `ephemeralEnvironmentLaunch` and `modelOverrides` from it before it mints
  // anything — so reading `secretGrants` off the same response is free. One
  // call with a grant, one call without: the preflight is not a new request,
  // it is a field on a request the launch was making regardless.
  const withGrant = await startEvalFixture({ environmentSecretGrants: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            withGrant.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-secret",
            "secret-vercel-token"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0);
    assert.equal(
      withGrant.requests.filter((path) => path.endsWith("/capabilities"))
        .length,
      1
    );
  } finally {
    await withGrant.close();
  }

  const withoutGrant = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            withoutGrant.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0);
    assert.equal(
      withoutGrant.requests.filter((path) => path.endsWith("/capabilities"))
        .length,
      1
    );
  } finally {
    await withoutGrant.close();
  }
});

test("eval run --compose-model variadic launches one group without attaching", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-model",
            "anthropic/claude-haiku-4.5",
            "google/gemini-2.5-flash"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.equal(fixture.composeBodies.length, 2);
    assert.equal(fixture.attachBodies.length, 0);
    // A keyless fan-out is given a key, so a refused target's replay dedupes.
    const { idempotencyKey, ...groupBody } = fixture.groupBodies.at(-1) as {
      idempotencyKey?: unknown;
    };
    assert.match(String(idempotencyKey), /^[0-9a-f-]{36}$/);
    assert.deepEqual(groupBody, {
      suiteId: "suite-1",
      ephemeralEnvironment: true,
      targets: [
        { environmentId: "env-adhoc-anthropic-claude-haiku-4-5" },
        { environmentId: "env-adhoc-google-gemini-2-5-flash" },
      ],
    });
    const payload = JSON.parse(run.stdout) as {
      runGroupId?: string;
      startedCount: number;
    };
    assert.equal(payload.runGroupId, "grp-1");
    assert.equal(payload.startedCount, 2);
  } finally {
    await fixture.close();
  }
});

const EFFORT_SELECTION = {
  modelId: "openai/gpt-5",
  source: "hosted",
  settings: { reasoningEffort: "high" },
  fallback: { provider: "none", model: "none" },
};

test("eval run --compose-model-selection mints a cell carrying the selection", async () => {
  const fixture = await startEvalFixture({ environmentModelSelections: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-model-selection",
            JSON.stringify(EFFORT_SELECTION)
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.composeBodies.at(-1), {
      hostId: "host-claude",
      serverAttachmentId: "group-pinned",
      modelId: "openai/gpt-5",
      modelSelection: EFFORT_SELECTION,
    });
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-model-selection repeated for one model mints one cell per effort", async () => {
  const fixture = await startEvalFixture({ environmentModelSelections: true });
  const low = {
    ...EFFORT_SELECTION,
    settings: { reasoningEffort: "low" },
  };
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--compose-model-selection",
            JSON.stringify(low),
            "--compose-model-selection",
            JSON.stringify(EFFORT_SELECTION),
            // The same selection again is the same cell, not a third one.
            "--compose-model-selection",
            JSON.stringify(EFFORT_SELECTION)
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 0, run.stderr);
    assert.deepEqual(
      fixture.composeBodies.map(
        (body) => (body as { modelSelection?: unknown }).modelSelection
      ),
      [low, EFFORT_SELECTION]
    );
    assert.deepEqual(
      (fixture.groupBodies.at(-1) as { targets?: unknown } | undefined)
        ?.targets,
      [
      { environmentId: "env-adhoc-openai-gpt-5-low" },
      { environmentId: "env-adhoc-openai-gpt-5-high" },
      ]
    );
  } finally {
    await fixture.close();
  }
});

test("eval run --compose-model-selection is refused on a deployment that predates selections", async () => {
  // Without the preflight the selection reaches a backend validator that names
  // nothing, and the user is told INTERNAL_ERROR for a version skew.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-host",
          "Claude Code",
          "--compose-server-group",
          "group-pinned",
          "--compose-model-selection",
          JSON.stringify(EFFORT_SELECTION)
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /does not support saved model selections/);
    assert.equal(fixture.composeBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run --save-targets attaches the composed cell", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          ...evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--compose-host",
            "Claude Code",
            "--compose-server-group",
            "group-pinned",
            "--save-targets"
          ),
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    assert.deepEqual(fixture.attachBodies.at(-1), {
      environmentId: "env-adhoc",
    });
    assert.deepEqual(fixture.runBodies.at(-1), {
      suiteId: "suite-1",
      environmentId: "env-adhoc",
    });
  } finally {
    await fixture.close();
  }
});

test("eval run rejects a --compose-* refinement with no --compose-client", async () => {
  // The client is what MAKES it a composed run; the others only refine a
  // stack that already has one, so a silently-ignored flag would be worse.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-computer",
          "default"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--compose-\* flags need --compose-client/);
    assert.equal(fixture.composeBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run refuses a composed run that names no servers", async () => {
  // The server is what the suite tests. Left unsaid, the run reads the host's
  // CURRENT list, so editing that shared host repoints every eval composed
  // against it — silently, with a real score to show for it.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-host",
          "Claude Code"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--compose-server/);
    assert.doesNotMatch(run.stderr, /--compose-host-servers/);
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run rejects --compose-host-servers and names its replacement", async () => {
  // Eval runs take their servers from a server group alone, so following the
  // client's list could only compose an environment the backend refuses to
  // launch. Refused before anything is composed or launched.
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-client",
          "Claude Code",
          "--compose-host-servers"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /--compose-host-servers is no longer supported/);
    assert.match(run.stderr, /--compose-server/);
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval run rejects --compose-host together with --environment", async () => {
  // Refused by the op, which owns the rule for every surface. Composing has a
  // persistent side effect, so silently ignoring it would edit the suite for a
  // run that did not use the result.
  const fixture = await startEvalFixture({
    suiteDetail: { environmentIds: ["env-staging"] },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--compose-host",
          "Claude Code",
          "--environment",
          "staging"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.notEqual(run.result.exitCode, 0);
    assert.match(run.stderr, /compose/);
    assert.equal(fixture.composeBodies.length, 0);
    assert.equal(fixture.runBodies.length, 0);
  } finally {
    await fixture.close();
  }
});

test("eval gate exits 3 on an INCONCLUSIVE run, not 1", async () => {
  // Verdict policy 2 lets the platform decline to decide. The fixture's
  // summary for it is fully PASSING, so gating the numbers would exit 0 —
  // and a partial one would exit 1 and read as a regression. Neither is a
  // verdict this run established.
  const fixture = await startEvalFixture({ runOneResult: "inconclusive" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    const payload = JSON.parse(run.stdout.trim());
    assert.equal(payload.gate.outcome, "incomplete");
    assert.equal(payload.gate.verdicts[0].status, "non_gateable");
    assert.match(payload.gate.verdicts[0].message, /inconclusive/);
    // The non-verdict early return still carries the canonical explanation;
    // this is the regression guard for the gate path that used to omit it.
    assert.equal(payload.decisionSummary.verdict, "inconclusive");
    assert.equal(
      payload.decisionSummary.decision.reasons[0],
      "evaluatorErrorRateAboveMaximum"
    );
  } finally {
    await fixture.close();
  }
});

// Same INCONCLUSIVE-run gate outcome as above, but through the run-fetched
// (not fetch-failed) branch of `runEvalGate`, which builds its structured
// report separately — both branches must render the same neutral color.
test("eval gate --reporter html renders an INCOMPLETE outcome from an inconclusive run as neutral", async () => {
  const fixture = await startEvalFixture({ runOneResult: "inconclusive" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100",
          "--reporter",
          "html"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    assert.match(run.stdout, /^<!doctype html>/i);
    assert.match(run.stdout, /badge-neutral">inconclusive/);
    assert.equal(run.stdout.includes('badge-fail">'), false);
  } finally {
    await fixture.close();
  }
});

// A cancelled run's `result` is `null` — not "failed", not "inconclusive" —
// so the verdict this would compute BY DEFAULT from the run's own result
// (were the override absent) falls through to "failed". The gate outcome is
// "incomplete" (an execution state, not a verdict), and that must win.
test("eval gate --reporter html renders a cancelled run's INCOMPLETE outcome as neutral, not failed", async () => {
  const fixture = await startEvalFixture({ runOneStatus: "cancelled" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100",
          "--reporter",
          "html"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    assert.match(run.stdout, /^<!doctype html>/i);
    assert.match(run.stdout, /badge-neutral">inconclusive/);
    assert.equal(run.stdout.includes('badge-fail">'), false);
  } finally {
    await fixture.close();
  }
});

/**
 * B10e — `eval gate --wait` polls THROUGH a run held for its gating judge.
 *
 * The gate is where holding the run matters most: gating on a held run's
 * stored summary would gate on the numbers written before the judge's rows
 * landed, which is precisely the verdict the hold exists to be able to
 * withdraw.
 */
test("eval gate --wait keeps polling through `grading` and gates on the judge's verdict", async () => {
  const fixture = await startEvalFixture({
    runOneStatusSequence: ["running", "grading", "completed"],
    runOneResult: "passed",
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--min-pass-rate-percent",
          "100",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // Decided on the run the judge finished, not on the summary it was
    // holding while the judge ran.
    assert.equal(run.result.exitCode, 0);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval gate --wait with an explicit --wait-timeout does not extend for grading", async () => {
  const fixture = await startEvalFixture({ runOneStatus: "grading" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--wait",
          "--wait-timeout",
          "1",
          "--min-pass-rate-percent",
          "100",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    // Exit 3 — incomplete. A wait timeout is INFRASTRUCTURE, never a verdict:
    // the run may yet pass, and reporting it as a regression is the one thing
    // the gate's exit-code contract forbids.
    assert.equal(run.result.exitCode, 3);
    const report = JSON.parse(run.stdout.trim());
    const waitVerdict = report.gate.verdicts.find(
      (verdict: { gate: string }) => verdict.gate === "wait"
    );
    assert.equal(waitVerdict.status, "non_gateable");
    assert.match(waitVerdict.message, /still grading/);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait adopts the six-code contract under verdict policy 2 (E1)", async () => {
  // Inverse of the old sentinel: `eval run --wait` now DOES report a
  // verdict-shaped exit code. A completed "failed" run is the sole producer
  // of 1; an "inconclusive" run — the platform declining to decide — is
  // "no valid verdict" (5), never 1 and never the pre-E1 0.
  for (const [result, expectedExitCode] of [
    ["failed", 1],
    ["inconclusive", 5],
  ] as const) {
    const fixture = await startEvalFixture({
      runCaseResult: result,
      runCasePolicyVersion2: true,
    });
    try {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait",
            "--format",
            "json"
          ),
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, expectedExitCode);
      const receipt = JSON.parse(run.stdout.trim());
      assert.equal(receipt.runs[0].result, result);
    } finally {
      process.exitCode = 0;
      await fixture.close();
    }
  }
});

// ---------------------------------------------------------------------------
// E1 — `eval run --wait`'s six-code exit contract.
//
// Auth -> 3 is scoped to `--wait`: the guard tests below prove the no-wait
// path is untouched, then every table row and merge consequence from the E1
// charter gets its own case. `classifyLaunchErrorExitCode` and
// `classifyWaitErrorExitCode` are unit-tested in isolation in
// eval-run-exit-code.test.ts; these are the end-to-end wiring proof.
// ---------------------------------------------------------------------------

test("no-wait guard: a missing credential still exits 1, untouched", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await withNoCredential(() =>
      captureProcessOutput(() =>
        main(
          evalArgvNoKey(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1"
          ),
          { telemetry: telemetryDisabled }
        )
      )
    );

    assert.equal(run.result.exitCode, 1);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("no-wait guard: a launch-phase 401 still exits 1 with code UNAUTHORIZED", async () => {
  const fixture = await startEvalFixture({ authFailure: "launch" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "UNAUTHORIZED");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 3 on a missing credential, before any network call", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await withNoCredential(() =>
      captureProcessOutput(() =>
        main(
          evalArgvNoKey(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait",
            "--format",
            "json"
          ),
          { telemetry: telemetryDisabled }
        )
      )
    );

    assert.equal(run.result.exitCode, 3);
    // Zero-credit guarantee: the fixture never saw a request at all.
    assert.equal(fixture.runBodies.length, 0);
    assert.equal(fixture.groupBodies.length, 0);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 3 when the credential dies between launch and the wait phase, receipt preserved", async () => {
  // The launch preflight passes (credential present), the launch itself
  // succeeds, and only THEN does the credential disappear — simulating the
  // narrow window between the explicit launch-phase preflight and the wait
  // phase's own internal recheck. That recheck must still land on exit 3
  // (not whatever a bare CliError defaults to), and the launch receipt —
  // the only record of the run id already paid for — must still reach
  // stdout before the process exits.
  const fixture = await startEvalFixture({
    deleteCredentialAfterLaunch: true,
  });
  try {
    const run = await withDyingCredential(() =>
      captureProcessOutput(() =>
        main(
          evalArgvNoKey(
            fixture.baseUrl,
            "run",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            "--wait",
            "--format",
            "json"
          ),
          { telemetry: telemetryDisabled }
        )
      )
    );

    assert.equal(run.result.exitCode, 3);
    const receipt = JSON.parse(run.stdout.trim());
    assert.equal(receipt.launch.targets[0].runId, "run-case");
    assert.deepEqual(receipt.runs, []);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 2 on a malformed --api-url, not the auth code", async () => {
  const fixture = await startEvalFixture();
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "eval",
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--api-key",
          "sk_test",
          "--api-url",
          "not-a-url",
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 3 on a launch-phase UNAUTHORIZED", async () => {
  const fixture = await startEvalFixture({ authFailure: "launch" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "UNAUTHORIZED");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 2 on a launch-phase VALIDATION_ERROR", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "VALIDATION_ERROR",
      message: "no servers configured",
      status: 400,
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 2);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 4 on a launch-phase INTERNAL_ERROR (fails toward infra)", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "INTERNAL_ERROR",
      message: "backend blew up",
      status: 500,
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 4);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 4 on billing_limit_reached — a setup failure, not auth", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "billing_limit_reached",
      message: "out of credits",
      status: 402,
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 4);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 4 on a billing failure the API disguised as FORBIDDEN", async () => {
  // The v1 API's public error union has no billing member, so
  // BILLING_LIMIT_REACHED collapses onto the wire code FORBIDDEN
  // (routes/v1/envelope.ts's mapInternalCode) — the same code a real
  // credential rejection carries. Only details.code tells them apart, and
  // getting this wrong would tell CI to fix its API key when the key is
  // fine and the org is out of runway.
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "FORBIDDEN",
      message: "Your plan limit was reached.",
      status: 403,
      details: { code: "billing_limit_reached", plan: "starter" },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 4);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 3 on a real FORBIDDEN with no billing detail", async () => {
  const fixture = await startEvalFixture({
    singleRunLaunchError: {
      code: "FORBIDDEN",
      message: "Not authorized for this project.",
      status: 403,
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 4 on a total fan-out failure (zero started)", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude Code" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-claude": { code: "HOST_OFFLINE", message: "host unavailable" },
      "host-chatgpt": { code: "HOST_OFFLINE", message: "host unavailable" },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 4);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("merge: a partial fan-out with one failing run exits 1, not 4", async () => {
  // The started sibling's real verdict failure outranks the OTHER sibling's
  // launch failure — 1 beats 4 in the severity order.
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude Code" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupFailures: {
      "host-chatgpt": { code: "HOST_OFFLINE", message: "host unavailable" },
    },
    groupRunOverrides: {
      "run-group-1": { result: "failed" },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("merge: all started runs passed but one sibling's wait timed out exits 5", async () => {
  const fixture = await startEvalFixture({
    suiteDetail: {
      hosts: [
        { id: "host-claude", name: "Claude Code" },
        { id: "host-chatgpt", name: "ChatGPT" },
      ],
    },
    groupRunOverrides: {
      "run-group-2": { status: "running" },
    },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--all-targets",
          "--wait",
          "--wait-timeout",
          "1",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 5);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OPERATIONAL_ERROR");
    assert.deepEqual(failure.error.details.runIds, ["run-group-2"]);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 3 on a mid-poll 401, with the real wire errorCode", async () => {
  // A token that expires mid-wait: the first poll observes "running", the
  // second observes 401. Real SCREAMING_SNAKE wire vocabulary, not the
  // lowercase `code` key the telemetry redactor would eat.
  const fixture = await startEvalFixture({ authFailure: "poll" });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 3);
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OPERATIONAL_ERROR");
    assert.equal(failure.error.details.waitErrors[0].errorCode, "UNAUTHORIZED");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 5 on a mid-wait network failure, not 4", async () => {
  // The evaluation had already started when the CLI lost the connection —
  // an absence of observation, not a setup defect it can point at.
  const fixture = await startEvalFixture({
    runCaseStatus: "running",
    closeAfterLaunch: true,
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 5);
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("eval run --wait exits 4 on a local --out write failure", async () => {
  const fixture = await startEvalFixture();
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  // A FILE where `--out` needs a directory segment: every write under it
  // fails with ENOTDIR, regardless of `createParents`.
  const blockerFile = path.join(directory, "blocker");
  await writeFile(blockerFile, "not a directory");
  const outPath = path.join(blockerFile, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--out",
          outPath,
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 4);
    // The receipt is the only place the launched run id survives; a local
    // disk error must not cost the caller that id the way an early throw
    // would.
    const receipt = JSON.parse(run.stdout.trim());
    assert.equal(receipt.launch.targets[0].runId, "run-case");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

test("merge: a local --out write failure never masks a real verdict failure", async () => {
  // The write failure is discovered AFTER the run's own outcome is known.
  // Per the documented severity order (1 > 3 > 4 > 5 > 0), the verdict
  // failure must still win the exit code, even though the write failure is
  // what actually threw.
  const fixture = await startEvalFixture({ runCaseResult: "failed" });
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-run-"));
  const blockerFile = path.join(directory, "blocker");
  await writeFile(blockerFile, "not a directory");
  const outPath = path.join(blockerFile, "report.json");
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "run",
          "--project",
          "proj-alpha",
          "--suite",
          "suite-1",
          "--wait",
          "--out",
          outPath,
          "--format",
          "json"
        ),
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    // The receipt still reaches stdout even though --out failed.
    const receipt = JSON.parse(run.stdout.trim());
    assert.equal(receipt.launch.targets[0].runId, "run-case");
    const stderrLines = run.stderr.trim().split("\n");
    const failure = JSON.parse(stderrLines[stderrLines.length - 1]);
    assert.equal(failure.error.code, "OUT_WRITE_FAILED");
  } finally {
    process.exitCode = 0;
    await fixture.close();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// The stored suite quality gate, as `eval gate` composes it.
// ─────────────────────────────────────────────────────────────────────────────

const SUITE_GATE_FAILED = {
  schemaVersion: 1,
  evaluatorVersion: 1,
  policy: { maximumPassRateDrop: 0.03 },
  policyHash: "hash-1",
  outcome: "failed",
  conditions: [
    {
      condition: "maximumPassRateDrop",
      status: "failed",
      message: '"refund" pass rate 1 -> 0.9 (drop 0.1)',
      observed: 0.1,
      threshold: 0.03,
    },
  ],
};

test("a stored suite-gate failure fails a passing run, and names the condition", async () => {
  const fixture = await startEvalFixture({
    runOneSuiteGate: SUITE_GATE_FAILED,
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture.baseUrl,
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "0"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1, run.stdout + run.stderr);
    // The condition rides into the verdict list, so the human output — and
    // every reporter built from the same report — says WHY CI went red.
    const printed = run.stdout + run.stderr;
    assert.ok(
      printed.includes("suiteGate:maximumPassRateDrop"),
      `expected the failing condition to be named:\n${printed}`
    );
  } finally {
    // The command exited non-zero on purpose; leaving that on the process
    // would fail the whole FILE after every test in it passed.
    process.exitCode = 0;
    await fixture.close();
  }
});

test("a suite-gate read failure never rewrites a measured verdict", async () => {
  // Reading the gate is infrastructure. A 500 there must not turn a MEASURED
  // regression (exit 1) into an infrastructure answer (exit 3) — the exact
  // inversion `evalGateExitCode`'s contract forbids.
  const failing = await startEvalFixture({
    runOneSuiteGateError: true,
    runOneResult: "failed",
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture0(failing),
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "100"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 1, run.stdout + run.stderr);
  } finally {
    process.exitCode = 0;
    await failing.close();
  }

  // An otherwise-green run is the one case that becomes incomplete: a
  // configured gate that could not be read is never a pass.
  const passing = await startEvalFixture({ runOneSuiteGateError: true });
  try {
    const run = await captureProcessOutput(() =>
      main(
        evalArgv(
          fixture0(passing),
          "gate",
          "--project",
          "proj-alpha",
          "--run",
          "run-1",
          "--min-pass-rate-percent",
          "0"
        ),
        { telemetry: telemetryDisabled }
      )
    );
    assert.equal(run.result.exitCode, 3, run.stdout + run.stderr);
  } finally {
    process.exitCode = 0;
    await passing.close();
  }
});

function fixture0(f: { baseUrl: string }): string {
  return f.baseUrl;
}

for (const scenario of [
  {
    name: "refuses implicit scope change",
    settings: { policy: "legacy" },
    flags: ["--iterations", "5", "--pass-threshold", "0.9"],
    error: /no default iteration count/,
  },
  {
    name: "preserves suite-wide scope and revision",
    settings: { policy: "legacy", minimumAccuracy: 100 },
    flags: ["--pass-threshold", "0.9"],
    patch: { minimumAccuracy: 90 },
  },
  {
    name: "refuses a floor on per-case suites",
    settings: {
      policy: "v2",
      verdictPolicyVersion: 2,
      verdictPolicyDefaults: { repetitions: 1, passThreshold: 1 },
    },
    flags: ["--min-iterations", "3"],
    error: /no iteration minimum/,
  },
  {
    name: "skips unchanged grading",
    settings: { policy: "legacy", minimumAccuracy: 90 },
    flags: ["--pass-threshold", "0.9"],
    noop: true,
  },
  {
    name: "keeps other edits when grading is unchanged",
    settings: { policy: "legacy", minimumAccuracy: 90 },
    flags: ["--pass-threshold", "0.9", "--name", "Renamed"],
    patch: {},
    rename: true,
  },
  {
    name: "lets an unchanged flag override a different JSON threshold",
    settings: { policy: "legacy", minimumAccuracy: 90 },
    flags: [
      "--json",
      '{"settings":{"minimumAccuracy":80}}',
      "--pass-threshold",
      "0.9",
    ],
    noop: true,
  },
  {
    name: "preserves an explicit revision precondition",
    settings: { policy: "legacy", minimumAccuracy: 100 },
    flags: [
      "--json",
      '{"expectedRevisionNumber":6}',
      "--pass-threshold",
      "0.9",
    ],
    patch: { minimumAccuracy: 90 },
    expectedRevisionNumber: 6,
  },
  {
    name: "refuses an ambiguous deployment",
    settings: {},
    flags: ["--pass-threshold", "0.9"],
    error: /deployment does not report/,
  },
]) {
  test(`eval update ${scenario.name}`, async () => {
    const fixture = await startEvalFixture({
      suiteDetail: { settings: scenario.settings, revisionNumber: 7 },
    });
    try {
      const run = await captureProcessOutput(() =>
        main(
          evalArgv(
            fixture.baseUrl,
            "update",
            "--project",
            "proj-alpha",
            "--suite",
            "suite-1",
            ...scenario.flags
          ),
          { telemetry: telemetryDisabled }
        )
      );
      if (scenario.error) {
        assert.notEqual(run.result.exitCode, 0);
        assert.match(run.stderr, scenario.error);
        assert.equal(fixture.createBodies.length, 0);
      } else {
        assert.equal(run.result.exitCode, 0);
        if (scenario.noop) {
          assert.equal(fixture.createBodies.length, 0);
          assert.match(run.stdout, /No grading change/);
          assert.equal(JSON.parse(run.stdout).noop, true);
        } else {
          assert.equal(fixture.createBodies.length, 1);
          const body = fixture.createBodies[0] as any;
          assert.deepEqual(body.settings, scenario.patch);
          assert.equal(
            body.expectedRevisionNumber,
            scenario.expectedRevisionNumber ?? 7
          );
          if (scenario.rename) assert.equal(body.name, "Renamed");
        }
      }
    } finally {
      await fixture.close();
    }
  });
}
