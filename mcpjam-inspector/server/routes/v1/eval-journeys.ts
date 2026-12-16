import { Hono, type Context } from "hono";
import { makeFunctionReference } from "convex/server";
import {
  adoptEvalJourneySchema,
  saveEvalJourneySchema,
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

const evalJourneys = new Hono();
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
    adminFailureIsForbidden: false,
  });
}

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
    saveEvalJourneySchema,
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
