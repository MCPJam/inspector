import { createHmac } from "node:crypto";
import { makeFunctionReference } from "convex/server";
import type { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { matchOptionsSchema } from "@/shared/eval-matching";
import { HOSTED_MODE } from "../../config.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { getServiceCredential } from "../service-credential.js";
import type { MockRunBinding } from "../mock/registry.js";
import { JOURNEY_REFERENCE_VERSION } from "./journey-reference-server.js";
import { runnerCapabilities } from "./runner-capabilities.js";
import {
  requireReviewedJourneyCapability,
  reviewedJourneyCapabilitySchema,
} from "./reviewed-journey-capability.js";

export const scriptedJourneySelectionSchema = z.strictObject({
  runner: z.literal("scripted-v1"),
  pins: z.tuple([
    z.strictObject({
      testCaseId: z.string().min(1),
      evalScenarioRevisionId: z.string().min(1),
    }),
  ]),
  runRole: z.literal("advisory").optional(),
});
export type ScriptedJourneySelection = z.infer<
  typeof scriptedJourneySelectionSchema
>;

export const hostedJourneySchema = z.strictObject({
  projectId: z.string().min(1),
  suiteId: z.string().min(1),
  environmentId: z.string().min(1),
  tests: z.tuple([]),
  suiteRerun: z.literal(true),
  caseIds: z.tuple([z.string().min(1)]),
  iterationOverride: z.literal(1),
  scenarioSelection: scriptedJourneySelectionSchema,
  idempotencyKey: z.string().min(1).max(256),
  matchOptionsOverride: matchOptionsSchema.optional(),
  reviewedCapability: reviewedJourneyCapabilitySchema.optional(),
});

type JourneyEstimateArgs = { journeyProjectId?: string } & Pick<
  z.infer<typeof hostedJourneySchema>,
  | "suiteId"
  | "environmentId"
  | "caseIds"
  | "iterationOverride"
  | "scenarioSelection"
>;
type JourneyStartArgs = JourneyEstimateArgs &
  Pick<
    z.infer<typeof hostedJourneySchema>,
    "idempotencyKey" | "matchOptionsOverride"
  >;

export const journeyReferenceSchema = z.object({
  serverId: z.string().min(1),
  version: z.literal(JOURNEY_REFERENCE_VERSION),
});
const capabilitySchema = z.union([
  z.object({ available: z.literal(true), mockId: z.string(), mockVersion: z.number().int().positive() }),
  z.object({ available: z.literal(true), reference: journeyReferenceSchema }),
]);
export const estimateJourneyLaunch = makeFunctionReference<
  "query",
  JourneyEstimateArgs,
  { journeyCapability?: z.infer<typeof capabilitySchema> }
>("testSuites:estimateSuiteRunCredits");

export const journeyMockRunSchema = z.object({
  runId: z.string().min(1),
  epoch: z.literal(1),
  version: z.number().int().positive(),
});

type ApiReview = {
  projectId: string;
  serverId: string;
  version: string;
  role: "required" | "advisory";
  threshold: number;
};
export type HostedJourneyLaunch = {
  apiReview?: ApiReview;
  subject: string;
  mockVersion: number;
  reference?: z.infer<typeof journeyReferenceSchema>;
  admissionClient: ConvexHttpClient;
  binding: MockRunBinding;
};

function hostedJourneyCredential(subject?: string) {
  const credential = getServiceCredential();
  if (!HOSTED_MODE || !subject || !credential) {
    throw new WebRouteError(
      403,
      ErrorCode.JOURNEY_ACCESS_DENIED,
      "Start this Journey as a member on hosted MCPJam.",
    );
  }
  return { credential, subject };
}

export function signJourneyLaunch(
  launch: Pick<HostedJourneyLaunch, "subject" | "mockVersion" | "reference" | "apiReview">,
  args: {
    suiteId: string;
    environmentId?: string;
    caseIds?: string[];
    iterationOverride?: number;
    scenarioSelection: ScriptedJourneySelection;
    idempotencyKey?: string;
    matchOptionsOverride?: object;
    expectedEnvironmentRevision?: number;
    expectedEnvironmentHostConfigId?: string;
    expectedEnvironmentServerIds?: string[];
  },
) {
  const { credential } = hostedJourneyCredential(launch.subject);
  const expiresAt = Date.now() + 30_000;
  const [pin] = args.scenarioSelection.pins;
  const matching =
    args.matchOptionsOverride &&
    JSON.stringify(
      Object.fromEntries(
        Object.entries(args.matchOptionsOverride)
          .filter(([, value]) => value !== undefined)
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    );
  const review = launch.apiReview;
  const requestKey = JSON.stringify([
    args.suiteId,
    args.environmentId,
    args.iterationOverride,
    args.caseIds,
    pin.testCaseId,
    pin.evalScenarioRevisionId,
    args.scenarioSelection.runRole,
    args.idempotencyKey,
    matching,
    ...(review ? ["api", review.projectId, review.serverId, review.version, review.role, review.threshold] : []),
  ]);
  const message = JSON.stringify([
    "mcpjam-scripted-journey-v1",
    launch.subject,
    requestKey,
    launch.mockVersion,
    expiresAt,
    args.expectedEnvironmentRevision,
    args.expectedEnvironmentHostConfigId,
    args.expectedEnvironmentServerIds,
    ...(launch.reference ? [launch.reference.serverId, launch.reference.version] : []),
  ]);
  return {
    ...(review && { apiReview: review }),
    mockVersion: launch.mockVersion,
    ...(launch.reference && { reference: launch.reference }),
    expiresAt,
    signature: createHmac("sha256", credential).update(message).digest("hex"),
  };
}

const journeyRefusalStatus = {
  JOURNEY_ACCESS_DENIED: 403,
  JOURNEY_STALE_PIN: 409,
  JOURNEY_UNSUPPORTED_LAUNCH: 400,
  JOURNEY_ISOLATION_UNAVAILABLE: 409,
  JOURNEY_ISOLATION_BUSY: 409,
  JOURNEY_REQUIRED_JUDGE_UNAVAILABLE: 409,
  IDEMPOTENCY_CONFLICT: 409,
} satisfies Partial<Record<ErrorCode, number>>;

function isJourneyRefusalCode(
  value: string,
): value is keyof typeof journeyRefusalStatus {
  return Object.hasOwn(journeyRefusalStatus, value);
}

export function asJourneyRefusal(error: unknown): WebRouteError | undefined {
  if (!(error instanceof ConvexError)) return;
  const data: unknown = error.data;
  if (
    !data ||
    typeof data !== "object" ||
    !("code" in data) ||
    typeof data.code !== "string" ||
    !("message" in data) ||
    typeof data.message !== "string"
  )
    return;
  if (data.code === "IDEMPOTENCY_REPLAY_STALE") {
    return new WebRouteError(409, ErrorCode.IDEMPOTENCY_CONFLICT, data.message);
  }
  if (!isJourneyRefusalCode(data.code)) return;
  return new WebRouteError(
    journeyRefusalStatus[data.code],
    data.code,
    data.message,
  );
}

export function unsupportedJourneyLaunch() {
  return new WebRouteError(
    400,
    ErrorCode.JOURNEY_UNSUPPORTED_LAUNCH,
    "Select one saved environment, one scripted Journey and one iteration.",
  );
}

export function missingJourneyIsolation() {
  return new WebRouteError(
    409,
    ErrorCode.JOURNEY_ISOLATION_UNAVAILABLE,
    "Couldn’t verify the approved server. Check its version and review the environment again.",
  );
}

const findJourneyRetry = makeFunctionReference<
  "query",
  { suiteId: string; idempotencyKey: string },
  { runId: string } | null
>("testSuites:findSuiteRunByIdempotencyKey");
const startJourney = makeFunctionReference<
  "mutation",
  JourneyStartArgs & {
    source?: "api";
    replayRunId: string;
    runnerCapabilities: string[];
    runtimeVenue: "hosted";
    journeyHostedProof: ReturnType<typeof signJourneyLaunch>;
  },
  { runId: string; suiteId: string; status: string; deduped: boolean }
>("testSuites:startTestSuiteRun");

async function replayJourneyLaunch(
  convex: ConvexHttpClient,
  subject: string,
  args: JourneyStartArgs,
  apiReview?: ApiReview,
) {
  const hit = await convex.query(findJourneyRetry, {
    suiteId: args.suiteId,
    idempotencyKey: args.idempotencyKey,
  });
  if (!hit) return;
  // The replayRunId fence prevents this shortcut from ever opening a target.
  // The replay-only proof does not claim a current mock version.
  return convex.mutation(startJourney, {
    ...args,
    ...(apiReview && { source: "api" as const }),
    replayRunId: hit.runId,
    runnerCapabilities: [...runnerCapabilities()],
    runtimeVenue: "hosted",
    journeyHostedProof: signJourneyLaunch({ subject, mockVersion: 1, apiReview }, args),
  });
}

export async function prepareHostedJourneyLaunch(
  convex: ConvexHttpClient,
  bearer: string,
  identity: string | undefined,
  request: z.infer<typeof hostedJourneySchema>,
  source: "api" | "ui" = "ui",
) {
  const { subject } = hostedJourneyCredential(identity);
  const {
    suiteId,
    environmentId,
    caseIds,
    iterationOverride,
    scenarioSelection,
    idempotencyKey,
    matchOptionsOverride,
  } = request;
  const estimate = {
    suiteId,
    environmentId,
    caseIds,
    iterationOverride,
    scenarioSelection,
  };
  const retryArgs = { ...estimate, idempotencyKey, matchOptionsOverride };
  const reviewed = request.reviewedCapability;
  if (source === "api" && !reviewed) throw unsupportedJourneyLaunch();
  const apiReview = source === "api" && reviewed ? {
    projectId: request.projectId,
    ...reviewed.goalCompletion,
    ...("reference" in reviewed ? reviewed.reference : { serverId: reviewed.mockId, version: String(reviewed.mockVersion) }),
  } : undefined;
  const replay = () => replayJourneyLaunch(convex, subject, retryArgs, apiReview);
  try {
    const retry = await replay();
    if (retry) return { retry };
    const readiness = await convex
      .query(estimateJourneyLaunch, apiReview ? { ...estimate, journeyProjectId: apiReview.projectId } : estimate)
      .then((fresh) => {
        requireReviewedJourneyCapability(
          request.reviewedCapability,
          fresh.journeyCapability,
        );
        return fresh;
      })
      .catch(async (error: unknown) => {
        if (asJourneyRefusal(error)?.code !== ErrorCode.JOURNEY_ISOLATION_BUSY)
          throw error;
        const concurrent = await replay();
        if (!concurrent) throw error;
        return { concurrent };
      });
    if ("concurrent" in readiness) return { retry: readiness.concurrent };
    const capability = capabilitySchema.safeParse(readiness.journeyCapability);
    if (!capability.success) throw missingJourneyIsolation();
    const target = capability.data;
    const journey: HostedJourneyLaunch = {
      apiReview,
      subject,
      ...("reference" in target
        ? { reference: target.reference, mockVersion: 1 }
        : { mockVersion: target.mockVersion }),
      admissionClient: convex,
      binding: { run: null, bearer: () => bearer },
    };
    return {
      journey,
      mockPin: "mockId" in target
        ? { mockServerId: target.mockId, mockVersion: target.mockVersion }
        : undefined,
    };
  } catch (error) {
    throw asJourneyRefusal(error) ?? error;
  }
}
