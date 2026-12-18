vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import * as tokens from "../../../utils/v1-convex-token.js";
import v1Routes from "../index.js";

const { mutation, query, setAuth } = vi.hoisted(() => ({
  mutation: vi.fn(),
  query: vi.fn(),
  setAuth: vi.fn(),
}));
vi.mock("../../../services/authkit-jwt.js", async (original) => ({
  ...(await original<typeof import("../../../services/authkit-jwt.js")>()),
  classifyAuthKitBearer: async (token: string) => ({
    kind: "verified",
    sub: "fixture-owner",
    ...(token === "fixture-agent" && { agent: { registrationId: "agent" } }),
  }),
}));
vi.mock("../../../services/agent-registration-caller.js", async (original) => ({
  ...(await original<typeof import("../../../services/agent-registration-caller.js")>()),
  resolveAgentRegistrationCaller: async () => ({
    ok: true,
    registrationId: "agent",
    workosUserId: "fixture-approver",
    mcpjamUserId: "member",
    mcpjamOrganizationId: "org",
  }),
}));
vi.mock("../../../services/signed-in-account.js", () => ({
  ensureSignedInAccount: async () => ({ kind: "existing" }),
}));
vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: vi.fn(async () => ({ valid: false })),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn(function () {
    return { mutation, query, setAuth };
  }),
}));

const projectId = "p".repeat(32);
const suiteId = "s".repeat(32);
const caseId = "c".repeat(32);
const revisionId = "r".repeat(32);
const journeyId = "j".repeat(32);
const scope = { projectId, suiteId };
const saved = { revisionId, scenarioId: "a".repeat(32), revision: 1 };
const bearer = "fixture-jwt";
const body = {
  journeyId,
  expectedHeadRevision: 0,
  idempotencyKey: "first-save",
  caseDefinition: {
    title: "Echo",
    steps: [{ id: "echo", kind: "prompt" as const, prompt: "Echo test" }],
  },
};

function client(token = bearer) {
  const app = new Hono().route("/api/v1", v1Routes);
  return new PlatformApiClient({
    baseUrl: "https://inspector.example/api/v1",
    getAuth: () => token,
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  });
}

beforeEach(() => {
  vi.stubEnv("CONVEX_URL", "https://fixture.convex.cloud");
  vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("projects the reviewed API Journey only on an authorized run read", async () => {
  const runId = "x".repeat(32);
  const goalCompletion = { role: "required", threshold: 0.8 };
  const run = {
    ...scope,
    _id: runId,
    status: "completed",
    source: "api",
    configSnapshot: {
      tests: [
        {
          testCaseId: caseId,
          evalScenarioRevisionId: revisionId,
          acceptancePolicy: { goalCompletion },
        },
      ],
    },
  };
  const api = client();
  const read = () => api.getEvalRun({ projectId, runId });
  query.mockResolvedValue(null).mockResolvedValueOnce({
    ...run,
    scriptedJourneyRequestKey: "reviewed",
  });
  expect((await read()).journey).toEqual({ caseId, revisionId, goalCompletion });
  expect(query).toHaveBeenCalledWith("testSuites:getTestSuiteRun", { runId });

  const reviewedJourneyPin = { testCaseId: caseId, evalScenarioRevisionId: revisionId };
  const benchmark = {
    ...run,
    benchmarkLaunch: { pins: [reviewedJourneyPin, { testCaseId: "ordinary" }] },
    configSnapshot: {
      tests: [
        { ...run.configSnapshot.tests[0], testCaseId: undefined, _id: caseId },
      ],
    },
  };
  query.mockResolvedValueOnce({ ...benchmark, reviewedJourneyPin });
  expect((await read()).journey).toEqual({ caseId, revisionId, goalCompletion });
  query.mockResolvedValueOnce(benchmark);
  expect(await read()).not.toHaveProperty("journey");
  query.mockResolvedValueOnce({
    ...benchmark,
    reviewedJourneyPin: { ...reviewedJourneyPin, testCaseId: "ordinary" },
  });
  expect(await read()).not.toHaveProperty("journey");

  query.mockResolvedValueOnce(run);
  expect(await read()).not.toHaveProperty("journey");

  query.mockRejectedValueOnce(
    new ConvexError({
      code: "JOURNEY_ACCESS_DENIED",
      message: "Ask a project member with Evals Preview access to launch this Journey.",
    }),
  );
  await expect(read()).rejects.toMatchObject({ status: 403 });
});

it("uses the calling bearer for scoped save, pin read, and adoption", async () => {
  mutation.mockResolvedValueOnce(saved).mockResolvedValueOnce({
    evalScenarioRevisionId: revisionId,
    revisionNumber: 5,
  });
  query.mockResolvedValue({ revisionNumber: 4 });
  const api = client();
  await expect(api.saveEvalJourney({ projectId, body })).resolves.toEqual(
    saved,
  );
  await expect(api.getEvalJourneyPin({ ...scope, caseId })).resolves.toEqual({
    caseId,
    revisionId: null,
    caseRevisionNumber: 4,
  });
  const adoption = {
    revisionId,
    previous: null,
    expectedCaseRevisionNumber: 4,
  };
  await expect(
    api.adoptEvalJourney({ ...scope, caseId, body: adoption }),
  ).resolves.toEqual({
    caseId,
    revisionId,
    caseRevisionNumber: 5,
  });
  expect(setAuth.mock.calls).toEqual([[bearer], [bearer], [bearer]]);
  expect(getFunctionName(mutation.mock.calls[0][0])).toBe(
    "testSuites:savePublicEvalJourney",
  );
  expect(mutation.mock.calls[0][1]).toEqual({ projectId, ...body });
  expect(query.mock.calls[0][1]).toEqual({
    testCaseId: caseId,
    journeyScope: scope,
    includeRevisionNumber: true,
  });
  expect(getFunctionName(mutation.mock.calls[1][0])).toBe(
    "testSuites:updateTestCase",
  );
  expect(mutation.mock.calls[1][1]).toEqual({
    testCaseId: caseId,
    adoptJourney: { ...adoption, scope },
  });
});

it("preserves revision IDs, page cursors and target organization refusals", async () => {
  const page = {
    items: [{ ...saved, journeyId, title: "Echo" }],
    nextCursor: "next",
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(page))
    .mockResolvedValueOnce(
      Response.json(
        {
          code: "FORBIDDEN",
          message: "Preview is disabled.",
          details: { feature: "evals-preview" },
        },
        { status: 403 },
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const api = client();
  await expect(
    api.listEvalJourneys({ projectId, cursor: "before", limit: 2 }),
  ).resolves.toEqual(page);
  await expect(
    api.getEvalJourneyRevision({ projectId, revisionId }),
  ).rejects.toMatchObject({
    status: 403,
    code: "FORBIDDEN",
    details: { feature: "evals-preview" },
  });
  const [listUrl, listOptions] = fetcher.mock.calls[0];
  expect(Object.fromEntries(new URL(listUrl).searchParams)).toEqual({
    projectId,
    limit: "2",
    cursor: "before",
  });
  expect(listOptions.headers.Authorization).toBe(`Bearer ${bearer}`);
  expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("revisionId")).toBe(
    revisionId,
  );
});

it("preserves stale-write conflicts and rejects private input before mutation", async () => {
  mutation.mockRejectedValueOnce(
    new ConvexError({ code: "CONFLICT", message: "Journey changed." }),
  );
  const api = client();
  await expect(api.saveEvalJourney({ projectId, body })).rejects.toMatchObject({
    status: 409,
    code: "CONFLICT",
  });
  const privateBody = { ...body, userPlan: "private plan" };
  await expect(
    api.saveEvalJourney({ projectId, body: privateBody }),
  ).rejects.toMatchObject({ status: 400 });
  expect(mutation).toHaveBeenCalledTimes(1);
});

it("refuses Journey selection on the ordinary run route before calling the backend", async () => {
  const app = new Hono().route("/api/v1", v1Routes);
  const response = await app.request(
    `/api/v1/projects/${projectId}/eval-runs`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ scenarioSelection: { runner: "scripted-v1" } }),
    },
  );
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    code: "FEATURE_NOT_SUPPORTED",
    details: { reason: "JOURNEY_UNSUPPORTED_LAUNCH" },
  });
  expect(query).not.toHaveBeenCalled();
  expect(mutation).not.toHaveBeenCalled();
});

it("keeps a scoped edit refusal distinct from a missing Benchmark case", async () => {
  const api = client();
  const adoption = {
    ...scope,
    caseId,
    body: { revisionId, previous: null, expectedCaseRevisionNumber: 4 },
  };
  const message = "Editing another member's work requires Team or Enterprise.";
  mutation.mockRejectedValueOnce(
    new ConvexError({
      code: "COLLABORATIVE_EDITING_REQUIRED",
      kind: "forbidden",
      message,
    }),
  );
  await expect(api.adoptEvalJourney(adoption)).rejects.toMatchObject({
    status: 403,
    code: "FORBIDDEN",
    message,
  });
  mutation.mockRejectedValueOnce(
    new ConvexError({
      code: "NOT_FOUND",
      message: "Benchmark case not found.",
    }),
  );
  await expect(api.adoptEvalJourney(adoption)).rejects.toMatchObject({
    status: 404,
    code: "NOT_FOUND",
  });
});

const selected = { suiteId, caseId, revisionId, environmentId: "e".repeat(32) };
const reviewedCapability = {
  available: true as const,
  mockId: "m".repeat(32),
  mockVersion: 1,
  goalCompletion: { role: "required" as const, threshold: 0.8 },
};
const confirmed = {
  ...selected,
  idempotencyKey: "launch-once",
  reviewedCapability: { ...reviewedCapability, selection: { projectId, ...selected } },
  confirmSpend: true as const,
};

it("rechecks a single disposable Journey against the approved Benchmark cell", async () => {
  const api = client();
  const body = { ...selected, testAccount: true as const };
  const pin = { testCaseId: caseId, evalScenarioRevisionId: revisionId };
  const plan = {
    pins: [pin],
    cases: [{ pin }],
    cells: [
      {
        ...pin,
        testAccount: "Test account 1",
        environmentId: selected.environmentId,
        maximumMicros: 0,
      },
    ],
    planHash: "a".repeat(64),
    inputHash: "b".repeat(64),
  };
  query.mockResolvedValueOnce(plan);
  const estimate = await api.estimateEvalJourney({ projectId, body });
  expect(estimate.journeyCapability).toMatchObject({
    testAccount: "Test account 1",
    maximumMicros: 0,
  });
  const launch = {
    ...body,
    reviewedCapability: estimate.journeyCapability,
    confirmSpend: true as const,
    allowanceId: "approved",
    idempotencyKey: "single",
  };
  query.mockResolvedValueOnce({ ...plan, inputHash: "c".repeat(64) });
  await expect(
    api.runEvalJourney({ projectId, body: launch }),
  ).rejects.toThrow();
  expect(query).toHaveBeenCalledTimes(2);
  query.mockResolvedValueOnce(plan).mockResolvedValueOnce({
    runs: [{ cellIndex: 0, runId: "prior", status: "completed" }],
  });
  await expect(
    api.runEvalJourney({ projectId, body: launch }),
  ).resolves.toEqual({
    suiteId,
    runId: "prior",
    status: "completed",
  });
  expect(query.mock.calls[3][1]).toMatchObject({
    request: {
      projectId,
      suiteId,
      caseIds: [caseId],
      environmentIds: [selected.environmentId],
      repetitions: 1,
    },
    pins: [pin],
    allowanceId: "approved",
    requestKey: "single",
  });
});

it("quotes exactly the selected pin once and preserves stale selection errors", async () => {
  const quote = { credits: 1, journeyCapability: reviewedCapability };
  query
    .mockResolvedValueOnce(quote)
    .mockRejectedValueOnce(
      new ConvexError({
        code: "JOURNEY_STALE_PIN",
        message: "Refresh the pin.",
      }),
    );
  const api = client();
  await expect(
    api.estimateEvalJourney({ projectId, body: selected }),
  ).resolves.toEqual({ ...quote, journeyCapability: confirmed.reviewedCapability });
  expect(query.mock.calls[0][1]).toEqual({
    suiteId,
    journeyProjectId: projectId,
    environmentId: selected.environmentId,
    iterationOverride: 1,
    caseIds: [caseId],
    scenarioSelection: {
      runner: "scripted-v1",
      pins: [{ testCaseId: caseId, evalScenarioRevisionId: revisionId }],
    },
  });
  await expect(
    api.estimateEvalJourney({ projectId, body: selected }),
  ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  expect(mutation).not.toHaveBeenCalled();
});

it("rejects unreviewed, unconfirmed and widened requests before preflight", async () => {
  for (const override of [
    { confirmSpend: false },
    { reviewedCapability: null },
    { iterationOverride: 2 },
    { source: "ui" },
    { caseIds: [] },
    { tests: [] },
  ]) {
    const app = new Hono().route("/api/v1", v1Routes);
    const res = await app.request(
      `/api/v1/projects/${projectId}/eval-journeys/run`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...confirmed, ...override }),
      },
    );
    expect(res.status).toBe(400);
  }
  expect(query).not.toHaveBeenCalled();
  expect(mutation).not.toHaveBeenCalled();
});

it("refuses a review from another pin before retry or spend", async () => {
  await expect(client().runEvalJourney({
    projectId,
    body: { ...confirmed, revisionId: "v".repeat(32) },
  })).rejects.toMatchObject({ status: 409, details: { reason: "JOURNEY_STALE_PIN" } });
  expect(query).not.toHaveBeenCalled();
  expect(mutation).not.toHaveBeenCalled();
});

it("distinguishes changed grading from a stale case pin", async () => {
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-credential");
  query.mockResolvedValueOnce(null).mockResolvedValueOnce({
    journeyCapability: {
      ...reviewedCapability,
      goalCompletion: { role: "required", threshold: 0.7 },
    },
  });
  await expect(client().runEvalJourney({ projectId, body: confirmed }))
    .rejects.toMatchObject({
      status: 409,
      details: { reason: "JOURNEY_CAPABILITY_CHANGED" },
    });
  expect(mutation).not.toHaveBeenCalled();
});

it.each([bearer, "fixture-agent"])("replays as %s without opening another connection", async (token) => {
  if (token === "fixture-agent") {
    vi.spyOn(tokens, "getConvexBearerForRequest").mockResolvedValue("delegated");
  }
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-credential");
  const runId = "u".repeat(32);
  query.mockResolvedValueOnce({ runId });
  mutation.mockResolvedValueOnce({
    runId,
    suiteId,
    status: "completed",
    deduped: true,
  });
  const api = client(token);
  await expect(
    api.runEvalJourney({ projectId, body: confirmed }),
  ).resolves.toEqual({ runId, suiteId, status: "completed" });
  expect(mutation.mock.calls[0][1]).toMatchObject({
    source: "api",
    replayRunId: runId,
    journeyHostedProof: {
      apiReview: {
        projectId,
        serverId: reviewedCapability.mockId,
        role: "required",
        threshold: 0.8,
        version: "1",
      },
    },
  });
});

it("uses scoped Benchmark operations without forwarding unreviewed launch fields", async () => {
  vi.spyOn(tokens, "getConvexBearerForRequest").mockResolvedValue("delegated");
  const api = client("fixture-agent");
  mutation.mockResolvedValueOnce(caseId);
  await expect(
    api.pinEvalBenchmarkJourney({ projectId, body: { suiteId, revisionId } }),
  ).resolves.toEqual({ caseId });
  expect(getFunctionName(mutation.mock.calls[0][0])).toBe(
    "testSuites:addJourney",
  );
  expect(mutation.mock.calls[0][1]).toEqual({
    ...scope,
    revisionId,
    publicApi: true,
  });
  const plan = {
    planHash: "a".repeat(64),
    inputHash: "b".repeat(64),
    pins: [{ testCaseId: caseId, evalScenarioRevisionId: revisionId }],
  };
  const request = { suiteId, repetitions: 2 };
  query.mockResolvedValueOnce(plan);
  expect(await api.planEvalBenchmark({ projectId, body: request })).toEqual(
    plan,
  );
  expect(getFunctionName(query.mock.calls[0][0])).toBe(
    "testSuites:planBenchmark",
  );
  const review = {
    ...plan,
    requestKey: "MCPJam-retry",
    allowanceId: "approved",
  };
  const progress = {
    ...plan,
    complete: false,
    runs: [{ cellIndex: 0, runId: "running", status: "running" }],
    excluded: [],
  };
  query.mockResolvedValueOnce(progress);
  expect(
    await api.runEvalBenchmark({
      projectId,
      body: { ...request, ...review, confirmSpend: true },
    }),
  ).toEqual(progress);
  expect(query.mock.calls[1][1]).toMatchObject({
    ...review,
    request: { projectId, ...request },
  });
  expect(mutation).toHaveBeenCalledTimes(1);
});

it("returns a narrowing conflict without starting a Benchmark", async () => {
  const reason = "BENCHMARK_NARROWING_REQUIRED";
  query.mockRejectedValueOnce(new ConvexError({ code: reason }));
  await expect(client().runEvalBenchmark({
    projectId,
    body: {
      suiteId,
      repetitions: 1,
      planHash: "a".repeat(64),
      inputHash: "b".repeat(64),
      pins: [{ testCaseId: caseId }],
      requestKey: "review",
      allowanceId: "allowance",
      confirmSpend: true,
    },
  })).rejects.toMatchObject({
    status: 409,
    code: "CONFLICT",
    details: { reason },
  });
  expect(mutation).not.toHaveBeenCalled();
});

const accountScope = {
  ...scope,
  environmentId: "e".repeat(32),
  personaId: "a".repeat(32),
};
const serverId = "b".repeat(32);
const choice = { connectionId: "d".repeat(32), label: "Test buyer" };

it("reads only display facts and binds or clears one server as the delegated caller", async () => {
  vi.spyOn(tokens, "getConvexBearerForRequest").mockResolvedValue("delegated");
  const api = client("fixture-agent");
  const server = {
    serverId,
    serverName: "Orders",
    choices: [choice],
    selected: choice,
    status: "ready",
  };
  query.mockResolvedValueOnce({
    canEdit: true,
    servers: [{ ...server, selected: { ...choice, scopes: ["internal"] } }],
    authorizationDigest: "internal",
  });
  expect(await api.getEvalPersonaAccounts(accountScope)).toEqual({
    canEdit: true,
    servers: [server],
  });
  expect(getFunctionName(query.mock.calls[0][0])).toBe(
    "testSuiteAccountSelections:getPersonaAccounts",
  );
  expect(query.mock.calls[0][1]).toEqual(accountScope);
  mutation.mockResolvedValue(null);
  for (const connectionId of [choice.connectionId, null]) {
    const args = { ...accountScope, serverId, connectionId };
    expect(await api.setEvalPersonaAccount(args)).toEqual({ updated: true });
    expect(getFunctionName(mutation.mock.lastCall?.[0])).toBe(
      "testSuiteAccountSelections:setPersonaAccount",
    );
    expect(mutation.mock.lastCall?.[1]).toEqual(args);
  }
  expect(setAuth.mock.calls).toEqual([["delegated"], ["delegated"], ["delegated"]]);
});

it("rejects supplied labels, implicit clears and caller overrides before mutation", async () => {
  const app = new Hono().route("/api/v1", v1Routes);
  const { personaId, environmentId } = accountScope;
  const path = `/api/v1/projects/${projectId}/eval-suites/${suiteId}/environments/${environmentId}/personas/${personaId}/accounts`;
  for (const body of [
    { serverId, ...choice },
    { serverId },
    { serverId, connectionId: null, projectId },
    { serverId, connectionId: null, userId: "another" },
  ]) {
    const response = await app.request(path, {
      method: "PUT",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
  }
  expect(mutation).not.toHaveBeenCalled();
});

it.each([
  {
    refusal: {
      kind: "forbidden",
      refusal: "membership",
      message: "Access denied.",
    },
    status: 403,
  },
  {
    refusal: {
      kind: "forbidden",
      action: "suite.edit",
      message: "Insufficient permissions.",
    },
    status: 403,
  },
  {
    refusal: {
      code: "PERSONA_ACCOUNT_UNAVAILABLE",
      message: "The test account is unavailable or changed.",
    },
    status: 400,
  },
])(
  "returns $status on a refused read or write without fallback",
  async ({ refusal, status }) => {
    const api = client();
    query.mockRejectedValueOnce(new ConvexError(refusal));
    mutation.mockRejectedValueOnce(new ConvexError(refusal));
    await expect(
      api.getEvalPersonaAccounts(accountScope),
    ).rejects.toMatchObject({ status });
    await expect(
      api.setEvalPersonaAccount({
        ...accountScope,
        serverId,
        connectionId: choice.connectionId,
      }),
    ).rejects.toMatchObject({ status });
    expect(query).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledTimes(1);
  },
);
