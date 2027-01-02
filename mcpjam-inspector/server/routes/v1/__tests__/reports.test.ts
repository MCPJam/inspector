import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";

/**
 * The v1 evaluation report routes (`reports.ts`): auth, the arguments each
 * reaches the backend with, how refusals become v1 responses, the clients
 * made from the Reports tab's hosts, and checkpoint 2's launch as the route
 * wires it (the launch's own cases are in `report-launch.test.ts`).
 *
 * Convex is mocked at `convex/browser`, so these prove what the route sends,
 * not that the backend takes it.
 */

const mocks = vi.hoisted(() => ({
  drain: { draining: false },
  query: vi.fn(),
  action: vi.fn(),
  mutation: vi.fn(),
  validateGuestToken: vi.fn(),
  launchSwarmRun: vi.fn(),
  startHostedConformanceRun: vi.fn(),
  authorizeServer: vi.fn(),
  runEphemeralConnection: vi.fn(),
  recordConnectInspectionRevision: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return mocks.query(...args);
    }
    action(...args: unknown[]) {
      return mocks.action(...args);
    }
    mutation(...args: unknown[]) {
      return mocks.mutation(...args);
    }
  },
}));
vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: mocks.validateGuestToken,
}));
vi.mock("../../../services/workos-client.js", () => ({
  getWorkOSClient: () => ({ apiKeys: { createValidation: vi.fn() } }),
}));
vi.mock("../../../services/identity.js", () => ({
  resolveUserByExternalId: vi.fn(),
}));
vi.mock("../../../services/workos-key-bindings.js", () => ({
  lookupWorkosKeyBinding: vi.fn(),
}));
vi.mock("../../../utils/v1-convex-token.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConvexBearerForRequest: async () => "convex-jwt",
  getBackgroundRunBearerForRequest: async () => async () => "run-jwt",
}));
vi.mock("../../../utils/server-canvas-rollout.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveServerCanvasRollout: async () => false,
}));
vi.mock("../../../services/lifecycle/drain.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lifecycle/drain.js")
    >();
  const real = actual.createDrainCoordinator();
  return {
    ...actual,
    serverDrain: { ...real, isDraining: () => mocks.drain.draining },
  };
});
vi.mock(
  "../../../services/swarm-launch/launch-swarm-run.js",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    launchSwarmRun: mocks.launchSwarmRun,
  }),
);
vi.mock("../../shared/conformance-runs.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startHostedConformanceRun: mocks.startHostedConformanceRun,
}));
vi.mock("../../web/auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeServer: mocks.authorizeServer,
  runEphemeralConnection: mocks.runEphemeralConnection,
}));
vi.mock(
  "../../../services/server-canvas/connect-hook.js",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    recordConnectInspectionRevision: mocks.recordConnectInspectionRevision,
  }),
);

import v1Routes from "../index.js";
import { logger } from "../../../utils/logger.js";

/** A Convex-shaped ID: 32 lowercase letters and digits. */
const cid = (prefix: string) => prefix.padEnd(32, "0");
const PROJECT = cid("prj1");
const OTHER_PROJECT = cid("prj2");
const SERVER = cid("srv1");
const REPORT = cid("rep1");
const GROUP = cid("grp1");
const BASE = `/api/v1/projects/${PROJECT}/reports`;
const SWARM_KEY = `report:${REPORT}:swarm`;
const CONFORMANCE_KEY = `report:${REPORT}:conformance`;

function report(overrides: Record<string, unknown> = {}) {
  return {
    reportId: REPORT,
    projectId: PROJECT,
    serverId: SERVER,
    productName: "Acme Notes",
    website: "https://notes.example.com",
    step: "goals_review",
    stepStartedAt: 1,
    stepAttempt: 0,
    failure: null,
    latestVersion: null,
    createdBy: cid("usr1"),
    createdAt: 1,
    updatedAt: 1,
    checkpoint: 2,
    history: [],
    approvals: [],
    cancellation: null,
    inventory: null,
    coverageSpend: null,
    waitingFor: null,
    runsSettledAt: null,
    selection: null,
    launch: null,
    endRevisionId: null,
    ...overrides,
  };
}

const SELECTION = {
  personaIds: [],
  goalIds: [cid("goal1")],
  environmentIds: [cid("env1")],
  sessionsPerGoal: 1,
  judgeModel: null,
  testAccount: true,
};
const LAUNCH = {
  launchedBy: cid("usr1"),
  swarmId: cid("swarm1"),
  swarmRunGroupId: GROUP,
  swarmIdempotencyKey: SWARM_KEY,
  conformanceIdempotencyKey: CONFORMANCE_KEY,
  conformanceRunId: null,
  launchRevisionId: null,
  launchedAt: null,
  error: null,
};

type Handler = (args: Record<string, unknown>) => unknown;
let queries: Record<string, Handler>;
let mutations: Record<string, Handler>;

const nameOf = (ref: unknown) =>
  typeof ref === "string"
    ? ref
    : getFunctionName(ref as FunctionReference<"query" | "mutation">);

function calls(mock: typeof mocks.query, name: string) {
  return mock.mock.calls
    .filter(([ref]) => nameOf(ref) === name)
    .map(([, args]) => args as Record<string, unknown>);
}

function request(
  method: string,
  path: string,
  opts: {
    body?: unknown;
    token?: string | null;
    headers?: Record<string, string>;
  } = {},
) {
  const { body, token = "tok", headers = {} } = opts;
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const refusal = (code: string, message = "Refused for a reason.") =>
  new ConvexError({ code, message });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.example.com";
  process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
  mocks.drain.draining = false;
  mocks.validateGuestToken.mockResolvedValue({ valid: false });
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  queries = {
    "reports:get": () => report(),
    "reports:list": () => [],
    "reports:listPage": () => ({ items: [], nextCursor: null }),
    "reports:listVersions": () => [],
    "servers:getProjectServers": () => [
      { _id: SERVER, name: "Acme Notes MCP" },
    ],
    "serverAttachments:listServerAttachments": () => [],
  };
  mutations = {
    "reports:create": () => report({ step: "coverage", checkpoint: null }),
    "reports:continueReport": () => report(),
    "reports:recordLaunch": ({ outcome }) =>
      report({
        step:
          (outcome as { status: string }).status === "launched"
            ? "running"
            : "launching",
        checkpoint: null,
        selection: SELECTION,
        launch: LAUNCH,
      }),
    "serverAttachments:createServerAttachment": () => ({ _id: cid("att1") }),
    "projectEnvironments:ensureAdhocEnvironment": ({ hostId }) => ({
      environment: { environmentId: `env${String(hostId).slice(3)}` },
      created: true,
    }),
  };
  mocks.query.mockImplementation(
    async (ref: unknown, args: Record<string, unknown>) => {
      const handler = queries[nameOf(ref)];
      if (!handler) throw new Error(`unexpected query ${nameOf(ref)}`);
      return handler(args);
    },
  );
  mocks.mutation.mockImplementation(
    async (ref: unknown, args: Record<string, unknown>) => {
      const handler = mutations[nameOf(ref)];
      if (!handler) throw new Error(`unexpected mutation ${nameOf(ref)}`);
      return handler(args);
    },
  );
  mocks.action.mockResolvedValue(report({ step: "published" }));
  mocks.launchSwarmRun.mockResolvedValue({
    status: 202,
    body: { swarmRunId: GROUP, launch: { state: "running" } },
  });
  mocks.authorizeServer.mockResolvedValue({ serverConfig: {} });
  mocks.startHostedConformanceRun.mockResolvedValue({ runId: cid("conf1") });
  mocks.runEphemeralConnection.mockImplementation(
    async (_c, body, _schema, fn) => fn({ manager: true }, body, {}),
  );
  mocks.recordConnectInspectionRevision.mockResolvedValue({
    canvas: false,
    revisionId: cid("rev1"),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("auth", () => {
  it("refuses a request with no bearer", async () => {
    const res = await request("GET", BASE, { token: null });
    expect(res.status).toBe(401);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("refuses a guest: reports are not on the guest allowlist", async () => {
    mocks.validateGuestToken.mockResolvedValue({ valid: true, guestId: "g_1" });
    const res = await request("POST", BASE, {
      token: "guest-jwt",
      body: {
        serverId: SERVER,
        productName: "Acme Notes",
        website: "https://notes.example.com",
      },
    });
    expect(res.status).toBe(401);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:projectId/reports", () => {
  const body = {
    serverId: SERVER,
    productName: "Acme Notes",
    website: "https://notes.example.com",
  };

  it("starts a report and answers 201 with it", async () => {
    const res = await request("POST", BASE, { body });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      reportId: REPORT,
      step: "coverage",
      versions: [],
      documentVersion: null,
      document: null,
    });
    expect(calls(mocks.mutation, "reports:create")).toEqual([
      { projectId: PROJECT, ...body },
    ]);
  });

  it("sends the Idempotency-Key header over a key in the body", async () => {
    await request("POST", BASE, {
      body: { ...body, idempotencyKey: "from-body" },
      headers: { "Idempotency-Key": "from-header" },
    });
    await request("POST", BASE, {
      body: { ...body, idempotencyKey: "from-body" },
    });
    expect(
      calls(mocks.mutation, "reports:create").map(
        (args) => args.idempotencyKey,
      ),
    ).toEqual(["from-header", "from-body"]);
  });

  it.each([
    ["an unknown field", { ...body, force: true }],
    ["a malformed server ID", { ...body, serverId: "srv_1" }],
    ["a missing website", { serverId: SERVER, productName: "Acme Notes" }],
  ])("refuses %s before calling the backend", async (_label, sent) => {
    const res = await request("POST", BASE, { body: sent });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it.each([
    ["the beta gate", "FEATURE_UNAVAILABLE", 403, "FORBIDDEN"],
    ["a guest account", "SIGN_IN_REQUIRED", 401, "UNAUTHORIZED"],
    ["a reused key", "CONFLICT", 409, "CONFLICT"],
    ["a bad website", "VALIDATION", 400, "VALIDATION_ERROR"],
  ])(
    "answers the backend's refusal of %s",
    async (_label, code, status, publicCode) => {
      mutations["reports:create"] = () => {
        throw refusal(code);
      };
      const res = await request("POST", BASE, { body });
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ code: publicCode });
    },
  );

  it("answers a masked failure 404 when the caller can't see the server", async () => {
    mutations["reports:create"] = () => {
      throw new Error("Server Error");
    };
    queries["servers:getProjectServers"] = () => [];
    const res = await request("POST", BASE, { body });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("answers 404 for a malformed project ID", async () => {
    const res = await request("POST", "/api/v1/projects/prj_1/reports", {
      body,
    });
    expect(res.status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});

describe("GET /projects/:projectId/reports/:reportId", () => {
  it("answers the report", async () => {
    const res = await request("GET", `${BASE}/${REPORT}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reportId: REPORT, versions: [] });
    expect(calls(mocks.query, "reports:get")).toEqual([{ reportId: REPORT }]);
  });

  it.each([
    ["a missing report", () => null],
    ["a report in another project", () => report({ projectId: OTHER_PROJECT })],
    [
      "a report the caller can't read",
      () => {
        throw new Error("Server Error");
      },
    ],
  ])("answers 404 for %s", async (_label, handler) => {
    queries["reports:get"] = handler;
    const res = await request("GET", `${BASE}/${REPORT}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      code: "NOT_FOUND",
      message:
        "This report was not found in this project. Check the report ID and try again.",
    });
  });

  it("answers 404 for a missing version", async () => {
    const res = await request("GET", `${BASE}/${REPORT}?version=2`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a version that isn't a whole number from 1", async () => {
    const res = await request("GET", `${BASE}/${REPORT}?version=0`);
    expect(res.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

describe("GET /projects/:projectId/reports", () => {
  it("lists the project's reports for one server", async () => {
    queries["reports:listPage"] = () => ({
      items: [report()],
      nextCursor: null,
    });
    const res = await request("GET", `${BASE}?serverId=${SERVER}&limit=5`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [report()] });
    expect(calls(mocks.query, "reports:listPage")).toEqual([
      { projectId: PROJECT, serverId: SERVER, limit: 5 },
    ]);
  });

  it("forwards a filtered cursor with the signed-in project and preserves a continuation on empty pages", async () => {
    queries["reports:listPage"] = () => ({
      items: [],
      nextCursor: "next+page",
    });
    const res = await request(
      "GET",
      `${BASE}?query=archive&cursor=prev%2Bpage&limit=20`,
    );
    expect(await res.json()).toEqual({ items: [], nextCursor: "next+page" });
    expect(calls(mocks.query, "reports:listPage")).toEqual([
      { projectId: PROJECT, query: "archive", cursor: "prev+page", limit: 20 },
    ]);
    expect(calls(mocks.query, "reports:list")).toEqual([]);
  });

  it("keeps the authorized first-page read on an earlier backend and refuses an unknown continuation", async () => {
    queries["reports:listPage"] = () => {
      throw new Error("Could not find public function for 'reports:listPage'");
    };
    queries["reports:list"] = () => [report()];
    const res = await request("GET", `${BASE}?query=notes`);
    expect(await res.json()).toEqual({ items: [report()] });
    expect(calls(mocks.query, "reports:list")).toEqual([
      { projectId: PROJECT },
    ]);
    const old = await request("GET", `${BASE}?cursor=old-page`);
    expect(old.status).toBe(400);
    expect(calls(mocks.query, "reports:list")).toHaveLength(1);
  });

  it("does not retry permission failures with the legacy reader", async () => {
    queries["reports:listPage"] = () => {
      throw refusal("FORBIDDEN");
    };
    const res = await request("GET", BASE);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(calls(mocks.query, "reports:list")).toEqual([]);
  });
  it.each([
    ["limit=0"],
    ["limit=101"],
    ["limit=2.5"],
    ["serverId=srv_1"],
    ["cursor="],
    ["query=" + "a".repeat(121)],
  ])("refuses %s", async (query) => {
    const res = await request("GET", `${BASE}?${query}`);
    expect(res.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:projectId/reports/:reportId/continue", () => {
  const continuePath = `${BASE}/${REPORT}/continue`;
  const goals = {
    personaIds: [],
    goalIds: [cid("goal1")],
    sessionsPerGoal: 1,
    testAccount: true,
  };
  /** A proposed draft, as `reports:get` returns it in `proposals.drafts`. */
  const draft = {
    draftId: "d1",
    featureIds: ["search-notes"],
    persona: { name: "Priya", role: "Support lead", notes: "" },
    goal: { goal: "Find last week's notes about the launch." },
    noMcpTool: true,
  };

  it("saves an incomplete goal selection without provisioning hosts or launching", async () => {
    const scope = { goals: { personaIds: [], goalIds: [], hostIds: [cid("host1")], sessionsPerGoal: 2 } };
    queries["reports:get"] = () => report({ planningRevision: 0, planning: null });
    mutations["reports:continueReport"] = () => report({ planningRevision: 1,
      planning: { step: "goals_review", ...scope, editedBy: cid("usr1"), editedAt: 2 } });
    const body = { step: "goals_review", action: "save", expectedPlanningRevision: 0, planning: scope };
    const res = await request("POST", continuePath, { body });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ planningRevision: 1, planning: scope });
    expect(calls(mocks.mutation, "reports:continueReport")).toEqual([{ ...body, projectId: PROJECT, reportId: REPORT }]);
    expect(calls(mocks.mutation, "projectEnvironments:ensureAdhocEnvironment")).toEqual([]);
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
    expect(mocks.startHostedConformanceRun).not.toHaveBeenCalled();
  });

  it("refuses a stale or missing revision before a host can be provisioned", async () => {
    const scope = { goals: { personaIds: [], goalIds: [cid("goal1")], hostIds: [cid("host1")], sessionsPerGoal: 2 } };
    queries["reports:get"] = () => report({ planningRevision: 3, planning: { step: "goals_review", ...scope } });
    for (const body of [
      { step: "goals_review", action: "approve", goals: { ...scope.goals, testAccount: true } },
      { step: "goals_review", action: "approve", expectedPlanningRevision: 2, testAccount: false },
      { step: "goals_review", action: "save", expectedPlanningRevision: 2, planning: scope },
    ]) {
      expect((await request("POST", continuePath, { body })).status).toBe(409);
    }
    expect(mocks.mutation).not.toHaveBeenCalled();
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("passes a fresh negative test-account answer and revision to the transition transaction", async () => {
    queries["reports:get"] = () => report({ planningRevision: 2, planning: { step: "goals_review" } });
    const body = { step: "goals_review", action: "approve", expectedPlanningRevision: 2, testAccount: false };
    expect((await request("POST", continuePath, { body })).status).toBe(200);
    expect(calls(mocks.mutation, "reports:continueReport")).toEqual([{ projectId: PROJECT, reportId: REPORT, ...body }]);
    expect(calls(mocks.mutation, "projectEnvironments:ensureAdhocEnvironment")).toEqual([]);
  });

  it("answers a checkpoint that launches nothing", async () => {
    queries["reports:get"] = () => report({ step: "inventory_review" });
    const inventory = {
      features: [
        {
          name: "Search notes",
          surface: "mcp",
          sources: [{ url: "https://notes.example.com/search" }],
        },
      ],
    };
    const res = await request("POST", continuePath, {
      body: { step: "inventory_review", action: "approve", inventory },
    });
    expect(res.status).toBe(200);
    expect(calls(mocks.mutation, "reports:continueReport")).toEqual([
      {
        reportId: REPORT,
        step: "inventory_review",
        action: "approve",
        inventory,
      },
    ]);
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("changes nothing on a report in another project", async () => {
    queries["reports:get"] = () => report({ projectId: OTHER_PROJECT });
    const res = await request("POST", continuePath, {
      body: { step: "goals_review", action: "cancel" },
    });
    expect(res.status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("reviews the frozen version and re-drafts without edits", async () => {
    queries["reports:get"] = () => report({ step: "report_review" });
    const review = { severities: [{ findingId: "f1", severity: "High" }] };
    await request("POST", continuePath, {
      body: { step: "report_review", action: "redraft", version: 2 },
    });
    await request("POST", continuePath, {
      body: { step: "report_review", action: "approve", version: 2, review },
    });
    const sent = calls(mocks.action, "reports/drafting:reviewVersion");
    expect(sent).toEqual([
      {
        reportId: REPORT,
        step: "report_review",
        action: "redraft",
        version: 2,
      },
      {
        reportId: REPORT,
        step: "report_review",
        action: "approve",
        version: 2,
        review,
      },
    ]);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it.each([
    ["report_review", "approve"],
    ["report_review", "redraft"],
    ["published", "redraft"],
  ] as const)(
    "refuses %s %s without the version reviewed",
    async (step, action) => {
      queries["reports:get"] = () => report({ step });
      const res = await request("POST", continuePath, {
        body: { step, action },
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(calls(mocks.action, "reports/drafting:reviewVersion")).toEqual(
        [],
      );
    },
  );

  it.each([
    [
      "both clients forms",
      { ...goals, environmentIds: [cid("env1")], hostIds: [cid("hst1")] },
    ],
    ["no clients", goals],
    [
      "more than 10 hosts",
      {
        ...goals,
        hostIds: Array.from({ length: 11 }, (_, i) => cid(`hst${i}`)),
      },
    ],
    [
      "a draft flag that isn't true or false",
      {
        ...goals,
        environmentIds: [cid("env1")],
        drafts: [{ ...draft, noMcpTool: "yes" }],
      },
    ],
  ])("refuses goals with %s", async (_label, sent) => {
    const res = await request("POST", continuePath, {
      body: { step: "goals_review", action: "approve", goals: sent },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("passes drafts with no existing goals to the backend as sent, which counts them", async () => {
    const sent = {
      ...goals,
      goalIds: [],
      drafts: [
        draft,
        {
          draftId: "d2",
          featureIds: ["share-notes"],
          persona: { personaId: cid("per1") },
          goal: { name: "Share a note", goal: "Share the launch notes." },
          noMcpTool: false,
        },
      ],
      environmentIds: [cid("env1")],
    };
    const res = await request("POST", continuePath, {
      body: { step: "goals_review", action: "approve", goals: sent },
    });
    expect(res.status).toBe(200);
    expect(calls(mocks.mutation, "reports:continueReport")).toEqual([
      {
        reportId: REPORT,
        step: "goals_review",
        action: "approve",
        goals: sent,
      },
    ]);
  });

  it("approves checkpoint 2 with clients made from hosts, then launches and records the runs", async () => {
    queries["serverAttachments:listServerAttachments"] = () => [
      { _id: cid("att9"), serverIds: [SERVER, cid("srv2")] },
      { _id: cid("att1"), serverIds: [SERVER] },
    ];
    mutations["reports:continueReport"] = () =>
      report({
        step: "launching",
        checkpoint: null,
        selection: SELECTION,
        launch: LAUNCH,
      });

    const res = await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, hostIds: [cid("hst1"), cid("hst2")] },
      },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ step: "running", versions: [] });
    expect(
      calls(mocks.mutation, "serverAttachments:createServerAttachment"),
    ).toEqual([]);
    expect(
      calls(mocks.mutation, "projectEnvironments:ensureAdhocEnvironment"),
    ).toEqual([
      {
        projectId: PROJECT,
        hostId: cid("hst1"),
        serverAttachmentId: cid("att1"),
      },
      {
        projectId: PROJECT,
        hostId: cid("hst2"),
        serverAttachmentId: cid("att1"),
      },
    ]);
    const [approval] = calls(mocks.mutation, "reports:continueReport");
    expect(approval).toEqual({
      reportId: REPORT,
      step: "goals_review",
      action: "approve",
      goals: {
        ...goals,
        environmentIds: [cid("env1"), cid("env2")],
      },
    });
    expect(mocks.recordConnectInspectionRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        hosted: true,
        projectId: PROJECT,
        serverId: SERVER,
        managerKey: SERVER,
        convexBearer: "convex-jwt",
      }),
    );
    expect(mocks.launchSwarmRun).toHaveBeenCalledWith(
      {
        projectId: PROJECT,
        request: {
          swarm: LAUNCH.swarmId,
          goals: [{ goalId: cid("goal1") }],
          iterations: 1,
          environmentIds: SELECTION.environmentIds,
          idempotencyKey: SWARM_KEY,
        },
      },
      expect.objectContaining({ bearerToken: "convex-jwt" }),
    );
    expect(mocks.startHostedConformanceRun).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultRunTimeoutSeconds: 300,
        convexToken: "convex-jwt",
        projectId: PROJECT,
        serverId: SERVER,
        externalRunId: CONFORMANCE_KEY,
      }),
    );
    expect(calls(mocks.mutation, "reports:recordLaunch")).toEqual([
      {
        reportId: REPORT,
        expectedAttempt: 0,
        outcome: {
          status: "launched",
          swarmRunGroupId: GROUP,
          conformanceRunId: cid("conf1"),
          launchRevisionId: cid("rev1"),
        },
      },
    ]);
  });

  it("makes the server's own group when the project has none, numbering a taken name", async () => {
    mutations["serverAttachments:createServerAttachment"] = ({ name }) => {
      if (name === "Acme Notes MCP")
        throw refusal("CONFLICT", "That name is taken.");
      return { _id: cid("att2") };
    };
    await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, hostIds: [cid("hst1")] },
      },
    });
    expect(
      calls(mocks.mutation, "serverAttachments:createServerAttachment"),
    ).toEqual([
      { projectId: PROJECT, name: "Acme Notes MCP", serverIds: [SERVER] },
      { projectId: PROJECT, name: "Acme Notes MCP (2)", serverIds: [SERVER] },
    ]);
    expect(
      calls(mocks.mutation, "projectEnvironments:ensureAdhocEnvironment"),
    ).toEqual([
      {
        projectId: PROJECT,
        hostId: cid("hst1"),
        serverAttachmentId: cid("att2"),
      },
    ]);
  });

  it("makes no clients for an answer the report can't take, and passes on the backend's refusal", async () => {
    queries["reports:get"] = () => report({ step: "launching" });
    mutations["reports:continueReport"] = () => {
      throw refusal(
        "CONFLICT",
        "This report is at launching, not goals_review.",
      );
    };
    const res = await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, hostIds: [cid("hst1")] },
      },
    });
    expect(res.status).toBe(409);
    expect(
      calls(mocks.mutation, "serverAttachments:createServerAttachment"),
    ).toEqual([]);
    expect(
      calls(mocks.mutation, "projectEnvironments:ensureAdhocEnvironment"),
    ).toEqual([]);
    expect(calls(mocks.mutation, "reports:continueReport")[0]).toMatchObject({
      goals: { environmentIds: [] },
    });
    expect(mocks.launchSwarmRun).not.toHaveBeenCalled();
  });

  it("refuses a launch while the server drains, before any write", async () => {
    mocks.drain.draining = true;
    const res = await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, hostIds: [cid("hst1")] },
      },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("still answers a cancel while the server drains", async () => {
    mocks.drain.draining = true;
    const res = await request("POST", continuePath, {
      body: { step: "goals_review", action: "cancel" },
    });
    expect(res.status).toBe(200);
    expect(calls(mocks.mutation, "reports:continueReport")).toHaveLength(1);
  });

  it("answers 200 with the launch error when the swarm run doesn't start", async () => {
    queries["reports:get"] = () =>
      report({ step: "launching", launch: LAUNCH });
    mutations["reports:continueReport"] = () =>
      report({
        step: "launching",
        checkpoint: null,
        selection: SELECTION,
        launch: LAUNCH,
      });
    mocks.launchSwarmRun.mockResolvedValue({
      status: 400,
      body: {
        error: {
          code: "VALIDATION_ERROR",
          message: "The goal Acme search is archived. Choose another goal.",
        },
      },
    });

    const res = await request("POST", continuePath, {
      body: { step: "launching", action: "retry" },
    });

    expect(res.status).toBe(200);
    expect(calls(mocks.mutation, "reports:recordLaunch")).toEqual([
      {
        reportId: REPORT,
        expectedAttempt: 0,
        outcome: {
          status: "failed",
          error: {
            code: "VALIDATION_ERROR",
            message:
              "Couldn't start the swarm run. The goal Acme search is archived. Choose another goal.",
          },
        },
      },
    ]);
    expect(mocks.startHostedConformanceRun).not.toHaveBeenCalled();
  });

  it("launches with no revision when the capture connection fails", async () => {
    mutations["reports:continueReport"] = () =>
      report({
        step: "launching",
        checkpoint: null,
        selection: SELECTION,
        launch: LAUNCH,
      });
    mocks.runEphemeralConnection.mockRejectedValue(
      new Error("connect ECONNREFUSED"),
    );
    const res = await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, environmentIds: [cid("env1")] },
      },
    });
    expect(res.status).toBe(200);
    expect(calls(mocks.mutation, "reports:recordLaunch")[0]).toMatchObject({
      outcome: { status: "launched", launchRevisionId: null },
    });
  });

  it("answers the backend's refusal to record the launch", async () => {
    mutations["reports:continueReport"] = () =>
      report({
        step: "launching",
        checkpoint: null,
        selection: SELECTION,
        launch: LAUNCH,
      });
    queries["reports:get"] = mutations["reports:continueReport"];
    mutations["reports:recordLaunch"] = () => {
      throw refusal("CONFLICT", "This report already launched other runs.");
    };
    const res = await request("POST", continuePath, {
      body: {
        step: "goals_review",
        action: "approve",
        goals: { ...goals, environmentIds: [cid("env1")] },
      },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "CONFLICT" });
  });
});
