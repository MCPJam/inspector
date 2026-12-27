import { isDeepStrictEqual } from "node:util";
import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import type {
  PlanEvalBenchmarkBody,
  PlatformBenchmarkPlan,
} from "@mcpjam/sdk/platform";
import { HOSTED_MODE } from "../../config.js";
import {
  connectBenchmarkSkillTarget,
  BenchmarkSkillRefusal,
} from "../../services/evals/benchmark-skill-scope.js";
import { loadSuiteHostConfig } from "../../services/evals/compat-runtime.js";
import { observeBenchmarkSkillScope } from "../../services/evals/preview-skill-turn.js";
import { unsupportedJourneyLaunch } from "../../services/evals/scripted-journey-launch.js";
import { loadSuiteConnectionIdSets } from "../../services/evals/suite-account-choices.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import {
  createManualHostedConnection,
  projectServerBatchSchema,
} from "../web/auth.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { resolveHostedSuiteEnvironment } from "../web/evals-suite-environment.js";
import { verifyPreview } from "./climb-target.js";
import { createConvexClient } from "./convex-client.js";
import { requireConvexIdShape } from "./convex-id-param.js";

export async function benchmarkAccess(c: Context) {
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

type Access = Awaited<ReturnType<typeof benchmarkAccess>>;
const plan = makeFunctionReference<
  "query",
  Omit<PlanEvalBenchmarkBody, "discoverSkills" | "excludedSkillUris"> & {
    projectId: string;
  },
  PlatformBenchmarkPlan & {
    skillDiscoveryEligible?: true;
    skillEndpointDigest?: string;
  }
>("testSuites:planBenchmark");

function stale(
  message = "The Journey or its skills changed. Request a new Benchmark plan.",
): never {
  throw new WebRouteError(409, ErrorCode.CONFLICT, message);
}

export async function planBenchmark(
  c: Context,
  { projectId, convex, bearer }: Access,
  {
    skillScope,
    discoverSkills,
    excludedSkillUris,
    ...selection
  }: PlanEvalBenchmarkBody,
) {
  const request = { ...selection, projectId };
  const required =
    !!skillScope || discoverSkills === true || !!excludedSkillUris;
  if (
    (skillScope && excludedSkillUris) ||
    (required && discoverSkills === false)
  )
    stale("Choose either the saved skill scope or a new discovery.");

  // Only Convex can establish eligibility, including membership, feature
  // access, automatic grading, isolation and the registered target.
  const { skillDiscoveryEligible, skillEndpointDigest, ...initial } =
    await convex.query(plan, request);
  if (discoverSkills === false || (!skillDiscoveryEligible && !required))
    return initial;
  const [cell] = initial.cells;
  const serverId = cell?.mock?.mockId ?? cell?.preview?.serverId;
  if (
    !skillDiscoveryEligible ||
    initial.blocked ||
    initial.requiresNarrowing ||
    selection.approvedPreview ||
    initial.environmentIds.length !== 1 ||
    !serverId ||
    !cell ||
    cell.environmentId !== initial.environmentIds[0] ||
    !cell.evalScenarioRevisionId ||
    !!cell.mock === !!cell.preview
  ) {
    if (required)
      stale(
        "This Benchmark cannot use live skills. Review the Journey and its environment.",
      );
    return initial;
  }
  const { environmentId, mock, preview } = cell;
  const target = mock
    ? { mockVersion: mock.version }
    : skillEndpointDigest
      ? { endpointDigest: skillEndpointDigest }
      : stale();
  if (
    skillScope &&
    (skillScope.environmentId !== environmentId ||
      skillScope.serverId !== serverId)
  )
    stale();

  const body = { projectId, environmentId };
  const environment = await resolveHostedSuiteEnvironment(c, body, {
    suiteServerSkills: false,
    journeyServerId: serverId,
  });
  if (!environment) stale();
  const { suiteId } = selection;
  const connection = await createManualHostedConnection(
    c,
    body,
    projectServerBatchSchema,
    {
      advertiseSkillsExtension: true,
      lazyConnect: true,
      pluginComputerRuntime: false,
      hostConfig: await loadSuiteHostConfig(
        convex,
        suiteId,
        environment.hostId,
      ),
      connectionIdSetsForBody: () =>
        loadSuiteConnectionIdSets(convex, { suiteId }),
      ...(mock && {
        mockPin: { mockServerId: mock.mockId, mockVersion: mock.version },
        journeyBinding: { run: null, bearer: () => bearer },
      }),
    },
  );
  const { manager, serverNamesById, authorizedServerConfigs } = connection;
  try {
    const signal = c.req.raw.signal;
    await connectBenchmarkSkillTarget(
      manager,
      serverId,
      target,
      authorizedServerConfigs,
      signal,
    );
    if (!(await manager.ensureSkillsSupport(serverId)).active) {
      if (required)
        stale("The selected host and server must both support skills.");
      return initial;
    }
    if (preview) await verifyPreview(preview, manager);
    const observed = await observeBenchmarkSkillScope({
      manager,
      signal,
      target: {
        serverId,
        serverName: serverNamesById?.[serverId] ?? serverId,
        excludedUris: skillScope?.excludedUris ?? excludedSkillUris ?? [],
      },
      access: {
        environmentId,
        target,
        authorize: async () => {
          const current = await convex.query(plan, request);
          if (
            !current.skillDiscoveryEligible ||
            current.skillEndpointDigest !== skillEndpointDigest ||
            current.inputHash !== initial.inputHash
          )
            stale();
        },
      },
    });
    if (skillScope && !isDeepStrictEqual(observed, skillScope)) stale();
    const {
      skillDiscoveryEligible: _,
      skillEndpointDigest: approvedEndpoint,
      ...reviewed
    } = await convex.query(plan, {
      ...request,
      skillScope: observed,
    });
    if (
      reviewed.planHash !== initial.planHash ||
      approvedEndpoint !== skillEndpointDigest ||
      reviewed.requiresNarrowing ||
      !isDeepStrictEqual(reviewed.cells[0]?.preview, preview) ||
      !isDeepStrictEqual(reviewed.cells[0]?.mock, mock) ||
      !isDeepStrictEqual(reviewed.skillScope, observed)
    )
      stale();
    return reviewed;
  } catch (error) {
    c.req.raw.signal.throwIfAborted();
    if (error instanceof WebRouteError) throw error;
    stale(
      error instanceof BenchmarkSkillRefusal
        ? error.message
        : "Could not verify Journey skills. Check the connection and request a new plan.",
    );
  } finally {
    await manager.disconnectAllServers();
  }
}
