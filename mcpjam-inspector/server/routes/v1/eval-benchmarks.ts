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
} from "@mcpjam/sdk/platform";
import type { BenchmarkReview } from "../../services/evals/benchmark-launch.js";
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
    cell?: PlatformBenchmarkPlan["cells"][number] & { skillEndpointDigest?: string };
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
  const { projectId, convex, subject, bearer } = await access(c);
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
  const review: BenchmarkReview = {
    request: { ...scope, projectId },
    planHash,
    inputHash,
    pins,
    requestKey,
    allowanceId,
    verification,
    approveNarrowing,
  };
  try {
    const { cell, idempotencyKey, ...progress } = await convex.query(
      next,
      review,
    );
    if (!cell) return v1Resource(c, progress);
    const { testCaseId, evalScenarioRevisionId, environmentId, cellIndex } =
      cell;
    if (
      !idempotencyKey ||
      cell.reason ||
      (!cell.mock && !cell.preview)
    )
      throw unsupportedJourneyLaunch();
    const { runId, status } = await startHostedEval(
      c,
      {
        projectId,
        suiteId: scope.suiteId,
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
        ...(review.request.skillScope && {
          skillEndpointDigest: cell.skillEndpointDigest,
          authorizeDiscovery: async () => {
            const current = await convex.query(next, review);
            if (current.idempotencyKey !== idempotencyKey ||
                current.cell?.cellIndex !== cellIndex || current.cell.reason ||
                current.cell.skillEndpointDigest !== cell.skillEndpointDigest)
              throw unsupportedJourneyLaunch();
          },
        }),
        binding: { run: null, bearer: () => bearer },
        preview: cell.preview,
        mock: cell.mock && {
          mockServerId: cell.mock.mockId,
          mockVersion: cell.mock.version,
        },
      },
    );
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
});
export default benchmarks;
