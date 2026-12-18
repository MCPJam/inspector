import { isDeepStrictEqual } from "node:util";
import { Hono, type Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import {
  planEvalBenchmarkSchema,
  runEvalBenchmarkSchema,
  pinEvalBenchmarkJourneySchema,
  type PinEvalBenchmarkJourneyBody,
  type PlatformBenchmarkPlan,
  type PlatformBenchmarkRun,
  type EstimateEvalJourneyBody,
  type RunEvalJourneyBody,
} from "@mcpjam/sdk/platform";
import type { BenchmarkReview } from "../../services/evals/benchmark-launch.js";
import { hostedFixture, type FixturePin } from "../../services/evals/journey-provider.js";
import {
  asJourneyRefusal,
  unsupportedJourneyLaunch,
} from "../../services/evals/scripted-journey-launch.js";
import { HOSTED_MODE } from "../../config.js";
import { refuseWhileDraining } from "../../services/lifecycle/admission.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { parseWithSchema, WebRouteError } from "../web/errors.js";
import { startHostedEval } from "../web/evals.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { v1Error, v1Resource } from "./envelope.js";

const plan = makeFunctionReference<
  "query",
  BenchmarkReview["request"],
  PlatformBenchmarkPlan
>("testSuites:planBenchmark");
const pin = makeFunctionReference<
  "mutation",
  PinEvalBenchmarkJourneyBody & { projectId: string; publicApi: true },
  string
>("testSuites:addJourney");
const next = makeFunctionReference<
  "query",
  BenchmarkReview,
  PlatformBenchmarkRun & {
    cell?: PlatformBenchmarkPlan["cells"][number] & { fixture?: FixturePin };
    idempotencyKey?: string;
  }
>("testSuites:nextBenchmarkCell");

async function access(c: Context) {
  const subject = c.get("workosUserId");
  if (
    !HOSTED_MODE ||
    !subject ||
    !["workos_agent", "workos_api_key", "authkit_jwt"].includes(
      c.get("authMethod") ?? "",
    )
  )
    throw unsupportedJourneyLaunch();
  const projectId = requireConvexIdShape(
    c.req.param("projectId"),
    "projectId",
    { scope: "v1.eval-benchmarks", notFoundMessage: "Project not found." },
  );
  const bearer = await getConvexBearerForRequest(c);
  return {
    bearer,
    subject,
    projectId,
    convex: createConvexClient(bearer),
  };
}

function refusal(error: unknown) {
  if (error instanceof WebRouteError) return error;
  return (
    asJourneyRefusal(error) ??
    translateConvexWriteError(error, {
      resource: "Benchmark",
      notFoundMessage: "Benchmark not found.",
    })
  );
}
const benchmarks = new Hono();
const base = "/projects/:projectId/eval-benchmarks";
benchmarks.post(`${base}/plan`, async (c) => {
  const { projectId, convex } = await access(c);
  const body = parseWithSchema(
    planEvalBenchmarkSchema,
    await readJsonObjectBody(c),
  );
  try {
    return v1Resource(c, await convex.query(plan, { projectId, ...body }));
  } catch (error) {
    throw refusal(error);
  }
});
benchmarks.post(`${base}/pin`, async (c) => {
  const { projectId, convex } = await access(c);
  const body = parseWithSchema(
    pinEvalBenchmarkJourneySchema,
    await readJsonObjectBody(c),
  );
  try {
    return v1Resource(c, {
      caseId: await convex.mutation(pin, {
        projectId,
        publicApi: true,
        ...body,
      }),
    });
  } catch (error) {
    throw refusal(error);
  }
});
benchmarks.post(`${base}/run`, refuseWhileDraining("eval_run"), async (c) => {
  const caller = await access(c);
  const {
    confirmSpend: _,
    planHash,
    inputHash,
    pins,
    requestKey,
    allowanceId,
    verification,
    approveNarrowing,
    ...scope
  } = parseWithSchema(runEvalBenchmarkSchema, await readJsonObjectBody(c));
  return launchCell(c, caller, {
    request: { ...scope, projectId: caller.projectId },
    planHash,
    inputHash,
    pins,
    requestKey,
    allowanceId,
    verification,
    approveNarrowing,
  });
});

async function reviewTestAccount(c: Context, input: EstimateEvalJourneyBody) {
  const caller = await access(c);
  const { suiteId, caseId, revisionId, environmentId } = input;
  if (input.runRole || !input.testAccount) throw unsupportedJourneyLaunch();
  const request = {
    projectId: caller.projectId,
    suiteId,
    caseIds: [caseId],
    environmentIds: [environmentId],
    repetitions: 1,
  };
  const reviewed = await caller.convex.query(plan, request);
  const [cell] = reviewed.cells;
  if (
    reviewed.blocked ||
    reviewed.requiresNarrowing ||
    reviewed.cells.length !== 1 ||
    !cell?.testAccount ||
    cell.reason ||
    cell.maximumMicros === null ||
    cell.testCaseId !== caseId ||
    cell.evalScenarioRevisionId !== revisionId ||
    cell.environmentId !== environmentId ||
    reviewed.cases[0]?.simulation
  )
    throw unsupportedJourneyLaunch();
  return {
    caller,
    request,
    pins: reviewed.pins,
    capability: {
      available: true as const,
      testAccount: cell.testAccount,
      maximumMicros: cell.maximumMicros,
      planHash: reviewed.planHash,
      inputHash: reviewed.inputHash,
      selection: {
        projectId: caller.projectId,
        suiteId,
        caseId,
        revisionId,
        environmentId,
        testAccount: true as const,
      },
    },
  };
}

export async function estimateTestJourney(
  c: Context,
  input: EstimateEvalJourneyBody,
) {
  const { capability } = await reviewTestAccount(c, input);
  return v1Resource(c, {
    credits: null,
    lowerBoundCredits: 0,
    coverage: "none",
    journeyCapability: capability,
  });
}

export async function runTestJourney(c: Context, input: RunEvalJourneyBody) {
  const { caller, request, pins, capability } = await reviewTestAccount(
    c,
    input,
  );
  if (
    !input.allowanceId ||
    input.idempotencyKey.length > 128 ||
    !isDeepStrictEqual(input.reviewedCapability, capability)
  )
    throw unsupportedJourneyLaunch();
  return launchCell(
    c,
    caller,
    {
      request,
      pins,
      inputHash: capability.inputHash,
      planHash: capability.planHash,
      allowanceId: input.allowanceId,
      requestKey: input.idempotencyKey,
    },
    true,
  );
}

async function launchCell(
  c: Context,
  { projectId, convex, subject, bearer }: Awaited<ReturnType<typeof access>>,
  review: BenchmarkReview,
  single = false,
) {
  const { suiteId } = review.request;
  try {
    const { cell, idempotencyKey, ...progress } = await convex.query(
      next,
      review,
    );
    if (!cell) {
      if (!single) return v1Resource(c, progress);
      const [prior] = progress.runs;
      if (!prior || progress.runs.length !== 1)
        throw unsupportedJourneyLaunch();
      return v1Resource(
        c,
        { suiteId, runId: prior.runId, status: prior.status },
        202,
      );
    }
    const { testCaseId, evalScenarioRevisionId, environmentId, cellIndex } =
      cell;
    if (
      !idempotencyKey ||
      (single && !cell.fixture) ||
      cell.reason ||
      (!cell.mock && !cell.preview && !cell.fixture) ||
      (cell.fixture && (cell.mock || cell.preview || !evalScenarioRevisionId))
    )
      throw unsupportedJourneyLaunch();
    const { runId, status } = await startHostedEval(
      c,
      {
        projectId,
        suiteId,
        tests: [],
        suiteRerun: true,
        caseIds: [testCaseId],
        environmentId,
        iterationOverride: 1,
        idempotencyKey,
        ...(evalScenarioRevisionId && {
          scenarioSelection: {
            runner: "scripted-v1",
            pins: [{ testCaseId, evalScenarioRevisionId }],
          },
          reviewedCapability: cell.estimate?.journeyCapability,
        }),
      },
      "api",
      {
        review,
        cellIndex,
        subject,
        admissionClient: convex,
        binding: { run: null, bearer: () => bearer },
        preview: cell.preview,
        ...(cell.fixture && { fixture: hostedFixture(cell.fixture) }),
        mock: cell.mock && {
          mockServerId: cell.mock.mockId,
          mockVersion: cell.mock.version,
        },
      },
    );
    if (single) return v1Resource(c, { suiteId, runId, status }, 202);
    return v1Resource(
      c,
      { ...progress, runs: [...progress.runs, { cellIndex, runId, status }] },
      202,
    );
  } catch (error) {
    if (
      error instanceof ConvexError &&
      error.data?.code === "BENCHMARK_NARROWING_REQUIRED"
    )
      return v1Error(
        c,
        "CONFLICT",
        "Review exclusions and explicitly approve the narrower Benchmark.",
        { reason: error.data.code },
      );
    throw refusal(error);
  }
}
export default benchmarks;
