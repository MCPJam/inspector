import { isDeepStrictEqual } from "node:util";
import { Hono, type Context } from "hono";
import { makeFunctionReference } from "convex/server";
import {
  estimateEvalJourneySchema,
  runEvalJourneySchema,
  type EstimateEvalJourneyBody,
  adoptEvalJourneySchema,
  hostedSaveEvalJourneySchema,
  type AdoptEvalJourneyBody,
  type PlatformSavedEvalJourney,
  type SaveEvalJourneyBody,
} from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { ErrorCode, parseWithSchema, WebRouteError } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { forwardQueryParams, proxyConvexV1Read } from "./convex-v1-proxy.js";
import { v1Resource } from "./envelope.js";

import { startHostedEval } from "../web/evals.js";
import { refuseWhileDraining } from "../../services/lifecycle/admission.js";
import {
  asJourneyRefusal,
  estimateJourneyLaunch,
  unsupportedJourneyLaunch,
} from "../../services/evals/scripted-journey-launch.js";

import benchmarks, { estimateTestJourney, runTestJourney } from "./eval-benchmarks.js";

const evalJourneys = new Hono();
evalJourneys.route("/", benchmarks);
const journeysPath = "/projects/:projectId/eval-journeys";
const pinPath =
  "/projects/:projectId/eval-suites/:suiteId/cases/:caseId/journey";

type Scope = { projectId: string; suiteId: string };
type SavedCase = { evalScenarioRevisionId?: string; revisionNumber?: number };
const saveJourney = makeFunctionReference<
  "mutation",
  SaveEvalJourneyBody & { projectId: string },
  PlatformSavedEvalJourney
>("testSuites:savePublicEvalJourney");
const readCase = makeFunctionReference<
  "query",
  { testCaseId: string; includeRevisionNumber: true; journeyScope: Scope },
  SavedCase
>("testSuites:getTestCase");
const adoptJourney = makeFunctionReference<
  "mutation",
  { testCaseId: string; adoptJourney: AdoptEvalJourneyBody & { scope: Scope } },
  SavedCase
>("testSuites:updateTestCase");

function id(value: string | undefined, param: string, resource: string) {
  return requireConvexIdShape(value, param, {
    scope: "v1.eval-journeys",
    notFoundMessage: `${resource} not found.`,
  });
}

function pinScope(c: Context) {
  return {
    testCaseId: id(c.req.param("caseId"), "caseId", "Benchmark case"),
    scope: {
      projectId: id(c.req.param("projectId"), "projectId", "Project"),
      suiteId: id(c.req.param("suiteId"), "suiteId", "Benchmark case"),
    },
  };
}

function journeyError(error: unknown, resource: string) {
  if (
    error instanceof Error &&
    /Could not find (public )?function/i.test(error.message)
  ) {
    return new WebRouteError(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "This deployment does not serve Evals Journeys.",
    );
  }
  return translateConvexWriteError(error, {
    resource,
    notFoundMessage: `${resource} not found.`,
  });
}

function selection(input: EstimateEvalJourneyBody) {
  const { suiteId, environmentId, caseId, revisionId, runRole } = input;
  return {
    suiteId: id(suiteId, "suiteId", "Benchmark"),
    environmentId: id(environmentId, "environmentId", "Environment"),
    caseIds: [id(caseId, "caseId", "Benchmark case")] as [string],
    iterationOverride: 1 as const,
    scenarioSelection: {
      runner: "scripted-v1" as const,
      pins: [
        {
          testCaseId: caseId,
          evalScenarioRevisionId: id(
            revisionId,
            "revisionId",
            "Journey revision",
          ),
        },
      ] as [{ testCaseId: string; evalScenarioRevisionId: string }],
      ...(runRole && { runRole }),
    },
  };
}

evalJourneys.post(`${journeysPath}/estimate`, async (c) => {
  const journeyProjectId = id(c.req.param("projectId"), "projectId", "Project");
  const input = parseWithSchema(
    estimateEvalJourneySchema,
    await readJsonObjectBody(c),
  );
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    if (input.testAccount) return await estimateTestJourney(c, input);
    const quote = await convex.query(estimateJourneyLaunch, {
      ...selection(input),
      journeyProjectId,
    });
    if (!quote.journeyCapability) throw unsupportedJourneyLaunch();
    return v1Resource(c, {
      ...quote,
      journeyCapability: {
        ...quote.journeyCapability,
        selection: { projectId: journeyProjectId, ...input },
      },
    });
  } catch (error) {
    throw asJourneyRefusal(error) ?? journeyError(error, "Journey estimate");
  }
});

evalJourneys.post(
  `${journeysPath}/run`,
  refuseWhileDraining("eval_run"),
  async (c) => {
    const projectId = id(c.req.param("projectId"), "projectId", "Project");
    const input = parseWithSchema(
      runEvalJourneySchema,
      await readJsonObjectBody(c),
    );
    if (input.testAccount) return runTestJourney(c, input);
    if (input.allowanceId || "testAccount" in input.reviewedCapability) throw unsupportedJourneyLaunch();
    const { selection: reviewed, ...capability } = input.reviewedCapability;
    const requested = {
      projectId,
      suiteId: input.suiteId,
      caseId: input.caseId,
      revisionId: input.revisionId,
      environmentId: input.environmentId,
      ...(input.runRole && { runRole: input.runRole }),
    };
    if (!isDeepStrictEqual(reviewed, requested)) {
      throw new WebRouteError(
        409,
        ErrorCode.JOURNEY_STALE_PIN,
        "Refresh the estimate and review the selected Journey.",
      );
    }
    const { runId, suiteId, status } = await startHostedEval(
      c,
      {
        projectId,
        ...selection(input),
        tests: [],
        suiteRerun: true,
        reviewedCapability: capability,
        idempotencyKey: input.idempotencyKey,
      },
      "api",
    );
    return v1Resource(c, { runId, suiteId, status }, 202);
  },
);

evalJourneys.get(journeysPath, (c) =>
  proxyConvexV1Read(c, "/v1/eval-journeys", (target) => {
    target.searchParams.set("projectId", c.req.param("projectId"));
    forwardQueryParams(c, target, ["cursor", "limit"]);
  }),
);

evalJourneys.get(`${journeysPath}/revisions/:revisionId`, (c) =>
  proxyConvexV1Read(c, "/v1/eval-journey-revision", (target) => {
    target.searchParams.set("projectId", c.req.param("projectId"));
    target.searchParams.set(
      "revisionId",
      id(c.req.param("revisionId"), "revisionId", "Journey revision"),
    );
  }),
);

evalJourneys.post(journeysPath, async (c) => {
  const projectId = id(c.req.param("projectId"), "projectId", "Project");
  const input = parseWithSchema(
    hostedSaveEvalJourneySchema,
    await readJsonObjectBody(c),
  );
  id(input.journeyId, "journeyId", "Goal");
  if (input.scenarioId) id(input.scenarioId, "scenarioId", "Journey");
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    return v1Resource(
      c,
      await convex.mutation(saveJourney, { projectId, ...input }),
    );
  } catch (error) {
    throw journeyError(error, "Journey");
  }
});

evalJourneys.get(pinPath, async (c) => {
  const { testCaseId, scope } = pinScope(c);
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    const row = await convex.query(readCase, {
      testCaseId,
      includeRevisionNumber: true,
      journeyScope: scope,
    });
    return v1Resource(c, {
      caseId: testCaseId,
      revisionId: row.evalScenarioRevisionId ?? null,
      caseRevisionNumber: row.revisionNumber,
    });
  } catch (error) {
    throw journeyError(error, "Benchmark case");
  }
});

evalJourneys.put(pinPath, async (c) => {
  const { testCaseId, scope } = pinScope(c);
  const input = parseWithSchema(
    adoptEvalJourneySchema,
    await readJsonObjectBody(c),
  );
  id(input.revisionId, "revisionId", "Journey revision");
  if (input.previous) id(input.previous, "previous", "Journey revision");
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    const row = await convex.mutation(adoptJourney, {
      testCaseId,
      adoptJourney: { ...input, scope },
    });
    return v1Resource(c, {
      caseId: testCaseId,
      revisionId: row.evalScenarioRevisionId ?? null,
      caseRevisionNumber: row.revisionNumber,
    });
  } catch (error) {
    throw journeyError(error, "Benchmark case");
  }
});

export default evalJourneys;
