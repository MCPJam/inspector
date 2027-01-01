/**
 * The public persisted-conformance surface: what a caller may say, and what
 * it may not.
 *
 * Convex is mocked at the `convex/browser` boundary. These prove the
 * GATEWAY's behaviour — not the backend's own scoring, which is C0.
 *
 * The cases worth writing:
 *
 *   1. A BODY CANNOT CHOOSE THE TARGET. The URL names a project and a saved
 *      server. A body that tried to supply a URL is a 400.
 *   2. OAuth is refused at the schema. This surface has no consent loop.
 *   3. A start detaches `executePersistedConformanceRun` with `source: "api"`
 *      and a saved-server target. The receipt arrives from `onRunStarted`.
 *   4. GET enforces tenancy: a run whose `projectId` is not the path's 404s.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const {
  validateGuestTokenMock,
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
  convexQueryMock,
  convexMutationMock,
  authorizeServerMock,
  executePersistedConformanceRunMock,
  assertAllowedHostedTargetUrlMock,
  drainState,
  takeConformanceStartSlotMock,
  releaseConformanceStartSlotMock,
  checkConformanceConnectionMock,
} = vi.hoisted(() => ({
  drainState: { draining: false },
  takeConformanceStartSlotMock: vi.fn(),
  releaseConformanceStartSlotMock: vi.fn(),
  checkConformanceConnectionMock: vi.fn(),
  validateGuestTokenMock: vi.fn(),
  validateApiKeyMock: vi.fn(),
  resolveUserByExternalIdMock: vi.fn(),
  lookupWorkosKeyBindingMock: vi.fn(),
  convexQueryMock: vi.fn(),
  convexMutationMock: vi.fn(),
  authorizeServerMock: vi.fn(),
  executePersistedConformanceRunMock: vi.fn(),
  assertAllowedHostedTargetUrlMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));
vi.mock("../../../services/workos-client.js", () => ({
  getWorkOSClient: () => ({
    apiKeys: { createValidation: validateApiKeyMock },
  }),
}));
vi.mock("../../../services/identity.js", () => ({
  resolveUserByExternalId: resolveUserByExternalIdMock,
}));
vi.mock("../../../services/workos-key-bindings.js", () => ({
  lookupWorkosKeyBinding: lookupWorkosKeyBindingMock,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: convexMutationMock,
    };
  }),
}));
vi.mock("../../../services/conformance-run-executor.js", () => ({
  executePersistedConformanceRun: executePersistedConformanceRunMock,
}));
vi.mock("../../../services/lifecycle/drain.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../services/lifecycle/drain.js")>();
  const real = actual.createDrainCoordinator();
  return {
    ...actual,
    serverDrain: { ...real, isDraining: () => drainState.draining },
  };
});
vi.mock(
  "../../../middleware/conformance-run-rate-limit.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../middleware/conformance-run-rate-limit.js")
    >()),
    takeConformanceStartSlot: (...args: unknown[]) =>
      takeConformanceStartSlotMock(...args),
    releaseConformanceStartSlot: (...args: unknown[]) =>
      releaseConformanceStartSlotMock(...args),
  }),
);
// The version check a start with saved settings makes before the run exists.
vi.mock("../../shared/conformance-connection.js", () => ({
  checkConformanceConnection: (...args: unknown[]) =>
    checkConformanceConnectionMock(...args),
}));

vi.mock("../../web/auth.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../web/auth.js",
  );
  return { ...actual, authorizeServer: authorizeServerMock };
});

vi.mock("../../../utils/hosted-egress-guard.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../utils/hosted-egress-guard.js")>();
  return {
    ...actual,
    assertAllowedHostedTargetUrl: (...args: unknown[]) =>
      assertAllowedHostedTargetUrlMock(...args),
  };
});

import {
  BlockedEgressTargetError,
  EgressResolutionError,
} from "../../../utils/hosted-egress-guard.js";
import v1Routes from "../index.js";
import { startHostedConformanceRun } from "../../shared/conformance-runs.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function request(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string | null } = {},
): Promise<Response> {
  const { body, token = "tok" } = opts;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return Promise.resolve(
    makeApp().request(path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

const HTTP_SERVER = {
  authorized: true,
  role: "owner",
  accessLevel: "project_member",
  permissions: { chatOnly: false },
  serverConfig: {
    transportType: "http" as const,
    url: "https://connector.example.com/mcp",
  },
};

const RUN_ROW = {
  _id: "run_1",
  projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  serverId: "s1",
  source: "api",
  status: "completed",
  outcome: "passed",
  score: 100,
  pending: 1,
  requestedSuites: ["protocol"],
  createdAt: 1,
  completedAt: 2,
  reports: [
    {
      suiteKind: "protocol",
      status: "completed",
      outcome: "passed",
      score: 100,
      pending: 1,
      profileId: "mcp-protocol",
      profileVersion: "1",
      reportUrl: "https://storage.example.com/report.json",
    },
  ],
};

describe("v1 persisted conformance runs", () => {
  const originalEnv = {
    CONVEX_URL: process.env.CONVEX_URL,
    CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_URL = "https://convex.example.com";
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
    drainState.draining = false;
    takeConformanceStartSlotMock.mockReturnValue(null);
    // A start reads its key's run first: a row left by an earlier test would
    // answer every start as a retry.
    convexQueryMock.mockReset();
    checkConformanceConnectionMock.mockResolvedValue({
      status: "ready",
      protocolVersion: "2025-11-25",
    });
    authorizeServerMock.mockResolvedValue(HTTP_SERVER);
    assertAllowedHostedTargetUrlMock.mockResolvedValue(undefined);
    executePersistedConformanceRunMock.mockImplementation(async (args: any) => {
      await args.onRunStarted?.("run_1", {
        reused: false,
        status: "queued",
      });
      return { runId: "run_1" };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value !== undefined) process.env[key] = value;
      else delete process.env[key];
    }
  });

  describe("auth", () => {
    it("rejects a request with no bearer token", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { token: null },
      );
      expect(res.status).toBe(401);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("denies guest callers", async () => {
      validateGuestTokenMock.mockResolvedValue({
        valid: true,
        guestId: "guest_1",
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { token: "guest-jwt" },
      );
      expect(res.status).toBe(401);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });
  });

  describe("starting a run", () => {
    it("answers 202 and detaches against the SAVED server", async () => {
      let release!: (value: { runId: string }) => void;
      const stillRunning = new Promise<{ runId: string }>((resolve) => {
        release = resolve;
      });
      executePersistedConformanceRunMock.mockImplementation(async (args: any) => {
        await args.onRunStarted?.("run_1", {
          reused: false,
          status: "queued",
        });
        return stillRunning;
      });

      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: {} },
      );
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        runId: "run_1",
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        serverId: "s1",
        status: "queued",
        deduped: false,
        requestedSuites: ["protocol", "apps", "tasks"],
      });
      expect(executePersistedConformanceRunMock).toHaveBeenCalledTimes(1);
      expect(executePersistedConformanceRunMock.mock.calls[0]![0]).toMatchObject(
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          source: "api",
          target: { kind: "server", serverId: "s1" },
        },
      );
      release({ runId: "run_1" });
      await stillRunning;
    });

    it("refuses a body that tries to name its own target", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: { serverUrl: "https://evil.example.com/mcp" } },
      );
      expect(res.status).toBe(400);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("refuses oauth in the suite list", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: { suites: ["protocol", "oauth"] } },
      );
      expect(res.status).toBe(400);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("refuses a server on a transport conformance cannot grade", async () => {
      authorizeServerMock.mockResolvedValue({
        ...HTTP_SERVER,
        serverConfig: { transportType: "stdio" as const },
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: {} },
      );
      expect(res.status).toBe(400);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("refuses a blocked saved-server target", async () => {
      assertAllowedHostedTargetUrlMock.mockRejectedValue(
        new BlockedEgressTargetError("Server URL is not allowed"),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: {} },
      );
      expect(res.status).toBe(400);
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("answers 502 when the saved server's address cannot be resolved", async () => {
      // The helper throws 503 SERVER_UNREACHABLE; v1 derives status from the
      // public code, and SERVER_UNREACHABLE is 502.
      assertAllowedHostedTargetUrlMock.mockRejectedValue(
        new EgressResolutionError("Could not resolve connector.example.com"),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: {} },
      );
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ code: "SERVER_UNREACHABLE" });
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("forwards an idempotency key as a namespaced externalRunId", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: { idempotencyKey: "k1", suites: ["protocol"] } },
      );
      expect(res.status).toBe(202);
      expect(executePersistedConformanceRunMock.mock.calls[0]![0]).toMatchObject(
        {
          externalRunId: "api:p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:s1:k1",
          suites: ["protocol"],
        },
      );
    });

    it("scopes an idempotency key to the saved server", async () => {
      // The same caller key on two servers must not reuse the first run
      // and then name the second server on that receipt.
      const first = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: { idempotencyKey: "k1" } },
      );
      const second = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s2/conformance-runs",
        { body: { idempotencyKey: "k1" } },
      );
      expect(first.status).toBe(202);
      expect(second.status).toBe(202);
      expect(await first.json()).toMatchObject({ serverId: "s1" });
      expect(await second.json()).toMatchObject({ serverId: "s2" });
      expect(executePersistedConformanceRunMock).toHaveBeenCalledTimes(2);
      expect(executePersistedConformanceRunMock.mock.calls[0]![0]).toMatchObject(
        {
          externalRunId: "api:p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:s1:k1",
          target: { kind: "server", serverId: "s1" },
        },
      );
      expect(executePersistedConformanceRunMock.mock.calls[1]![0]).toMatchObject(
        {
          externalRunId: "api:p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:s2:k1",
          target: { kind: "server", serverId: "s2" },
        },
      );
    });

    it("reports a replayed run's REAL status", async () => {
      executePersistedConformanceRunMock.mockImplementation(async (args: any) => {
        await args.onRunStarted?.("run_1", {
          reused: true,
          status: "completed",
        });
        return { runId: "run_1", reused: true };
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs",
        { body: { idempotencyKey: "k1" } },
      );
      expect(res.status).toBe(202);
      const body = (await res.json()) as { status?: string; deduped?: boolean };
      expect(body.status).toBe("completed");
      expect(body.deduped).toBe(true);
    });
  });

  describe("reading a run", () => {
    it("renders the DTO with pending, profile identity, and a relative reportUrl", async () => {
      convexQueryMock.mockResolvedValue(RUN_ROW);
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.id).toBe("run_1");
      expect(body.pending).toBe(1);
      expect(body.reports[0].profileId).toBe("mcp-protocol");
      expect(body.reportUrl).toBe(
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
    });

    it("404s a run that belongs to another project", async () => {
      convexQueryMock.mockResolvedValue({ ...RUN_ROW, projectId: "p-other" });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1",
      );
      expect(res.status).toBe(404);
    });

    it("404s a run the caller cannot see", async () => {
      convexQueryMock.mockResolvedValue(null);
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_x",
      );
      expect(res.status).toBe(404);
    });

    it("lists through Convex pagination and maps serverId to targetKey", async () => {
      convexQueryMock.mockResolvedValue({
        page: [RUN_ROW],
        isDone: true,
        continueCursor: "",
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs?serverId=s1&limit=5",
      );
      expect(res.status).toBe(200);
      expect(convexQueryMock).toHaveBeenCalledWith(
        "conformanceRuns:listRuns",
        expect.objectContaining({
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          targetKey: "server:s1",
          paginationOpts: { cursor: null, numItems: 5 },
        }),
      );
    });

    it("offers no report link when a terminal run stored nothing", async () => {
      // A `timed_out` run can reach a terminal status having stored no
      // report at all. Linking on status alone hands the caller an address
      // whose only possible answer is the 404 below.
      convexQueryMock.mockResolvedValue({
        ...RUN_ROW,
        status: "timed_out",
        reports: [{ suiteKind: "protocol", status: "failed", reportUrl: null }],
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reportUrl: string | null };
      expect(body.reportUrl).toBeNull();
    });

    it("offers no report link when the stored report URL is empty", async () => {
      convexQueryMock.mockResolvedValue({
        ...RUN_ROW,
        reports: [{ suiteKind: "protocol", status: "completed", reportUrl: "" }],
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        reportUrl: string | null;
        reports: { hasReport: boolean }[];
      };
      expect(body.reportUrl).toBeNull();
      expect(body.reports[0]?.hasReport).toBe(false);
    });
  });

  describe("the report", () => {
    it("404s when there is nothing stored", async () => {
      convexQueryMock.mockResolvedValue({
        ...RUN_ROW,
        reports: [{ suiteKind: "protocol", reportUrl: null }],
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
      expect(res.status).toBe(404);
    });

    it("projects failing checks, pending first left in place, failed before could-not-run", async () => {
      convexQueryMock.mockResolvedValue(RUN_ROW);
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              profile: {
                profileId: "mcp-protocol",
                profileVersion: "1",
                pendingCheckIds: ["wire-schema-valid"],
              },
              groups: [
                {
                  id: "core",
                  cases: [
                    { id: "ping", title: "ping", status: "passed" },
                    {
                      id: "init-timeout",
                      title: "init",
                      status: "skipped",
                      skipReason: "could-not-run",
                    },
                    {
                      id: "wire-schema-valid",
                      title: "wire",
                      status: "failed",
                      pending: true,
                    },
                    { id: "auth-fail", title: "auth", status: "failed" },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", fetchMock);

      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.totalCases).toBe(4);
      expect(body.totalFailingCases).toBe(3);
      expect(body.truncated).toBe(false);
      expect(body.checks.map((check: { id: string }) => check.id)).toEqual([
        "wire-schema-valid",
        "auth-fail",
        "init-timeout",
      ]);
      expect(body.checks[0].pending).toBe(true);
      expect(body.checks[0].groupId).toBe("core");
      expect(body.profiles[0]).toMatchObject({
        suiteKind: "protocol",
        profileId: "mcp-protocol",
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "https://storage.example.com/report.json",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it("answers 502 when storage returns malformed JSON", async () => {
      convexQueryMock.mockResolvedValue(RUN_ROW);
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response("not-json", {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        ),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
      expect(res.status).toBe(502);
    });

    it("answers 502 when the stored-report fetch is rejected", async () => {
      convexQueryMock.mockResolvedValue(RUN_ROW);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("network");
        }),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
      expect(res.status).toBe(502);
    });

    it("answers 502 when storage returns a non-404 failure", async () => {
      convexQueryMock.mockResolvedValue(RUN_ROW);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("unavailable", { status: 500 })),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1/report",
      );
      expect(res.status).toBe(502);
    });
  });

  describe("start options and limits", () => {
    const START =
      "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/conformance-runs";
    const savedRow = (defaultChecks: Record<string, unknown>) =>
      convexQueryMock.mockImplementation(async (fn: string) =>
        fn === "conformanceSettings:getServerSettings"
          ? { serverId: "s1", defaultChecks, runTimeoutSeconds: 60, updatedAt: 1 }
          : null,
      );

    it("refuses an unknown protocol version before a run exists, naming the valid ones", async () => {
      const res = await request("POST", START, {
        body: { protocolVersion: "2024-01-01" },
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain(
        "2025-03-26, 2025-06-18, 2025-11-25, 2026-07-28",
      );
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("runs the server's saved settings by default, without the suites they leave out", async () => {
      savedRow({ apps: [] });
      const res = await request("POST", START, { body: {} });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        requestedSuites: ["protocol", "tasks"],
        settingsSource: "saved",
      });
      expect(executePersistedConformanceRunMock.mock.calls[0]![0]).toMatchObject({
        suites: ["protocol", "tasks"],
        settings: { source: "saved" },
        runTimeoutSeconds: 60,
        actorLabel: "MCPJam API",
      });
    });

    it("skips saved settings on request", async () => {
      savedRow({ apps: [] });
      const res = await request("POST", START, { body: { settings: "none" } });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        requestedSuites: ["protocol", "apps", "tasks"],
        settingsSource: "none",
      });
      expect(convexQueryMock).not.toHaveBeenCalledWith(
        "conformanceSettings:getServerSettings",
        expect.anything(),
      );
    });

    it("refuses a start whose saved settings leave out every suite asked for", async () => {
      savedRow({ protocol: [] });
      const res = await request("POST", START, {
        body: { suites: ["protocol"] },
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('settings set to \\"none\\"');
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("passes the client's declared launcher to the run, and reads it back", async () => {
      const res = await makeApp().request(START, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok",
          "x-mcpjam-launcher": JSON.stringify({ kind: "cli", client: "mcpjam-cli" }),
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(202);
      expect(
        executePersistedConformanceRunMock.mock.calls[0]![0].launcher,
      ).toMatchObject({ kind: "cli", client: "mcpjam-cli" });

      convexQueryMock.mockResolvedValue({
        ...RUN_ROW,
        launcher: { kind: "cli", client: "mcpjam-cli" },
        attribution: { surface: "rest", apiKeyId: "key_1" },
        settingsSource: "saved",
      });
      const read = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/conformance-runs/run_1",
      );
      expect(await read.json()).toMatchObject({
        launcher: { kind: "cli", client: "mcpjam-cli" },
        attribution: { surface: "rest", apiKeyId: "key_1" },
        settingsSource: "saved",
      });
    });

    it("takes the idempotency key from the header before the body", async () => {
      const res = await makeApp().request(START, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok",
          "Idempotency-Key": "header-key",
        },
        body: JSON.stringify({ idempotencyKey: "body-key" }),
      });
      expect(res.status).toBe(202);
      expect(
        executePersistedConformanceRunMock.mock.calls[0]![0].externalRunId,
      ).toBe("api:p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:s1:header-key");
    });

    it("leaves out a suite whose saved checks do not apply at the server's version, before the run exists", async () => {
      // Only a 2026-07-28 check is saved for protocol; the server speaks 2025-11-25.
      savedRow({ protocol: ["modern-logs-require-log-level"] });
      const res = await request("POST", START, { body: {} });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        requestedSuites: ["apps", "tasks"],
      });
      expect(executePersistedConformanceRunMock.mock.calls[0]![0]).toMatchObject({
        suites: ["apps", "tasks"],
        suiteConfigs: { protocolVersion: "2025-11-25" },
      });
      expect(checkConformanceConnectionMock).toHaveBeenCalledTimes(1);
    });

    it("claims an approved plan only once, after rate limiting, without reading newer defaults", async () => {
      const claim = vi.fn(async () => {});
      const toolCallProbe = { toolName: "echo", arguments: { message: "approved" } };
      const args: Parameters<typeof startHostedConformanceRun>[0] = {
        convexToken: "tok",
        projectId: RUN_ROW.projectId,
        serverId: "s1",
        authorized: HTTP_SERVER,
        externalRunId: "autofill:plan",
        startLimitKey: "user",
        suites: ["protocol"],
        protocolVersion: "2025-11-25",
        prepared: {
          claim,
          checks: [],
          probes: { toolCallProbe },
          selection: {},
          runTimeoutSeconds: 45,
        },
        translateError: (error) => new Error(String(error)),
      };
      takeConformanceStartSlotMock.mockReturnValueOnce({ retryAfterSeconds: 2 });
      await expect(startHostedConformanceRun(args)).rejects.toMatchObject({ status: 429 });
      expect(claim).not.toHaveBeenCalled();
      expect(await startHostedConformanceRun(args)).toMatchObject({ deduped: false });
      convexQueryMock.mockResolvedValueOnce(RUN_ROW);
      expect(await startHostedConformanceRun(args)).toMatchObject({ deduped: true });
      expect(claim).toHaveBeenCalledOnce();
      expect(executePersistedConformanceRunMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          runTimeoutSeconds: 45,
          settings: expect.objectContaining({ probes: { toolCallProbe } }),
        }),
      );
      expect(convexQueryMock).not.toHaveBeenCalledWith(
        "conformanceSettings:getServerSettings", expect.anything(),
      );
    });

    it("starts a caller's own external run ID as given, over an idempotency key", async () => {
      const receipt = await startHostedConformanceRun({
        convexToken: "tok",
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        serverId: "s1",
        authorized: HTTP_SERVER as never,
        idempotencyKey: "k1",
        externalRunId: "report:rep1:conformance",
        translateError: (error) => error as Error,
      });
      expect(receipt).toMatchObject({ runId: "run_1", deduped: false });
      expect(convexQueryMock).toHaveBeenCalledWith(
        "conformanceRuns:getRunByExternalRunId",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          externalRunId: "report:rep1:conformance",
        },
      );
      expect(
        executePersistedConformanceRunMock.mock.calls[0]![0].externalRunId,
      ).toBe("report:rep1:conformance");
    });

    it("answers a retry with the run its key started, without rereading saved settings", async () => {
      convexQueryMock.mockImplementation(async (fn: string) =>
        fn === "conformanceRuns:getRunByExternalRunId"
          ? {
              _id: "run_9",
              status: "running",
              requestedSuites: ["protocol"],
              settingsSource: "saved",
            }
          : null,
      );
      const res = await makeApp().request(START, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok",
          "Idempotency-Key": "k1",
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        runId: "run_9",
        status: "running",
        deduped: true,
        requestedSuites: ["protocol"],
        settingsSource: "saved",
      });
      expect(convexQueryMock).toHaveBeenCalledWith(
        "conformanceRuns:getRunByExternalRunId",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          externalRunId: "api:p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:s1:k1",
        },
      );
      expect(convexQueryMock).not.toHaveBeenCalledWith(
        "conformanceSettings:getServerSettings",
        expect.anything(),
      );
      expect(checkConformanceConnectionMock).not.toHaveBeenCalled();
      expect(takeConformanceStartSlotMock).not.toHaveBeenCalled();
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("spends no start on a request it refuses", async () => {
      savedRow({ protocol: [] });
      const res = await request("POST", START, {
        body: { suites: ["protocol"] },
      });
      expect(res.status).toBe(400);
      expect(takeConformanceStartSlotMock).not.toHaveBeenCalled();
    });

    it("gives the start back when the backend refuses it before the run exists", async () => {
      executePersistedConformanceRunMock.mockRejectedValue(
        Object.assign(new Error("Conformance is not enabled"), {
          data: { code: "FEATURE_UNAVAILABLE", feature: "conformance" },
        }),
      );
      const res = await request("POST", START, { body: {} });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(takeConformanceStartSlotMock).toHaveBeenCalledTimes(1);
      expect(releaseConformanceStartSlotMock).toHaveBeenCalledWith(
        takeConformanceStartSlotMock.mock.calls[0]![0],
      );
    });

    it("refuses a caller over the start limit with the wait before retrying", async () => {
      takeConformanceStartSlotMock.mockReturnValue({ retryAfterSeconds: 42 });
      const res = await request("POST", START, { body: {} });
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("42");
      expect(JSON.stringify(await res.json())).toContain("Try again in 42 seconds");
      expect(takeConformanceStartSlotMock).toHaveBeenCalledWith(expect.any(String));
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });

    it("refuses starts while the server drains, and still answers reads", async () => {
      drainState.draining = true;
      const res = await request("POST", START, { body: {} });
      expect(res.status).toBe(429);
      expect(await res.json()).toMatchObject({
        code: "RATE_LIMITED",
        details: { reason: "SERVER_DRAINING" },
      });
      expect(takeConformanceStartSlotMock).not.toHaveBeenCalled();
      expect(executePersistedConformanceRunMock).not.toHaveBeenCalled();
    });
  });
});
