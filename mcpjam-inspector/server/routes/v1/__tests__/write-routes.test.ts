import "../../../test/support/legacy-api-key-backend.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";

// Covers the v1 WRITE surface: tools/call + prompts/get schema validation,
// the async eval-run POST (mocked prepare/execute seam), the eval read
// proxies (mocked ConvexHttpClient). The deprecated OAuth import-tokens
// alias is covered with the accounts API in server-accounts.test.ts.

const {
  validateGuestTokenMock,
  prepareEvalRunMock,
  authorEvalSuiteMock,
  createAuthorizedManagerMock,
  convexQueryMock,
  convexActionMock,
  convexMutationMock,
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
  localVenueMock,
  localMachineMock,
  explainMock,
} = vi.hoisted(() => {
  // The evals route resolves its concurrency limit at import time; pin the
  // env BEFORE the hoisted imports run so a V1_MAX_CONCURRENT_EVAL_RUNS in
  // the local/CI environment can't skew the gate tests.
  process.env.V1_MAX_CONCURRENT_EVAL_RUNS = "2";
  return {
    validateGuestTokenMock: vi.fn(),
    prepareEvalRunMock: vi.fn(),
    authorEvalSuiteMock: vi.fn(),
    createAuthorizedManagerMock: vi.fn(),
    convexQueryMock: vi.fn(),
    convexActionMock: vi.fn(),
    convexMutationMock: vi.fn(),
    validateApiKeyMock: vi.fn(),
    resolveUserByExternalIdMock: vi.fn(),
    lookupWorkosKeyBindingMock: vi.fn(),
    localVenueMock: vi.fn(),
    localMachineMock: vi.fn(),
    explainMock: vi.fn(),
  };
});

// Whether a harness runs on this machine, stubbed so no test reads this
// machine's harness state; and the refusal text, passed through by default.
vi.mock("../../../utils/harness/local/run-resources.js", async (original) => ({
  ...(await original<typeof import("../../../utils/harness/local/run-resources.js")>()),
  shouldUseLocalHarness: localVenueMock,
  isLocalHarnessVenue: localMachineMock,
}));
vi.mock("../../../services/evals/explain-harness-refusal.js", () => ({
  explainEvalHarnessRefusal: explainMock,
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

// WorkOS API-key middleware seams — same pattern as bearer-auth.test.ts.
// Only exercised by tests that send an `sk_` bearer; JWT-bearer tests never
// reach these.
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

vi.mock("../../shared/evals.js", async () => {
  const actual = await vi.importActual<typeof import("../../shared/evals.js")>(
    "../../shared/evals.js"
  );
  return {
    ...actual,
    prepareEvalRun: prepareEvalRunMock,
    authorEvalSuite: authorEvalSuiteMock,
  };
});

vi.mock("../../web/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../web/auth.js")>(
    "../../web/auth.js"
  );
  return { ...actual, createAuthorizedManager: createAuthorizedManagerMock };
});

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      action: convexActionMock,
      mutation: convexMutationMock,
    };
  }),
}));

import { ConvexHttpClient } from "convex/browser";
import v1Routes from "../index.js";
import { convexReadFetch } from "../convex-read-errors.js";
import { createConvexClient } from "../convex-client.js";
import { createConvexClients } from "../../shared/evals.js";
import { MAX_RUN_GROUP_TARGETS, parseMaxConcurrentRuns } from "../evals.js";
import { ErrorCode, WebRouteError } from "../../web/errors.js";
import {
  __resetHostedModelCatalogForTests,
  __setHostedCatalogForTests,
} from "../../../services/hosted-model-catalog.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function request(
  app: Hono,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  token = "tok",
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...extraHeaders,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
}

// The suite the eval-run route reads to decide environment selection. No
// `environmentIds` = a legacy suite, which is what most of these tests are.
const SUITE_DOC = {
  _id: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
  projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
  name: "Smoke",
};

/**
 * Stub Convex queries by FUNCTION NAME rather than by call order. The eval-run
 * route issues several reads per request (the suite, then the saved server
 * selection or the environment resolution), so `mockResolvedValueOnce` chains
 * would encode call order that has nothing to do with what a test is asserting.
 * Unlisted functions fall back to the legacy suite / `null`.
 */
function mockConvexQueries(
  handlers: Record<string, (args: any) => unknown> = {}
): void {
  convexQueryMock.mockImplementation(async (ref: unknown, args: any) => {
    // Typed reads pass a function reference rather than its name.
    const fn =
      typeof ref === "string" ? ref : getFunctionName(ref as never);
    if (Object.prototype.hasOwnProperty.call(handlers, fn)) {
      return handlers[fn]!(args);
    }
    if (fn === "testSuites:getTestSuite") return SUITE_DOC;
    return null;
  });
}

const RUN_DOC = {
  _id: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
  projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
  runNumber: 3,
  status: "completed",
  result: "passed",
  summary: { total: 2, passed: 2, failed: 0, passRate: 1 },
  source: "api",
  createdAt: 1,
  completedAt: 2,
};

describe("v1 write routes", () => {
  const originalEnv = {
    CONVEX_URL: process.env.CONVEX_URL,
    CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL,
    INSPECTOR_SERVICE_TOKEN: process.env.INSPECTOR_SERVICE_TOKEN,
    MCPJAM_HARNESS_BROKER_DELIVERY: process.env.MCPJAM_HARNESS_BROKER_DELIVERY,
  };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_URL = "https://convex.example.com";
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
    mockConvexQueries();
    localVenueMock.mockResolvedValue(false);
    localMachineMock.mockReturnValue(false);
    explainMock.mockImplementation(async ({ admission }) => admission.reason);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value) process.env[key] = value;
      else delete process.env[key];
    }
  });

  describe("tools/call and prompts/get validation", () => {
    it("rejects tools/call without toolName (400 VALIDATION_ERROR)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/tools/call",
        { parameters: {} }
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR"
      );
    });

    it("rejects prompts/get without promptName (400 VALIDATION_ERROR)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/servers/s1/prompts/get",
        {}
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR"
      );
    });
  });

  describe("POST /eval-runs", () => {
    it("rejects an unknown key rather than silently dropping it (400)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", hostIds: ["h1"] }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(body.message).toContain("hostIds");
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("rejects a body with neither suiteId nor tests (400)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { serverIds: ["s1"] }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("requires serverIds when creating a new suite from inline tests", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        {
          suiteName: "fresh suite",
          tests: [
            {
              title: "echo works",
              steps: [
                { id: "s1", kind: "prompt", prompt: "Use the echo tool" },
              ],
              runs: 1,
              model: "anthropic/claude-haiku-4.5",
              provider: "anthropic",
            },
          ],
        }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(body.message).toContain("serverIds are required");
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    describe("rerun without serverIds", () => {
      function mockHappyCreate() {
        const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
        createAuthorizedManagerMock.mockResolvedValue({
          manager: { disconnectAllServers },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn().mockResolvedValue(undefined),
        });
        return { disconnectAllServers };
      }

      it("answers an import refusal with 400 and its reason, not a 500", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_alpha"],
            serverNames: ["alpha"],
            source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
          }),
        });
        prepareEvalRunMock.mockRejectedValue(
          Object.assign(new Error("Uncaught ConvexError: not approved"), {
            data: {
              code: "IMPORT_INELIGIBLE",
              message:
                'Case "c_refund" was imported as "approximated" — approve it for this run or exclude it.',
              reason: "approval_required",
            },
          })
        );

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        // Rethrown raw this reached the application-level handler as a 500,
        // telling the one person who could fix it that the server broke.
        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          code?: string;
          message?: string;
          details?: { reason?: string };
        };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.message).toMatch(/approximated/);
        expect(body.details?.reason).toBe("approval_required");
      });

      it("derives the suite's saved server selection and connects it", async () => {
        const { disconnectAllServers } = mockHappyCreate();
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_alpha", "s_beta"],
            serverNames: ["alpha", "beta"],
            source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
          }),
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(202);
        expect(await res.json()).toEqual({
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          status: "running",
          caseUpsert: { committed: [], failed: [] },
          servers: [
            { id: "s_alpha", name: "alpha" },
            { id: "s_beta", name: "beta" },
          ],
          environment: null,
        });
        expect(convexQueryMock).toHaveBeenCalledWith(
          "testSuites:getSuiteRunServerSelection",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );
        // The manager connects the derived set, names included.
        expect(createAuthorizedManagerMock.mock.calls[0][3]).toEqual([
          "s_alpha",
          "s_beta",
        ]);
        expect(createAuthorizedManagerMock.mock.calls[0][7]).toEqual({
          pluginComputerRuntime: false,
          serverNames: ["alpha", "beta"],
          // Threaded so per-server XAA servers mint instead of 500ing —
          // the v1 eval API has no host-persona input, so no xaaPolicy.
          xaaIssuer: expect.stringContaining("/xaa"),
          xaaPolicy: undefined,
        });
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
          serverIds: ["s_alpha", "s_beta"],
          serverNames: ["alpha", "beta"],
          suiteRerun: true,
        });
        await vi.waitFor(() =>
          expect(disconnectAllServers).toHaveBeenCalledTimes(1)
        );
      });

      it("fails actionably when the suite has no saved selection", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: [],
            serverNames: [],
            source: "none",
          }),
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          code?: string;
          message?: string;
          details?: { reason?: string };
        };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.details?.reason).toBe("NO_SAVED_SERVER_SELECTION");
        expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("maps a suite the caller cannot see to 404", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getTestSuite": () => {
            throw new Error("Suite not found or unauthorized");
          },
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suiteotherxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(404);
        expect(((await res.json()) as { code?: string }).code).toBe(
          "NOT_FOUND"
        );
      });

      it("maps a null selection read to 404, not a validation error", async () => {
        mockHappyCreate();
        mockConvexQueries({ "testSuites:getTestSuite": () => null });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(404);
        expect(((await res.json()) as { code?: string }).code).toBe(
          "NOT_FOUND"
        );
      });

      it("degrades to an explicit-serverIds instruction on older backends", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => {
            throw new Error(
              "Could not find public function for 'testSuites:getSuiteRunServerSelection'"
            );
          },
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as { code?: string; message?: string };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.message).toContain("Pass serverIds explicitly");
      });
    });

    /**
     * Per-run approval of approximated imports, asserted at the TRANSPORT
     * boundary.
     *
     * The exact object handed to `prepareEvalRun` is what matters: every Zod
     * boundary in this path strips unknown keys silently, so a schema that
     * forgot to declare `importApprovals` would answer 202 and launch a run
     * the backend then refuses — reported to the caller as a policy refusal
     * for a run they did approve.
     */
    describe("importApprovals", () => {
      function mockHappyLaunch() {
        const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
        createAuthorizedManagerMock.mockResolvedValue({
          manager: { disconnectAllServers },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn().mockResolvedValue(undefined),
        });
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_alpha"],
            serverNames: ["alpha"],
            source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
          }),
        });
        return { disconnectAllServers };
      }

      it("survives the strict run schema and reaches prepareEvalRun intact", async () => {
        const { disconnectAllServers } = mockHappyLaunch();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            importApprovals: [
              { testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason: "Reviewed against the rubric." },
            ],
          }
        );
        expect(res.status).toBe(202);
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
          importApprovals: [
            { testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason: "Reviewed against the rubric." },
          ],
        });
        await vi.waitFor(() =>
          expect(disconnectAllServers).toHaveBeenCalledTimes(1)
        );
      });

      it("carries a frozen run's mode to the run it starts", async () => {
        const { disconnectAllServers } = mockHappyLaunch();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", mode: "frozen" }
        );
        expect(res.status).toBe(202);
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({ mode: "frozen" });
        await vi.waitFor(() =>
          expect(disconnectAllServers).toHaveBeenCalledTimes(1)
        );
      });

      it("refuses a mode that isn't live or frozen (400, no launch)", async () => {
        mockHappyLaunch();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", mode: "replay" }
        );
        expect(res.status).toBe(400);
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("is absent, not empty, on a launch that approved nothing", async () => {
        const { disconnectAllServers } = mockHappyLaunch();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );
        expect(res.status).toBe(202);
        // An empty array is a claim ("I approved nothing"); absence is the
        // ordinary case, and the backend reads the two differently.
        expect(
          "importApprovals" in prepareEvalRunMock.mock.calls[0][1]
        ).toBe(false);
        await vi.waitFor(() =>
          expect(disconnectAllServers).toHaveBeenCalledTimes(1)
        );
      });

      it.each([
        ["an approver", { approvedBy: "user_9" }],
        ["an approval time", { approvedAt: 1756100000000 }],
      ] as const)(
        "refuses %s supplied by the caller (400, no launch)",
        async (_label, extra) => {
          mockHappyLaunch();
          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              importApprovals: [
                { testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason: "ok", ...extra },
              ],
            }
          );
          // Both are DERIVED by the server. A caller-supplied approver would
          // file one person's approval under another's name, and a
          // caller-supplied timestamp could be backdated past the edit that
          // invalidated the claim.
          expect(res.status).toBe(400);
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        }
      );

      it.each([
        ["a blank reason", ""],
        ["a 501-character reason", "r".repeat(501)],
      ] as const)("refuses %s (400, no launch)", async (_label, reason) => {
        mockHappyLaunch();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            importApprovals: [{ testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason }],
          }
        );
        expect(res.status).toBe(400);
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });
    });

    describe("idempotent replay", () => {
      function mockReplay(status: string) {
        const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
        createAuthorizedManagerMock.mockResolvedValue({
          manager: { disconnectAllServers },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        const execute = vi.fn().mockResolvedValue(undefined);
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute,
          // What the platform reports when a key (or the keyless fingerprint
          // window) matched an existing run.
          deduped: true,
          status,
        });
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_alpha"],
            serverNames: ["alpha"],
            source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
          }),
        });
        return { execute, disconnectAllServers };
      }

      it("does NOT re-execute a replay of a FINISHED run", async () => {
        // The whole point of sending a key. Executing here would run every
        // case a second time and bill for it, over results already final.
        const { execute, disconnectAllServers } = mockReplay("completed");

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", idempotencyKey: "same-key" }
        );

        expect(res.status).toBe(202);
        const body = (await res.json()) as any;
        expect(body.runId).toBe("run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx");
        // Reports what the run IS, not what a launch would have made it.
        expect(body.status).toBe("completed");
        expect(body.deduped).toBe(true);
        expect(execute).not.toHaveBeenCalled();
        // The manager and the concurrency slot are still settled — the
        // `.finally` that normally does it belongs to an execution that never
        // happened.
        await vi.waitFor(() =>
          expect(disconnectAllServers).toHaveBeenCalledTimes(1)
        );
      });

      it("releases the concurrency slot when it skips execution", async () => {
        // A skipped run that kept its slot would brick the org's quota just as
        // surely as a leaked one.
        mockReplay("completed");
        for (let i = 0; i < 5; i += 1) {
          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", idempotencyKey: `key_${i}` }
          );
          expect(res.status).toBe(202);
        }
      });

      it.each(["pending", "running"])("adopts a replay in %s without another executor", async (status) => {
        const { execute } = mockReplay(status);
        const res = await request(
          makeApp(), "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", idempotencyKey: "same-key" },
        );
        expect(res.status).toBe(202);
        expect((await res.json()).status).toBe(status);
        expect(execute).not.toHaveBeenCalled();
      });

      it("executes normally against a backend with no replay signal", async () => {
        // Deploy skew: absent `deduped` is UNKNOWN, not "fresh". Unknown must
        // keep the old behaviour rather than start refusing to run.
        const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
        createAuthorizedManagerMock.mockResolvedValue({
          manager: { disconnectAllServers },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        const execute = vi.fn().mockResolvedValue(undefined);
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute,
        });
        mockConvexQueries({
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_alpha"],
            serverNames: ["alpha"],
            source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
          }),
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", idempotencyKey: "same-key" }
        );

        expect(res.status).toBe(202);
        const body = (await res.json()) as any;
        expect(body.status).toBe("running");
        expect(body.deduped).toBeUndefined();
        expect(execute).toHaveBeenCalledTimes(1);
      });
    });


    describe("environment-backed runs", () => {
      // Attach-ordered environments on the suite; the route's selection rule
      // reads this, not the caller's word.
      const ENV_SUITE_DOC = { ...SUITE_DOC, environmentIds: ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"] };
      const PROJECT_ENVIRONMENTS = [
        { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging" },
        { environmentId: "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Prod" },
      ];

      /**
       * Make the suite environment-based and let `resolveEnvironmentForLaunch`
       * succeed. `projectEnvironments:listEnvironments` is stubbed too — it is
       * what the 400s read to name the attached candidates.
       */
      function mockEnvSuite(environmentIds: string[] = ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"]): void {
        mockConvexQueries({
          "testSuites:getTestSuite": () => ({
            ...SUITE_DOC,
            environmentIds,
          }),
          "projectEnvironments:listEnvironments": () => PROJECT_ENVIRONMENTS,
          "projectEnvironments:resolveEnvironmentForLaunch": () =>
            RESOLVED_ENVIRONMENT,
          // The environment's host. The launch now connects AS it (protocol
          // pins, capabilities, timeouts), so an unreadable one fails the run
          // rather than silently running as the default host — the same rule
          // the run-group route already applies for its harness gate.
          "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
        });
      }

      const RESOLVED_ENVIRONMENT = {
        environmentRef: {
          environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          name: "Staging",
          revision: 7,
        },
        hostId: "host1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
        hostConfigId: "hc_1",
        selectedServerIds: ["s_env"],
        // Live-healed projection, plus a server contributed by a pinned
        // plugin version — the manager must connect BOTH.
        servers: [
          { serverId: "s_env_live", name: "env server" },
          { serverId: "s_plugin", name: "plugin server" },
        ],
      };

      function mockHappyCreate() {
        const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
        createAuthorizedManagerMock.mockResolvedValue({
          manager: { disconnectAllServers },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn().mockResolvedValue(undefined),
        });
        return { disconnectAllServers };
      }

      const inlineTest = {
        title: "echo works",
        steps: [{ id: "s1", kind: "prompt", prompt: "Use the echo tool" }],
        runs: 1,
        model: "anthropic/claude-haiku-4.5",
        provider: "anthropic",
      };

      it("connects the environment's closed set and pins the run to its revision", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(202);
        // The 202 names the environment the run is pinned to.
        expect(
          ((await res.json()) as { environment?: unknown }).environment
        ).toEqual({ id: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging", revision: 7 });
        expect(convexQueryMock).toHaveBeenCalledWith(
          "projectEnvironments:resolveEnvironmentForLaunch",
          { serverSource: "environment_only", projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );
        // The suite's saved selection is never consulted for an env run.
        expect(convexQueryMock).not.toHaveBeenCalledWith(
          "testSuites:getSuiteRunServerSelection",
          expect.anything()
        );
        expect(createAuthorizedManagerMock.mock.calls[0][3]).toEqual([
          "s_env_live",
          "s_plugin",
        ]);
        expect(createAuthorizedManagerMock.mock.calls[0][7]).toMatchObject({
          serverNames: ["env server", "plugin server"],
        });
        // The resolution is handed down instead of re-resolved, so the run is
        // pinned to the revision whose servers were just connected.
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
          serverIds: ["s_env_live", "s_plugin"],
          resolvedEnvironment: RESOLVED_ENVIRONMENT,
        });
      });

      it("rejects serverIds alongside an environment instead of ignoring them", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s_bogus"] }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as { code?: string; message?: string };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.message).toContain("mutually exclusive");
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("requires a suiteId with an environment, before any authoring", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteName: "fresh suite",
            environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            tests: [inlineTest],
          }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as { code?: string; message?: string };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.message).toContain("suiteId is required");
        // Nothing was authored for a request that could never have been served.
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
        expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
      });

      it("rejects an environment the suite has not attached, naming the ones it has", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "envotherxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          code?: string;
          message?: string;
          details?: { reason?: string };
        };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.details?.reason).toBe("ENVIRONMENT_NOT_ATTACHED");
        expect(body.message).toContain("Staging");
        // The rejection lands before authoring and before any connection.
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
        expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
      });

      it("launches an unattached project env when ephemeralEnvironment is true", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getTestSuite": () => ({
            ...SUITE_DOC,
            environmentIds: [],
          }),
          "projectEnvironments:getEnvironment": () => ({
            environmentId: "envotherxxxxxxxxxxxxxxxxxxxxxxxx",
            projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            name: "Adhoc",
          }),
          "projectEnvironments:resolveEnvironmentForLaunch": () =>
            RESOLVED_ENVIRONMENT,
          // See the sibling fixture above: the launch connects as the
          // environment's host.
          "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            environmentId: "envotherxxxxxxxxxxxxxxxxxxxxxxxx",
            ephemeralEnvironment: true,
          }
        );

        expect(res.status).toBe(202);
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
          environmentId: "envotherxxxxxxxxxxxxxxxxxxxxxxxx",
          ephemeralEnvironment: true,
        });
      });

      it("auto-selects the sole attached environment when none is named", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(202);
        expect(
          ((await res.json()) as { environment?: unknown }).environment
        ).toEqual({ id: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging", revision: 7 });
        // Never falls back to the legacy saved selection — that is exactly the
        // drift this rule closes (connect one set, snapshot another).
        expect(convexQueryMock).not.toHaveBeenCalledWith(
          "testSuites:getSuiteRunServerSelection",
          expect.anything()
        );
        expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
          environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          serverIds: ["s_env_live", "s_plugin"],
        });
      });

      it("requires a choice when several environments are attached", async () => {
        mockHappyCreate();
        mockEnvSuite(["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"]);

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          message?: string;
          details?: { reason?: string };
        };
        expect(body.details?.reason).toBe("ENVIRONMENT_REQUIRED");
        // Both candidates are named, so the caller can pick without a round trip.
        expect(body.message).toContain("Staging");
        expect(body.message).toContain("Prod");
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      describe("a resume that names no target", () => {
        const SOURCE_RUN_ID = "runsrcxxxxxxxxxxxxxxxxxxxxxxxxxx";
        const RESUMABLE = {
          "testSuites:getTestSuiteRunResumeSelection": () => ({
            caseIds: ["case_a"],
            totalCaseCount: 1,
          }),
        };
        function mockResume(
          attached: string[],
          sourceEnvironmentId: string,
        ): void {
          mockConvexQueries({
            ...RESUMABLE,
            "testSuites:getTestSuite": () => ({
              ...SUITE_DOC,
              environmentIds: attached,
            }),
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "failed",
              configSnapshot: {
                environmentRef: { environmentId: sourceEnvironmentId },
              },
            }),
            "projectEnvironments:getEnvironment": () => ({
              environmentId: sourceEnvironmentId,
              projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
              name: "Staging",
            }),
            "projectEnvironments:listEnvironments": () => PROJECT_ENVIRONMENTS,
            "projectEnvironments:resolveEnvironmentForLaunch": () =>
              RESOLVED_ENVIRONMENT,
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });
        }

        it.each([
          [
            "several attached environments",
            [
              "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            ],
          ],
          [
            "a different single attachment",
            ["env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          ],
        ])(
          "runs on the stopped run's environment with %s",
          async (_label, attached) => {
            mockHappyCreate();
            mockResume(attached, "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx");

            const res = await request(
              makeApp(),
              "POST",
              "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
              {
                suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
                resumeFromRunId: SOURCE_RUN_ID,
              },
            );

            expect(res.status).toBe(202);
            expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
              environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            });
          },
        );

        it("keeps a named host that is the suite's only attachment", async () => {
          mockHappyCreate();
          mockConvexQueries({
            ...RESUMABLE,
            "testSuites:getTestSuite": () => ({
              ...SUITE_DOC,
              hostAttachments: [
                { namedHostId: "hostaxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
              ],
            }),
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "failed",
              namedHostId: "hostaxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              namedHostRequested: true,
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: ["s_host"],
              serverNames: ["host"],
            }),
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(202);
          expect(convexQueryMock).toHaveBeenCalledWith(
            "testSuites:getSuiteRunServerSelection",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              namedHostId: "hostaxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            },
          );
        });

        it("connects the servers a default-host source ran on", async () => {
          mockHappyCreate();
          mockConvexQueries({
            ...RESUMABLE,
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "cancelled",
              configSnapshot: {
                environment: {
                  servers: ["echo"],
                  serverBindings: [
                    { serverName: "echo", projectServerId: "s_echo" },
                  ],
                },
              },
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: [],
              serverNames: [],
              source: "none",
            }),
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(202);
          expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
            serverIds: ["s_echo"],
            serverNames: ["echo"],
          });
        });

        it("connects the server ids a public launch left in the snapshot", async () => {
          // POST /eval-suites with serverIds and no serverNames writes the ids
          // into environment.servers with no bindings, so the suite has no
          // saved selection and the run's snapshot carries only those ids.
          mockHappyCreate();
          mockConvexQueries({
            ...RESUMABLE,
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "cancelled",
              configSnapshot: {
                environment: { servers: ["kd7echoxxxxxxxxxxxxxxxxxxxxxxxxx"] },
              },
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: [],
              serverNames: [],
              source: "none",
            }),
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(202);
          expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
            serverIds: ["kd7echoxxxxxxxxxxxxxxxxxxxxxxxxx"],
          });
          expect(convexQueryMock).not.toHaveBeenCalledWith(
            "testSuites:getSuiteRunServerSelection",
            expect.anything(),
          );
        });

        it("plans accounts for only the cases the resume runs", async () => {
          mockHappyCreate();
          mockConvexQueries({
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "cancelled",
            }),
            "testSuites:getTestSuiteRunResumeSelection": () => ({
              caseIds: ["case_b"],
              totalCaseCount: 2,
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: ["s_alpha"],
              serverNames: ["alpha"],
            }),
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(202);
          const planCall = convexQueryMock.mock.calls.find(
            ([ref]) =>
              typeof ref !== "string" &&
              getFunctionName(ref as never).endsWith("getEvalRunAccountPlan"),
          );
          expect(planCall?.[1]).toMatchObject({
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            caseIds: ["case_b"],
          });
        });

        it("refuses a finished source too large to list its cases before planning accounts", async () => {
          mockHappyCreate();
          mockConvexQueries({
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "cancelled",
            }),
            "testSuites:getTestSuiteRunResumeSelection": () => null,
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: ["s_alpha"],
              serverNames: ["alpha"],
            }),
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(409);
          const body = (await res.json()) as { details?: { reason?: string } };
          expect(body.details?.reason).toBe("RESUME_SOURCE_TOO_LARGE");
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        const KEYED_RUN_ID = "runkeyedxxxxxxxxxxxxxxxxxxxxxxxx";
        function mockKeyedRetry(
          suite: Record<string, unknown>,
          keyedRun: Record<string, unknown>,
          sourceRun?: Record<string, unknown>,
        ): void {
          mockConvexQueries({
            "testSuites:getTestSuite": () => suite,
            // Unless given, the source is gone; the run its key started is not.
            "testSuites:getTestSuiteRun": ({ runId }: { runId: string }) => {
              if (runId === SOURCE_RUN_ID && sourceRun) {
                return { ...RUN_DOC, _id: SOURCE_RUN_ID, ...sourceRun };
              }
              if (runId !== KEYED_RUN_ID) {
                throw new Error("Test suite run not found or unauthorized");
              }
              return { ...RUN_DOC, _id: KEYED_RUN_ID, ...keyedRun };
            },
            "testSuites:findSuiteRunByIdempotencyKey": () => ({
              runId: KEYED_RUN_ID,
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: [],
              serverNames: [],
              source: "none",
            }),
            "projectEnvironments:getEnvironment": () => ({
              environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
              name: "Staging",
            }),
            "projectEnvironments:listEnvironments": () => PROJECT_ENVIRONMENTS,
            "projectEnvironments:resolveEnvironmentForLaunch": () =>
              RESOLVED_ENVIRONMENT,
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });
        }

        async function postKeyedRetry() {
          return request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
              idempotencyKey: "resume-retry-1",
            },
          );
        }

        it("returns a keyed retry's run on a suite with no saved selection after its source is deleted", async () => {
          mockHappyCreate();
          mockKeyedRetry(SUITE_DOC, {
            status: "running",
            configSnapshot: {
              environment: {
                servers: ["echo"],
                serverBindings: [
                  { serverName: "echo", projectServerId: "s_echo" },
                ],
              },
            },
          });

          const res = await postKeyedRetry();

          expect(res.status).toBe(202);
          expect(await res.json()).toMatchObject({
            runId: KEYED_RUN_ID,
            status: "running",
            deduped: true,
            servers: [{ id: "s_echo", name: "echo" }],
            environment: null,
          });
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        it("returns a keyed retry's run on a multi-environment suite after its source is deleted", async () => {
          mockHappyCreate();
          mockKeyedRetry(
            {
              ...SUITE_DOC,
              environmentIds: [
                "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
                "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              ],
            },
            {
              status: "running",
              configSnapshot: {
                environmentRef: {
                  environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
                },
              },
            },
          );

          const res = await postKeyedRetry();

          expect(res.status).toBe(202);
          expect(await res.json()).toMatchObject({
            runId: KEYED_RUN_ID,
            deduped: true,
            environment: { id: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
          });
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        it.each([
          ["its source is deleted", undefined],
          ["its source is kept", { status: "failed" }],
        ])("returns a keyed retry's default-host run after %s and environments are attached", async (_label, sourceRun) => {
          mockHappyCreate();
          mockKeyedRetry(
            {
              ...SUITE_DOC,
              environmentIds: [
                "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
                "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              ],
            },
            { status: "running", configSnapshot: {} },
            sourceRun,
          );

          const res = await postKeyedRetry();

          expect(res.status).toBe(202);
          expect(await res.json()).toMatchObject({
            runId: KEYED_RUN_ID,
            deduped: true,
            servers: [],
            environment: null,
          });
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        it("refuses a host run whose host was swapped for an environment", async () => {
          mockHappyCreate();
          mockConvexQueries({
            "testSuites:getTestSuite": () => ({
              ...SUITE_DOC,
              environmentIds: ["env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
            }),
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "failed",
              namedHostId: "hostaxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            }),
            "projectEnvironments:resolveEnvironmentForLaunch": () =>
              RESOLVED_ENVIRONMENT,
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(400);
          const body = (await res.json()) as { details?: { reason?: string } };
          expect(body.details?.reason).toBe("RESUME_HOST_UNAVAILABLE");
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        it("refuses a default-host run on a suite that has gained an environment", async () => {
          mockHappyCreate();
          mockConvexQueries({
            "testSuites:getTestSuite": () => ({
              ...SUITE_DOC,
              environmentIds: ["env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
            }),
            "testSuites:getTestSuiteRun": () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              status: "failed",
            }),
            "projectEnvironments:resolveEnvironmentForLaunch": () =>
              RESOLVED_ENVIRONMENT,
          });

          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              resumeFromRunId: SOURCE_RUN_ID,
            },
          );

          expect(res.status).toBe(400);
          const body = (await res.json()) as { details?: { reason?: string } };
          expect(body.details?.reason).toBe("RESUME_HOST_UNAVAILABLE");
          expect(prepareEvalRunMock).not.toHaveBeenCalled();
        });

        it.each([
          [
            "the caller cannot read",
            () => {
              throw new Error("Test suite run not found or unauthorized");
            },
          ],
          [
            "belongs to another suite",
            () => ({
              ...RUN_DOC,
              _id: SOURCE_RUN_ID,
              suiteId: "suite2xxxxxxxxxxxxxxxxxxxxxxxxxx",
              status: "failed",
            }),
          ],
        ])(
          "answers RESUME_SOURCE_NOT_FOUND for a source run %s",
          async (_label, readSourceRun) => {
            mockHappyCreate();
            mockConvexQueries({ "testSuites:getTestSuiteRun": readSourceRun });

            const res = await request(
              makeApp(),
              "POST",
              "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
              {
                suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
                resumeFromRunId: SOURCE_RUN_ID,
              },
            );

            expect(res.status).toBe(404);
            const body = (await res.json()) as {
              details?: { reason?: string };
            };
            expect(body.details?.reason).toBe("RESUME_SOURCE_NOT_FOUND");
            expect(prepareEvalRunMock).not.toHaveBeenCalled();
          },
        );
      });

      it("rejects a server override on an environment-based suite", async () => {
        mockHappyCreate();
        mockEnvSuite();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s_bogus"] }
        );

        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          message?: string;
          details?: { reason?: string };
        };
        expect(body.details?.reason).toBe(
          "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE"
        );
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("maps a launch-resolution failure to 409 with the ENV_ reason", async () => {
        mockHappyCreate();
        const conflict = Object.assign(new Error("ConvexError"), {
          data: {
            code: "ENV_PLUGIN_DISABLED",
            message: "Pinned plugin is disabled.",
          },
        });
        mockConvexQueries({
          "testSuites:getTestSuite": () => ENV_SUITE_DOC,
          "projectEnvironments:resolveEnvironmentForLaunch": () => {
            throw conflict;
          },
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(409);
        const body = (await res.json()) as {
          code?: string;
          message?: string;
          details?: { code?: string };
        };
        expect(body.code).toBe("CONFLICT");
        expect(body.message).toBe("Pinned plugin is disabled.");
        expect(body.details?.code).toBe("ENV_PLUGIN_DISABLED");
        expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("maps an unreadable environment to 404, not a conflict", async () => {
        mockHappyCreate();
        mockConvexQueries({
          "testSuites:getTestSuite": () => ENV_SUITE_DOC,
          "projectEnvironments:resolveEnvironmentForLaunch": () => {
            throw Object.assign(new Error("ConvexError"), {
              data: { code: "ENV_NOT_FOUND", message: "nope" },
            });
          },
        });

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
        );

        expect(res.status).toBe(404);
        expect(((await res.json()) as { code?: string }).code).toBe(
          "NOT_FOUND"
        );
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      // PLB-238: a launch that writes the suite is refused up front on a
      // CI-owned suite, before any connection; a launch that only runs it is not.
      describe("on a CI-owned suite", () => {
        const RUNS =
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs";
        const SUITE_ID = "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx";

        function mockCiSuite(environmentIds: string[] = []): void {
          mockConvexQueries({
            "testSuites:getTestSuite": () => ({
              ...SUITE_DOC,
              declaredSuiteId: "s_from_file",
              environmentIds,
            }),
            "testSuites:getSuiteRunServerSelection": () => ({
              serverIds: ["s_alpha"],
              serverNames: ["alpha"],
              source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
            }),
            "projectEnvironments:listEnvironments": () => PROJECT_ENVIRONMENTS,
            "projectEnvironments:resolveEnvironmentForLaunch": () =>
              RESOLVED_ENVIRONMENT,
            "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
          });
        }

        it.each([
          [
            "inline tests",
            { suiteId: SUITE_ID, serverIds: ["s_alpha"], tests: [inlineTest] },
            [],
          ],
          [
            // An environment launch writes no snapshot, but still upserts
            // inline tests, so it is refused like any other.
            "inline tests in an environment",
            { suiteId: SUITE_ID, tests: [inlineTest] },
            ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          ],
          [
            "refreshSnapshot",
            { suiteId: SUITE_ID, suiteRerun: true, refreshSnapshot: true },
            [],
          ],
          [
            // Not a regression: Convex refused this snapshot write before.
            "refreshSnapshot on a bare rerun",
            { suiteId: SUITE_ID, refreshSnapshot: true },
            [],
          ],
        ])(
          "refuses a launch that writes the suite (%s)",
          async (_label, body, environmentIds) => {
            mockHappyCreate();
            mockCiSuite(environmentIds);
            const res = await request(makeApp(), "POST", RUNS, body);
            expect(res.status).toBe(409);
            expect(
              ((await res.json()) as { details?: { reason?: string } }).details
                ?.reason,
            ).toBe("CI_OWNED_SUITE_READ_ONLY");
            expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
            expect(prepareEvalRunMock).not.toHaveBeenCalled();
            expect(convexMutationMock).not.toHaveBeenCalled();
          },
        );

        it.each([
          ["a bare rerun", { suiteId: SUITE_ID }, []],
          ["an explicit rerun", { suiteId: SUITE_ID, suiteRerun: true }, []],
          [
            // Inline tests on a rerun are run, not saved, so they pass.
            "a rerun with inline tests",
            { suiteId: SUITE_ID, suiteRerun: true, tests: [inlineTest] },
            [],
          ],
          [
            // What `eval run --file` sends after syncing the suite.
            "the CLI's file launch",
            {
              suiteId: SUITE_ID,
              caseIds: ["case1xxxxxxxxxxxxxxxxxxxxxxxxxxx"],
              sourceHash: "a".repeat(64),
            },
            [],
          ],
          [
            "an environment rerun with refreshSnapshot",
            { suiteId: SUITE_ID, suiteRerun: true, refreshSnapshot: true },
            ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          ],
        ])("starts %s", async (_label, body, environmentIds) => {
          mockHappyCreate();
          mockCiSuite(environmentIds);
          const res = await request(makeApp(), "POST", RUNS, body);
          expect(res.status).toBe(202);
          expect(prepareEvalRunMock).toHaveBeenCalledTimes(1);
        });
      });
    });

    describe("inline test model validation", () => {
      const inlineTest = (model: string, provider = "anthropic") => ({
        title: "echo works",
        steps: [
          { id: "s1", kind: "prompt", prompt: "Use the echo tool to say hi" },
        ],
        runs: 1,
        model,
        provider,
      });

      function mockHappyCreate() {
        createAuthorizedManagerMock.mockResolvedValue({
          manager: {
            disconnectAllServers: vi.fn().mockResolvedValue(undefined),
          },
          oauthServerUrls: {},
          authenticatedUserId: null,
        });
        prepareEvalRunMock.mockResolvedValue({
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn().mockResolvedValue(undefined),
        });
      }

      it("rejects a model the API cannot execute, naming the hosted ids", async () => {
        // The exact failure mode that motivated this: a raw Anthropic API id
        // is not hosted and has no BYOK key, so the run would 202 and then
        // die with zero tokens and an opaque stream error.
        //
        // Use a RETIRED id here. The gate admits anything in `modelLookup()`
        // (BYOK statics ∪ hosted catalog), so any id we might later add to
        // SUPPORTED_MODELS stops exercising this path — which is how the
        // previous fixture, claude-sonnet-4-6, quietly stopped testing the
        // rejection once that model shipped in the picker (MMA-2).
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteName: "smoke",
            serverIds: ["s1"],
            tests: [inlineTest("claude-3-7-sonnet-latest")],
          }
        );
        expect(res.status).toBe(400);
        const body = (await res.json()) as {
          code?: string;
          details?: { hostedModels?: string[] };
        };
        expect(body.code).toBe("VALIDATION_ERROR");
        expect(body.details?.hostedModels).toContain(
          "anthropic/claude-haiku-4.5"
        );
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      });

      it("suggests hosted ids the live catalog added after the snapshot", async () => {
        // The model lookup falls through to the live catalog service, so a
        // model the backend added since `hosted-model-ids.generated.ts` was
        // last regenerated is offered without a regeneration.
        __setHostedCatalogForTests(["anthropic/claude-live-only-9"]);
        try {
          const res = await request(
            makeApp(),
            "POST",
            "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
            {
              suiteName: "smoke",
              serverIds: ["s1"],
              tests: [inlineTest("claude-3-7-sonnet-latest")],
            }
          );
          expect(res.status).toBe(400);
          const body = (await res.json()) as {
            details?: { hostedModels?: string[] };
          };
          expect(body.details?.hostedModels).toContain(
            "anthropic/claude-live-only-9"
          );
          expect(body.details?.hostedModels).toContain(
            "anthropic/claude-haiku-4.5"
          );
        } finally {
          __resetHostedModelCatalogForTests();
        }
      });

      it("admits a hosted catalog id", async () => {
        mockHappyCreate();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteName: "smoke",
            serverIds: ["s1"],
            tests: [inlineTest("anthropic/claude-haiku-4.5")],
          }
        );
        expect(res.status).toBe(202);
      });

      it("admits an unknown id when the caller brings a provider key", async () => {
        mockHappyCreate();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteName: "smoke",
            serverIds: ["s1"],
            tests: [inlineTest("claude-3-7-sonnet-latest")],
            modelApiKeys: { anthropic: "sk-ant-test" },
          }
        );
        expect(res.status).toBe(202);
      });

      it("admits a cataloged BYOK id without a caller key (org keys may cover it)", async () => {
        mockHappyCreate();
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          {
            suiteName: "smoke",
            serverIds: ["s1"],
            tests: [inlineTest("claude-sonnet-4-5")],
          }
        );
        expect(res.status).toBe(202);
      });
    });

    it("responds 202 with runId and detaches execution", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      let resolveExecute!: () => void;
      const executeGate = new Promise<void>((resolve) => {
        resolveExecute = resolve;
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [{ name: "case" }], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn(() => executeGate),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] }
      );

      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        status: "running",
        caseUpsert: { committed: [{ name: "case" }], failed: [] },
        servers: [{ id: "s1" }],
        environment: null,
      });
      // The request resolved while execute was still pending — async run.
      expect(disconnectAllServers).not.toHaveBeenCalled();
      // prepareEvalRun received the public->internal request mapping.
      const prepareArgs = prepareEvalRunMock.mock.calls[0][1];
      expect(prepareArgs).toMatchObject({
        projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteRerun: true,
        source: "api",
        convexAuthToken: "tok",
      });

      resolveExecute();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });

    it("marks the run failed when detached execution rejects before the runner finalizes", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      const finalize = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize },
        execute: vi.fn().mockRejectedValue(new Error("provider exploded")),
      });
      // The catch's terminal-status probe sees the run still running —
      // the error escaped before the runner's own finalize.
      mockConvexQueries({
        "testSuites:getTestSuiteRun": () => ({
          ...RUN_DOC,
          status: "running",
        }),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] }
      );
      expect(res.status).toBe(202);
      await vi.waitFor(() => expect(finalize).toHaveBeenCalledTimes(1));
      expect(finalize).toHaveBeenCalledWith(
        expect.objectContaining({ status: "failed" })
      );
      expect(disconnectAllServers).toHaveBeenCalledTimes(1);
    });

    it("does not re-finalize when the runner already finalized the failed run", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      const finalize = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize },
        // runEvalSuiteWithAiSdk semantics: finalize as failed, then rethrow.
        execute: vi.fn().mockRejectedValue(new Error("execution failed")),
      });
      mockConvexQueries({
        "testSuites:getTestSuiteRun": () => ({ ...RUN_DOC, status: "failed" }),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] }
      );
      expect(res.status).toBe(202);
      // The teardown still runs, but no second terminal write happens.
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
      expect(finalize).not.toHaveBeenCalled();
    });

    it("disconnects and rethrows when prepare fails (no orphan manager)", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockRejectedValue(new Error("quota exceeded"));

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] }
      );
      expect(res.status).toBe(500);
      expect(disconnectAllServers).toHaveBeenCalledTimes(1);
    });

    it("passes the delegated Convex JWT — not the sk_ key — to the manager for API-key callers", async () => {
      process.env.INSPECTOR_SERVICE_TOKEN = "svc_token";
      validateApiKeyMock.mockResolvedValue({
        apiKey: { id: "key_1", owner: { id: "workos_user_1" } },
      });
      resolveUserByExternalIdMock.mockResolvedValue({ _id: "convex_user_1" });
      lookupWorkosKeyBindingMock.mockResolvedValue({
        mcpjamOrganizationId: "org_1",
      });
      // The only fetch on this path is the delegated-token mint.
      global.fetch = vi.fn(async (input: any, init: any) => {
        expect(String(input)).toBe(
          "https://convex-http.example.com/web/delegated-token"
        );
        expect(init?.headers?.["x-mcpjam-acting-as"]).toBe("workos_user_1");
        expect(init?.headers?.["x-mcpjam-acting-in-org"]).toBe("org_1");
        return new Response(
          JSON.stringify({
            ok: true,
            token: "delegated-jwt",
            expiresAt: Date.now() + 2 * 60 * 60 * 1000,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn().mockResolvedValue(undefined),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] },
        "sk_live_secret"
      );
      expect(res.status).toBe(202);

      // The manager bearer feeds the hosted OAuth force-refresh closure and
      // secret reveal — both JWT-only Convex surfaces where the raw API key
      // would 401. Both seams must see the minted JWT.
      expect(createAuthorizedManagerMock.mock.calls[0][1]).toBe(
        "delegated-jwt"
      );
      expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
        convexAuthToken: "delegated-jwt",
        source: "api",
      });
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });

    it("forwards a declared launcher and CI envelope from the headers", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn().mockResolvedValue(undefined),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] },
        "tok",
        {
          "x-mcpjam-launcher": JSON.stringify({
            kind: "cli",
            client: "mcpjam-cli",
            version: "8.2.0",
          }),
          "x-mcpjam-ci": JSON.stringify({
            provider: "github_actions",
            commitSha: "a1b2c3",
            branch: "main",
            runId: "99.2",
            job: "evals",
            // Keys the run row has no column for. Dropped rather than stuffed
            // somewhere: provenance that half-fits its schema is worse than
            // provenance that fits.
            repository: "acme/widgets",
            workflow: "CI",
          }),
        }
      );

      expect(res.status).toBe(202);
      expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
        // STAMPED, and unchanged by anything the caller declared.
        source: "api",
        launchContext: {
          launcher: { kind: "cli", client: "mcpjam-cli", version: "8.2.0" },
          ciMetadata: {
            provider: "github_actions",
            commitSha: "a1b2c3",
            branch: "main",
            // GitHub's own spelling, mapped to the run row's.
            pipelineId: "99.2",
            jobId: "evals",
          },
        },
      });
      expect(
        prepareEvalRunMock.mock.calls[0][1].launchContext.ciMetadata
      ).not.toHaveProperty("repository");
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });

    it("ignores an unusable launcher header instead of failing the launch", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn().mockResolvedValue(undefined),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] },
        "tok",
        {
          // `ui` is stamped by the server; a caller declaring it is trying to
          // restate a value it does not get to set.
          "x-mcpjam-launcher": JSON.stringify({ kind: "ui" }),
          "x-mcpjam-ci": "{not json",
        }
      );

      // A LABEL must never cost someone their run. The claim is dropped; the
      // launch proceeds and the stamped source is what it always was.
      expect(res.status).toBe(202);
      const prepareArgs = prepareEvalRunMock.mock.calls[0][1];
      expect(prepareArgs.source).toBe("api");
      expect(prepareArgs.launchContext).toBeUndefined();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });

    it("forces suiteRerun on a bare suiteId rerun even when the caller sends false", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn().mockResolvedValue(undefined),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"], suiteRerun: false }
      );
      expect(res.status).toBe(202);
      expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
        suiteRerun: true,
      });
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });

    it("keeps suiteRerun false when inline tests are supplied", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockResolvedValue({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn().mockResolvedValue(undefined),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          serverIds: ["s1"],
          tests: [
            {
              title: "case",
              steps: [{ id: "s1", kind: "prompt", prompt: "do it" }],
              runs: 1,
              model: "anthropic/claude-haiku-4.5",
              provider: "anthropic",
            },
          ],
        }
      );
      expect(res.status).toBe(202);
      expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
        suiteRerun: false,
        tests: [
          expect.objectContaining({
            steps: [{ id: "s1", kind: "prompt", prompt: "do it" }],
            query: "do it",
          }),
        ],
      });
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
    });
  });

  describe("POST /eval-suites (author-only)", () => {
    const VALID_CASE = {
      title: "echo works",
      steps: [
        { id: "s1", kind: "prompt", prompt: "Use the echo tool" },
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
    };

    it("rejects a body with no cases (400) before any side effect", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "anthropic/claude-haiku-4.5",
          tests: [],
        }
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR"
      );
      expect(authorEvalSuiteMock).not.toHaveBeenCalled();
      expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
    });

    it("rejects an unknown model before connecting any server", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "anthropic/not-a-real-model",
          tests: [VALID_CASE],
        }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(body.message).toContain("Unknown model");
      expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
      expect(authorEvalSuiteMock).not.toHaveBeenCalled();
    });

    it("rejects a case with no steps (400)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "anthropic/claude-haiku-4.5",
          tests: [{ title: "no steps" }],
        }
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR"
      );
      expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
    });

    it("rejects an unknown key rather than silently dropping it (400)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
          hostIds: ["h1"],
        }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(body.message).toContain("hostIds");
      expect(authorEvalSuiteMock).not.toHaveBeenCalled();
      expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
    });

    it("rejects a case with an empty steps array (400)", async () => {
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "anthropic/claude-haiku-4.5",
          tests: [{ title: "empty steps", steps: [] }],
        }
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR"
      );
      expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
      expect(authorEvalSuiteMock).not.toHaveBeenCalled();
    });

    it("authors the suite and disconnects the manager (no run started)", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: {
          listServers: () => ["s1"],
          disconnectAllServers,
        },
      });
      authorEvalSuiteMock.mockResolvedValue({
        suiteId: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteName: "Fresh suite",
        caseUpsert: { committed: [{ name: "echo works" }], failed: [] },
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          serverNames: ["Echo"],
          model: "anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
        }
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        suiteId?: string;
        name?: string;
        servers?: unknown;
      };
      expect(body.suiteId).toBe("suitenewxxxxxxxxxxxxxxxxxxxxxxxx");
      expect(body.name).toBe("Fresh suite");

      // The run engine is never invoked — this is author-only.
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
      expect(authorEvalSuiteMock).toHaveBeenCalledTimes(1);
      const authoredArgs = authorEvalSuiteMock.mock.calls[0][0];
      expect(authoredArgs.suiteId).toBeNull();
      expect(authoredArgs.suiteName).toBe("Fresh suite");
      expect(authoredArgs.resolvedServerIds).toEqual(["s1"]);
      // The case's `steps` stay on the authored payload and are projected onto
      // denormalized display fields: prompt -> query, assert -> expected call.
      expect(authoredArgs.tests[0].steps).toEqual(VALID_CASE.steps);
      expect(authoredArgs.tests[0].query).toBe("Use the echo tool");
      expect(authoredArgs.tests[0].expectedToolCalls).toEqual([
        { toolName: "echo", arguments: {} },
      ]);
      expect(authoredArgs.tests[0].runs).toBe(1);
      expect(authoredArgs.tests[0].provider).toBe("anthropic");
      expect(disconnectAllServers).toHaveBeenCalledTimes(1);
    });

    it("authors a mcpjam/<vendor>/<model> test as the hosted pick", async () => {
      createAuthorizedManagerMock.mockResolvedValue({
        manager: {
          listServers: () => ["s1"],
          disconnectAllServers: vi.fn().mockResolvedValue(undefined),
        },
      });
      authorEvalSuiteMock.mockResolvedValue({
        suiteId: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteName: "Fresh suite",
        caseUpsert: { committed: [{ name: "echo works" }], failed: [] },
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: "mcpjam/anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
        }
      );

      expect(res.status).toBe(201);
      const authoredTest = authorEvalSuiteMock.mock.calls[0][0].tests[0];
      expect(authoredTest.model).toBe("anthropic/claude-haiku-4.5");
      expect(authoredTest.provider).toBe("anthropic");
    });

    it("attaches the named clients after authoring the suite", async () => {
      // A suite authored over the API had no way to name its client, so every
      // CLI/MCP/SDK-created suite read back with an empty Client — and the
      // run route's host selector, which only accepts an ATTACHED host, had
      // nothing to select.
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { listServers: () => ["s1"], disconnectAllServers },
      });
      authorEvalSuiteMock.mockResolvedValue({
        suiteId: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteName: "Fresh suite",
        caseUpsert: { committed: [{ name: "echo works" }], failed: [] },
      });
      mockConvexQueries({
        "hosts:listHosts": () => [{ hostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx", name: "Claude" }],
        "testSuites:getTestSuite": () => ({
          _id: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
          projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
          name: "Fresh suite",
          environment: {
            servers: ["Echo"],
            serverBindings: [{ serverName: "Echo", projectServerId: "s1" }],
          },
        }),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          serverNames: ["Echo"],
          model: "anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
          hosts: [{ host: "Claude", servers: ["Echo"] }],
        }
      );

      expect(res.status).toBe(201);
      expect((await res.json()) as { hosts?: unknown }).toMatchObject({
        hosts: [{ id: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
      });
      expect(convexMutationMock).toHaveBeenCalledWith(
        "testSuites:updateTestSuite",
        {
          suiteId: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
          hostAttachments: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx", selectedServerIds: ["s1"] },
          ],
        }
      );
    });

    it("a suite born an environment suite on the client attaches nothing after", async () => {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { listServers: () => ["s1"], disconnectAllServers },
      });
      authorEvalSuiteMock.mockResolvedValue({
        suiteId: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteName: "Fresh suite",
        caseUpsert: { committed: [{ name: "echo works" }], failed: [] },
      });
      mockConvexQueries({
        "hosts:listHosts": () => [
          { hostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx", name: "Claude" },
        ],
        "testSuites:getTestSuite": () => ({
          _id: "suitenewxxxxxxxxxxxxxxxxxxxxxxxx",
          projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
          name: "Fresh suite",
          environmentIds: ["envxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          environment: { servers: ["Echo"] },
        }),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          serverNames: ["Echo"],
          model: "anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
          hosts: [{ host: "Claude", servers: ["Echo"] }],
        }
      );

      expect(res.status).toBe(201);
      expect((await res.json()) as { hosts?: unknown }).toMatchObject({
        hosts: [{ id: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
      });
      // The picks resolve against this request's servers before authoring.
      expect(
        authorEvalSuiteMock.mock.calls[0][0].environmentHostAttachments
      ).toEqual([
        {
          namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx",
          selectedServerIds: ["s1"],
        },
      ]);
      expect(convexMutationMock).not.toHaveBeenCalledWith(
        "testSuites:updateTestSuite",
        expect.anything()
      );
    });

    it("rejects an unknown client BEFORE authoring anything", async () => {
      // Resolving after the write would leave a half-created suite behind for
      // a request that was never satisfiable.
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { listServers: () => ["s1"], disconnectAllServers },
      });
      mockConvexQueries({
        "hosts:listHosts": () => [{ hostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx", name: "Claude" }],
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites",
        {
          name: "Fresh suite",
          serverIds: ["s1"],
          serverNames: ["Echo"],
          model: "anthropic/claude-haiku-4.5",
          tests: [VALID_CASE],
          hosts: [{ host: "Nope" }],
        }
      );

      expect(res.status).toBe(404);
      expect(authorEvalSuiteMock).not.toHaveBeenCalled();
      expect(convexMutationMock).not.toHaveBeenCalled();
      expect(disconnectAllServers).toHaveBeenCalledTimes(1);
    });
  });

  describe("eval-run concurrency gate", () => {
    it("parses V1_MAX_CONCURRENT_EVAL_RUNS defensively", () => {
      expect(parseMaxConcurrentRuns(undefined)).toBe(2);
      expect(parseMaxConcurrentRuns("bad")).toBe(2); // NaN must not disable the gate
      expect(parseMaxConcurrentRuns("0")).toBe(2);
      expect(parseMaxConcurrentRuns("-3")).toBe(2);
      expect(parseMaxConcurrentRuns("2.5")).toBe(2);
      expect(parseMaxConcurrentRuns("5")).toBe(5);
    });

    it("gates a caller at the limit, isolates other bearers, and frees slots on completion", async () => {
      const app = makeApp();
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      const releaseGates: Array<() => void> = [];
      prepareEvalRunMock.mockImplementation(async () => ({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn(
          () => new Promise<void>((resolve) => releaseGates.push(resolve))
        ),
      }));
      const post = (token: string) =>
        request(
          app,
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs",
          { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", serverIds: ["s1"] },
          token
        );

      // Limit pinned to 2 by the hoisted V1_MAX_CONCURRENT_EVAL_RUNS stub.
      expect((await post("tok")).status).toBe(202);
      expect((await post("tok")).status).toBe(202);

      const gated = await post("tok");
      expect(gated.status).toBe(429);
      expect(await gated.json()).toMatchObject({
        code: "RATE_LIMITED",
        details: { reason: "CONCURRENT_RUN_LIMIT" },
      });

      // A different JWT bearer is a different caller — it must not share
      // the saturated bucket (regression: all JWT callers keyed "anonymous").
      expect((await post("other-tok")).status).toBe(202);

      // Finishing runs releases slots for the gated caller.
      for (const release of releaseGates.splice(0)) release();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(3)
      );
      expect((await post("tok")).status).toBe(202);

      // Drain so later tests start with empty buckets.
      for (const release of releaseGates.splice(0)) release();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(4)
      );
    });
  });


  describe("POST /eval-run-groups", () => {
    // A suite with two attached hosts — the shape a fan-out is for. The route
    // reads `hostAttachments` for names and attachment membership.
    const HOST_SUITE = {
      ...SUITE_DOC,
      hostAttachments: [
        { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx", hostName: "Claude" },
        { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx", hostName: "ChatGPT" },
      ],
    };

    /**
     * A prepare seam whose `execute` never settles until released, so a test
     * can observe the group HOLDING its slot. Returns the release handles and
     * the manager teardown spy.
     */
    function mockPendingLaunches(perCall?: () => Record<string, unknown>) {
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      const releaseGates: Array<() => void> = [];
      let call = 0;
      prepareEvalRunMock.mockImplementation(async () => {
        call += 1;
        return {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: `run${call}`.padEnd(32, "x"),
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn(
            () => new Promise<void>((resolve) => releaseGates.push(resolve))
          ),
          ...(perCall ? perCall() : {}),
        };
      });
      return { releaseGates, disconnectAllServers };
    }

    function hostSuiteQueries(
      extra: Record<string, (args: any) => unknown> = {}
    ) {
      mockConvexQueries({
        "testSuites:getTestSuite": () => HOST_SUITE,
        "testSuites:getSuiteRunServerSelection": () => ({
          serverIds: ["s_alpha"],
          serverNames: ["alpha"],
          source: "hostconfigxxxxxxxxxxxxxxxxxxxxxx",
        }),
        // The group's dry pass resolves each target's host config to run the
        // static admission checks. A plain (non-harness) host by default;
        // the harness test overrides this.
        "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
        ...extra,
      });
    }

    async function drain(
      releaseGates: Array<() => void>,
      disconnectAllServers: ReturnType<typeof vi.fn>,
      expected: number
    ) {
      for (const release of releaseGates.splice(0)) release();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(expected)
      );
    }

    it("applies ONE launch context to every target of a fan-out", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        },
        "tok",
        {
          "x-mcpjam-launcher": JSON.stringify({
            kind: "github_action",
            client: "mcpjam-cli",
          }),
          "x-mcpjam-ci": JSON.stringify({
            provider: "github_actions",
            commitSha: "abc123",
            runId: "42.1",
            job: "evals",
          }),
        }
      );

      expect(res.status).toBe(202);
      expect(prepareEvalRunMock).toHaveBeenCalledTimes(2);
      // One fan-out is one launch by one process. Siblings that badged
      // differently would make one comparison look like two things.
      for (const call of prepareEvalRunMock.mock.calls) {
        expect(call[1]).toMatchObject({
          source: "api",
          launchContext: {
            launcher: { kind: "github_action", client: "mcpjam-cli" },
            ciMetadata: {
              provider: "github_actions",
              commitSha: "abc123",
              pipelineId: "42.1",
              jobId: "evals",
            },
          },
        });
      }
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("sends the SAME approvals to every target of a fan-out", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();

      const approvals = [
        { testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason: "Reviewed against the rubric." },
      ];
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          importApprovals: approvals,
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );

      expect(res.status).toBe(202);
      expect(prepareEvalRunMock).toHaveBeenCalledTimes(2);
      // A case's approximation is approximated the same way on each target,
      // so one human decision covers the whole fan-out. Approving per target
      // would turn one decision into N, and refusing every target after the
      // first would fail a launch the caller approved.
      for (const call of prepareEvalRunMock.mock.calls) {
        expect(call[1]).toMatchObject({ importApprovals: approvals });
      }
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("runs every target of a fan-out in the mode it asked for", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          mode: "frozen",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(202);
      expect(prepareEvalRunMock).toHaveBeenCalledTimes(2);
      for (const call of prepareEvalRunMock.mock.calls) {
        expect(call[1]).toMatchObject({ mode: "frozen" });
      }
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("reports an import refusal as a validation failure, not INTERNAL_ERROR", async () => {
      hostSuiteQueries();
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      // What `startTestSuiteRun` throws for a selected approximation carrying
      // no approval.
      prepareEvalRunMock.mockRejectedValue(
        Object.assign(new Error("Uncaught ConvexError: not approved"), {
          data: {
            code: "IMPORT_INELIGIBLE",
            message:
              'Case "c_refund" was imported as "approximated" — approve it for this run or exclude it.',
            reason: "approval_required",
          },
        })
      );

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );

      expect(res.status).toBe(202);
      const body = (await res.json()) as {
        targets: Array<{ error?: { code?: string; message?: string } }>;
      };
      // `describeLaunchFailure` keeps a WebRouteError's code and flattens
      // everything else to INTERNAL_ERROR. Reporting a server fault for a
      // decision the CALLER can make — approve the case or exclude it — sends
      // them to the wrong place entirely.
      expect(body.targets[0]?.error?.code).toBe("VALIDATION_ERROR");
      expect(body.targets[0]?.error?.message).toMatch(/approximated/);
    });

    it("keeps a credit refusal's recovery on the failed target", async () => {
      hostSuiteQueries();
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      const recovery = {
        version: 1,
        reason: "allowance_exhausted",
        action: "upgrade_plan",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
        plan: "pro",
      };
      // What the recorder throws when the organization cannot pay to start.
      prepareEvalRunMock.mockRejectedValue(
        new WebRouteError(403, ErrorCode.FORBIDDEN, "Out of credits.", {
          reason: "PLATFORM_FEE_REQUIRED",
          recovery,
        })
      );

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );

      expect(res.status).toBe(202);
      const body = (await res.json()) as {
        targets: Array<{ error?: Record<string, unknown> }>;
      };
      expect(body.targets[0]?.error).toEqual({
        code: "FORBIDDEN",
        message: "Out of credits.",
        recovery,
      });
    });

    it("keeps the backend's mark that a target's key was already refused", async () => {
      hostSuiteQueries();
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      const recovery = {
        version: 1,
        reason: "allowance_exhausted",
        action: "upgrade_plan",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
        plan: "pro",
      };
      prepareEvalRunMock.mockRejectedValue(
        new WebRouteError(403, ErrorCode.FORBIDDEN, "Out of credits.", {
          reason: "PLATFORM_FEE_REQUIRED",
          recovery,
          idempotentReplay: true,
        })
      );

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
          idempotencyKey: "group-key",
        }
      );

      expect(res.status).toBe(202);
      const body = (await res.json()) as {
        targets: Array<{ error?: Record<string, unknown> }>;
      };
      expect(body.targets[0]?.error).toEqual({
        code: "FORBIDDEN",
        message: "Out of credits.",
        recovery,
        idempotentReplay: true,
      });
    });

    it("refuses a caller-supplied approver on the group body (400, no launch)", async () => {
      hostSuiteQueries();
      mockPendingLaunches();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          importApprovals: [
            { testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", reason: "ok", approvedBy: "user_9" },
          ],
          targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );

      expect(res.status).toBe(400);
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("launches unattached environments when ephemeralEnvironment is true", async () => {
      mockConvexQueries({
        "testSuites:getTestSuite": () => ({
          ...SUITE_DOC,
          environmentIds: [],
        }),
        "projectEnvironments:getEnvironment": () => ({
          environmentId: "envadhocxxxxxxxxxxxxxxxxxxxxxxxx",
          projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
          name: "Adhoc",
        }),
        "projectEnvironments:resolveEnvironmentForLaunch": () => ({
          environmentRef: {
            environmentId: "envadhocxxxxxxxxxxxxxxxxxxxxxxxx",
            name: "Adhoc",
            revision: 1,
          },
          hostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx",
          hostConfigId: "hc_1",
          selectedServerIds: ["s_env"],
          effectiveServerIds: ["s_env"],
          servers: [{ serverId: "s_env", name: "env" }],
        }),
        "hosts:getHost": () => ({ config: { hostStyle: "mcpjam" } }),
      });
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          ephemeralEnvironment: true,
          targets: [{ environmentId: "envadhocxxxxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );

      expect(res.status).toBe(202);
      expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
        environmentId: "envadhocxxxxxxxxxxxxxxxxxxxxxxxx",
        ephemeralEnvironment: true,
      });
      await drain(releaseGates, disconnectAllServers, 1);
    });

    it("launches one run per target under a single minted group id", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );

      expect(res.status).toBe(202);
      const body = (await res.json()) as any;
      expect(body.outcome).toBe("started");
      expect(body.startedCount).toBe(2);
      expect(body.failedCount).toBe(0);
      expect(typeof body.runGroupId).toBe("string");
      expect(body.targets.map((entry: any) => entry.target.name)).toEqual([
        "Claude",
        "ChatGPT",
      ]);
      expect(body.targets.every((entry: any) => entry.status === "started")).toBe(
        true
      );
      // The entry discriminant owns `status`; the RUN's own status is
      // `runStatus`, so a reader can never branch on the wrong one.
      expect(body.targets[0].runStatus).toBe("running");
      // Deprecated mirrors of the first started run, for readers written
      // against the single-run receipt.
      expect(body.runId).toBe("run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx");
      expect(body.status).toBe("running");

      // Every sibling carries the SAME group id, and each target's own host.
      const groupIds = prepareEvalRunMock.mock.calls.map(
        (call) => call[1].runGroupId
      );
      expect(new Set(groupIds).size).toBe(1);
      expect(groupIds[0]).toBe(body.runGroupId);
      expect(
        prepareEvalRunMock.mock.calls.map((call) => call[1].namedHostId)
      ).toEqual(["hostclaudexxxxxxxxxxxxxxxxxxxxxx", "hostchatgptxxxxxxxxxxxxxxxxxxxxx"]);

      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("holds ONE slot for the whole group, and releases it only after the LAST sibling", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const app = makeApp();

      const group = await request(
        app,
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(group.status).toBe(202);

      // Two targets under ONE slot: with the cap at 2, a single further launch
      // still fits. Charging per target would have exhausted the cap here,
      // which is what makes a 3-target fan-out unlaunchable.
      const single = await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        serverIds: ["s1"],
      });
      expect(single.status).toBe(202);

      // …and the next one is gated, so the group's slot is genuinely held.
      const gated = await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        serverIds: ["s1"],
      });
      expect(gated.status).toBe(429);

      // Release exactly ONE sibling: the group still owns its slot.
      releaseGates.splice(0, 1)[0]!();
      await vi.waitFor(() =>
        expect(disconnectAllServers).toHaveBeenCalledTimes(1)
      );
      expect(
        (
          await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            serverIds: ["s1"],
          })
        ).status
      ).toBe(429);

      await drain(releaseGates, disconnectAllServers, 3);
      expect(
        (
          await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            serverIds: ["s1"],
          })
        ).status
      ).toBe(202);
      await drain(releaseGates, disconnectAllServers, 4);
    });

    it("RATE_LIMITs a group when the caller is already at the cap", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const app = makeApp();
      for (let i = 0; i < 2; i += 1) {
        expect(
          (
            await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              serverIds: ["s1"],
            })
          ).status
        ).toBe(202);
      }
      const res = await request(
        app,
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }] }
      );
      expect(res.status).toBe(429);
      expect(await res.json()).toMatchObject({
        code: "RATE_LIMITED",
        details: { reason: "CONCURRENT_RUN_LIMIT" },
      });
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("a PARTIAL group releases the slot fully — the failed target never reaches a .finally", async () => {
      hostSuiteQueries();
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      const releaseGates: Array<() => void> = [];
      let call = 0;
      prepareEvalRunMock.mockImplementation(async () => {
        call += 1;
        if (call === 2) throw new Error("environment revision conflict");
        return {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          caseUpsert: { committed: [], failed: [] },
          recorder: { finalize: vi.fn() },
          execute: vi.fn(
            () => new Promise<void>((resolve) => releaseGates.push(resolve))
          ),
        };
      });

      const app = makeApp();
      const res = await request(
        app,
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(202);
      const body = (await res.json()) as any;
      expect(body.outcome).toBe("partial");
      expect(body.startedCount).toBe(1);
      expect(body.failedCount).toBe(1);
      expect(body.targets[1]).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("revision conflict") },
      });
      // A runtime per-target failure does NOT abort its siblings.
      expect(body.runId).toBe("run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx");

      // The failed target decremented in the launch loop, so releasing the one
      // started sibling releases the whole group's slot.
      await drain(releaseGates, disconnectAllServers, 1);
      expect(
        (
          await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            serverIds: ["s1"],
          })
        ).status
      ).toBe(202);
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("an ALL-FAILED group releases its slot — a leak here bricks the org's quota", async () => {
      hostSuiteQueries();
      const disconnectAllServers = vi.fn().mockResolvedValue(undefined);
      createAuthorizedManagerMock.mockResolvedValue({
        manager: { disconnectAllServers },
        oauthServerUrls: {},
        authenticatedUserId: null,
      });
      prepareEvalRunMock.mockRejectedValue(new Error("backend unavailable"));

      const app = makeApp();
      const res = await request(
        app,
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(202);
      const body = (await res.json()) as any;
      expect(body.outcome).toBe("failed");
      expect(body.startedCount).toBe(0);
      expect(body.failedCount).toBe(2);
      // No first started run to mirror — the deprecated fields stay ABSENT
      // rather than inventing one.
      expect(body.runId).toBeUndefined();

      // The slot must be back. Two fresh single launches both fit.
      const { releaseGates, disconnectAllServers: d2 } = mockPendingLaunches();
      for (let i = 0; i < 2; i += 1) {
        expect(
          (
            await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
              suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
              serverIds: ["s1"],
            })
          ).status
        ).toBe(202);
      }
      await drain(releaseGates, d2, 2);
    });

    it("rejects an unattached target with ZERO runs started", async () => {
      hostSuiteQueries();
      mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostnopexxxxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        details: { reason: "HOST_NOT_ATTACHED" },
      });
      // The whole point of validating first: nothing spent on a request that
      // was never satisfiable.
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("rejects a HETEROGENEOUS target list", async () => {
      hostSuiteQueries();
      mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        details: { reason: "HETEROGENEOUS_TARGETS" },
      });
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("rejects more targets than the fan-out bound allows", async () => {
      hostSuiteQueries();
      mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: Array.from({ length: MAX_RUN_GROUP_TARGETS + 1 }, (_, i) => ({
            namedHostId: `host_${i}`,
          })),
        }
      );
      expect(res.status).toBe(400);
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("refuses a target whose host selects an unavailable harness, before any sibling starts", async () => {
      // The static half of the harness admission gate, run during the group's
      // dry pass. Without it target 1 would already be spending when target 2
      // failed a check that needed no run row.
      //
      // The unavailability is stated by the FIXTURE, not inherited from the
      // machine: switching broker delivery off makes the shared runtime check
      // fail for a reason this test controls, so a CI box that happens to
      // carry harness credentials still exercises the refusal.
      process.env.MCPJAM_HARNESS_BROKER_DELIVERY = "false";
      hostSuiteQueries({
        "hosts:getHost": () => ({ config: { harness: "claude-code" } }),
      });
      mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
      expect(body.message).toContain("Claude");
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("admits harness targets this machine runs, asking once per harness with the member's sign-in", async () => {
      // No cloud computer here: judged as cloud runs, these would be refused.
      localVenueMock.mockResolvedValue(true);
      localMachineMock.mockReturnValue(true);
      hostSuiteQueries({
        "hosts:getHost": () => ({ config: { harness: "claude-code" } }),
      });
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(202);
      expect(localVenueMock).toHaveBeenCalledTimes(1);
      expect(localVenueMock).toHaveBeenCalledWith(
        "claude-code",
        "tok",
        "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
        { scope: "unattended" }
      );
      expect(prepareEvalRunMock).toHaveBeenCalledTimes(2);
      await drain(releaseGates, disconnectAllServers, 2);
    });

    it("says why this machine can't run a harness target, before any target starts", async () => {
      const explained =
        "Couldn't run Claude Code on this machine because it isn't set up for this project. Set it up in the Playground, then run the eval again.";
      explainMock.mockResolvedValue(explained);
      hostSuiteQueries({
        "hosts:getHost": () => ({ config: { harness: "claude-code" } }),
      });
      mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.details).toMatchObject({
        reason: "HARNESS_UNAVAILABLE",
        harness: "claude-code",
      });
      expect(body.message).toBe(
        `Host "Claude" (hostclaudexxxxxxxxxxxxxxxxxxxxxx): ${explained}`
      );
      expect(explainMock).toHaveBeenCalledWith({
        admission: expect.objectContaining({ ok: false, harness: "claude-code" }),
        bearer: "tok",
        projectId: "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
      });
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("judges an ENVIRONMENT target against its OWN host, not the suite default", async () => {
      // An environment pins a `hostId`, and that is the host whose config the
      // run row freezes. Judging the suite's default host instead would admit
      // an environment pinned to a harness this server cannot drive — the
      // exact mis-attribution the gate exists to stop.
      process.env.MCPJAM_HARNESS_BROKER_DELIVERY = "false";
      mockConvexQueries({
        "testSuites:getTestSuite": () => ({
          ...SUITE_DOC,
          environmentIds: ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
        }),
        "projectEnvironments:listEnvironments": () => [
          { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging" },
          { environmentId: "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Prod" },
        ],
        "projectEnvironments:resolveEnvironmentForLaunch": () => ({
          environmentRef: { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging", revision: 1 },
          hostId: "hostharnessxxxxxxxxxxxxxxxxxxxxx",
          selectedServerIds: ["s_env"],
        }),
        "testSuites:getSuiteRunServerSelection": () => ({
          serverIds: ["s_env"],
          serverNames: ["env server"],
          source: "environment",
        }),
        // The SUITE default is a plain host; only the environment's own host
        // carries the harness. A gate reading the wrong one answers 202.
        "hostConfigsV2:getSuiteConfig": () => ({ hostStyle: "mcpjam" }),
        "hosts:getHost": (args: any) =>
          args?.hostId === "hostharnessxxxxxxxxxxxxxxxxxxxxx"
            ? { config: { harness: "claude-code" } }
            : { config: { hostStyle: "mcpjam" } },
      });
      mockPendingLaunches();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }, { environmentId: "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        details: { reason: "HARNESS_UNAVAILABLE" },
      });
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("judges an ENVIRONMENT target on its MODEL OVERRIDE, not the host's model", async () => {
      // The host pins a model Codex runs (gpt-5.5); the environment overrides
      // it with one the pinned Codex CLI runs without tools. The run executes
      // the override, so the dry run must refuse — judging the host's model
      // would answer 202 and fail (or run tool-less) after siblings started.
      vi.stubEnv("MCPJAM_HARNESS_BROKER_DELIVERY", "true");
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc_token");
      vi.stubEnv("E2B_API_KEY", "e2b-test");
      vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "terminal-secret-16+");
      try {
        mockConvexQueries({
          "testSuites:getTestSuite": () => ({
            ...SUITE_DOC,
            environmentIds: ["env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          }),
          "projectEnvironments:listEnvironments": () => [
            { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging" },
            { environmentId: "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Prod" },
          ],
          "projectEnvironments:resolveEnvironmentForLaunch": () => ({
            environmentRef: { environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", name: "Staging", revision: 1 },
            hostId: "hostharnessxxxxxxxxxxxxxxxxxxxxx",
            selectedServerIds: ["s_env"],
            modelId: "openai/gpt-5.6-luna",
            effectiveModelId: "openai/gpt-5.6-luna",
            modelSource: "environment",
          }),
          "testSuites:getSuiteRunServerSelection": () => ({
            serverIds: ["s_env"],
            serverNames: ["env server"],
            source: "environment",
          }),
          "hostConfigsV2:getSuiteConfig": () => ({ hostStyle: "mcpjam" }),
          "hosts:getHost": () => ({
            config: { harness: "codex", modelId: "openai/gpt-5.5" },
          }),
        });
        mockPendingLaunches();

        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
          {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            targets: [{ environmentId: "env1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }, { environmentId: "env2xxxxxxxxxxxxxxxxxxxxxxxxxxxx" }],
          }
        );
        expect(res.status).toBe(400);
        const body = (await res.json()) as any;
        expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
        expect(body.message).toMatch(/not.*verified/);
        expect(prepareEvalRunMock).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("REJECTS a knob this route does not carry instead of dropping it", async () => {
      // `serverIds` and `refreshSnapshot` are single-run-only, and they are
      // precisely what a caller adapting a working single-run body will try.
      // Stripping them would answer 202 while discarding the thing asked for.
      hostSuiteQueries();
      mockPendingLaunches();
      for (const knob of [{ serverIds: ["s_alpha"] }, { refreshSnapshot: true }]) {
        const res = await request(
          makeApp(),
          "POST",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
          {
            suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
            targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
            ...knob,
          }
        );
        expect(res.status).toBe(400);
        expect((await res.json()) as any).toMatchObject({
          code: "VALIDATION_ERROR",
        });
      }
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("deduplicates repeated targets instead of launching twice", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
            { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
          ],
        }
      );
      expect(res.status).toBe(202);
      expect(((await res.json()) as any).startedCount).toBe(1);
      expect(prepareEvalRunMock).toHaveBeenCalledTimes(1);
      await drain(releaseGates, disconnectAllServers, 1);
    });

    it("normalizes the PUBLIC match-option vocabulary and forwards the knobs", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" }],
          iterationOverride: 3,
          caseIds: ["case1xxxxxxxxxxxxxxxxxxxxxxxxxxx"],
          matchOptionsOverride: {
            toolCallOrder: "in-order",
            extraToolCalls: "unlimited",
            arguments: "partial",
          },
          skillsOverride: "exclude",
          notes: "nightly",
          passCriteria: { minimumPassRate: 80 },
        }
      );
      expect(res.status).toBe(202);
      const forwarded = prepareEvalRunMock.mock.calls[0][1];
      expect(forwarded.iterationOverride).toBe(3);
      expect(forwarded.caseIds).toEqual(["case1xxxxxxxxxxxxxxxxxxxxxxxxxxx"]);
      expect(forwarded.skillsOverride).toBe("exclude");
      expect(forwarded.notes).toBe("nightly");
      expect(forwarded.passCriteria).toEqual({ minimumPassRate: 80 });
      expect(forwarded.matchOptionsOverride).toEqual({
        toolCallOrder: "superset",
        maxExtraToolCalls: null,
        argumentMatching: "partial",
      });
      await drain(releaseGates, disconnectAllServers, 1);
    });

    it("replays a keyed group onto the SAME group id and the same per-target run keys", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const app = makeApp();
      const body = {
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        targets: [
          { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
          { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
        ],
        idempotencyKey: "trigger-42",
      };

      const first = (await (
        await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups", body)
      ).json()) as any;
      const firstKeys = prepareEvalRunMock.mock.calls.map(
        (call) => call[1].idempotencyKey
      );
      // Each target gets its OWN derived key. One shared key would return
      // target 1's run for every target; no key at all would double-launch.
      expect(new Set(firstKeys).size).toBe(2);

      await drain(releaseGates, disconnectAllServers, 2);
      prepareEvalRunMock.mockClear();

      // Simulate a retry after a crash mid-launch: the SAME request replays.
      const { releaseGates: gates2, disconnectAllServers: d2 } =
        mockPendingLaunches();
      const replay = (await (
        await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups", body)
      ).json()) as any;
      expect(replay.runGroupId).toBe(first.runGroupId);
      expect(
        prepareEvalRunMock.mock.calls.map((call) => call[1].idempotencyKey)
      ).toEqual(firstKeys);
      await drain(gates2, d2, 2);
    });

    it("keys an unkeyed group and returns the key, so its replay dedupes", async () => {
      hostSuiteQueries();
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const app = makeApp();
      const body = {
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        targets: [
          { namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx" },
          { namedHostId: "hostchatgptxxxxxxxxxxxxxxxxxxxxx" },
        ],
      };
      const first = (await (
        await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups", body)
      ).json()) as any;
      expect(typeof first.idempotencyKey).toBe("string");
      const firstKeys = prepareEvalRunMock.mock.calls.map(
        (call) => call[1].idempotencyKey
      );
      expect(new Set(firstKeys).size).toBe(2);
      await drain(releaseGates, disconnectAllServers, 2);
      prepareEvalRunMock.mockClear();

      const { releaseGates: gates2, disconnectAllServers: d2 } =
        mockPendingLaunches();
      const replay = (await (
        await request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups", {
          ...body,
          idempotencyKey: first.idempotencyKey,
        })
      ).json()) as any;
      expect(replay.runGroupId).toBe(first.runGroupId);
      expect(
        prepareEvalRunMock.mock.calls.map((call) => call[1].idempotencyKey)
      ).toEqual(firstKeys);
      await drain(gates2, d2, 2);
    });

    it("does not treat a client-supplied runGroupId on the single-run route as a group", async () => {
      mockConvexQueries({
        "testSuites:getSuiteRunServerSelection": () => ({
          serverIds: ["s_alpha"],
          serverNames: ["alpha"],
        }),
      });
      const { releaseGates, disconnectAllServers } = mockPendingLaunches();
      const app = makeApp();
      const post = () =>
        request(app, "POST", "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs", {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          runGroupId: "client-minted",
        });

      const first = await post();
      expect(first.status).toBe(202);
      // Echoed as a label…
      expect((await first.json()) as any).toMatchObject({
        runGroupId: "client-minted",
      });
      expect((await post()).status).toBe(202);
      // …and metered as N independent launches, not one group.
      expect((await post()).status).toBe(429);
      await drain(releaseGates, disconnectAllServers, 2);
    });
  });

  describe("POST /eval-suites/:suiteId/environments", () => {
    it("appends atomically and reports the resulting attachment list", async () => {
      // NOT a read-modify-write on the replace door: that would silently
      // detach an environment someone else attached in between, and the
      // compose-and-run path attaches on every launch.
      mockConvexQueries();
      convexMutationMock.mockResolvedValue({
        attached: true,
        environmentIds: ["envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        { environmentId: "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        attached: true,
        environmentIds: ["envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
      });
      expect(convexMutationMock).toHaveBeenCalledWith(
        "testSuites:attachEnvironment",
        { suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx", environmentId: "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
      );
    });

    it("reports an already-attached environment as a no-op, not a failure", async () => {
      // What lets a retried compose-and-run converge.
      mockConvexQueries();
      convexMutationMock.mockResolvedValue({
        attached: false,
        environmentIds: ["envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
      });
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        { environmentId: "envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).attached).toBe(false);
    });

    it("404s a suite from another project before touching the backend", async () => {
      mockConvexQueries({
        "testSuites:getTestSuite": () => ({
          ...SUITE_DOC,
          projectId: "other",
        }),
      });
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        { environmentId: "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
      );
      expect(res.status).toBe(404);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("names the alternative when the backend has no atomic append yet", async () => {
      mockConvexQueries();
      convexMutationMock.mockRejectedValue(
        new Error("Could not find public function for 'testSuites'")
      );
      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        { environmentId: "envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.details.reason).toBe("ATTACH_UNAVAILABLE");
      expect(body.message).toContain("environmentIds");
    });

    it("404s a malformed body environmentId WITHOUT calling the mutation", async () => {
      // The path `suiteId` was gated and the BODY id next to it was not, so a
      // joined pair here reached `v.id('projectEnvironments')` and came back as
      // production's redacted string — which the WRITE translator has no
      // argument-validation branch for, so it answered its terminal 500:
      // `origin=mcpjam`, captured, paging. The absent mutation call is the
      // assertion that pins this to the boundary rather than to a translator.
      mockConvexQueries();
      convexMutationMock.mockClear();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          environmentId:
            "envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        }
      );

      expect(res.status).toBe(404);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });
  });

  /**
   * The grouped-launch route is where the incident's shape came FROM: it hands
   * a model N run ids, and `operations.ts` tells it to poll "the returned
   * runId" (singular). Its own request body took the same treatment the run-id
   * path segment did — a plain string — so the identical joined-ids value
   * arrived here and produced the identical page.
   */
  describe("POST /eval-run-groups — target id shapes", () => {
    const JOINED_ENV =
      "envaxxxxxxxxxxxxxxxxxxxxxxxxxxxx envbxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
    const JOINED_HOST =
      "hostclaudexxxxxxxxxxxxxxxxxxxxxx hostchatgptxxxxxxxxxxxxxxxxxxxxx";

    it("404s a joined environmentId before any run starts", async () => {
      mockConvexQueries();
      prepareEvalRunMock.mockClear();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          ephemeralEnvironment: true,
          targets: [{ environmentId: JOINED_ENV }],
        }
      );

      expect(res.status).toBe(404);
      // ZERO runs started, which is this route's whole contract: a group that
      // starts target 1 and then rejects target 2 has already spent.
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("404s a joined namedHostId before any run starts", async () => {
      mockConvexQueries({
        "testSuites:getTestSuite": () => ({
          ...SUITE_DOC,
          hostAttachments: [
            {
              namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx",
              hostName: "Claude",
            },
          ],
        }),
      });
      prepareEvalRunMock.mockClear();

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: JOINED_HOST }],
        }
      );

      expect(res.status).toBe(404);
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    });

    it("keeps the 400 for a WELL-SHAPED id that is merely unattached", async () => {
      // The two answers must stay distinguishable. "Not a Convex id" is a 404
      // like any unnameable resource; "a real id, not attached to this suite"
      // keeps its 400 and its list of what IS acceptable — which is the only
      // one of the two a caller can act on.
      mockConvexQueries({
        "testSuites:getTestSuite": () => ({
          ...SUITE_DOC,
          hostAttachments: [
            {
              namedHostId: "hostclaudexxxxxxxxxxxxxxxxxxxxxx",
              hostName: "Claude",
            },
          ],
        }),
      });

      const res = await request(
        makeApp(),
        "POST",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-run-groups",
        {
          suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
          targets: [{ namedHostId: "hostnopexxxxxxxxxxxxxxxxxxxxxxxx" }],
        }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).details.reason).toBe("HOST_NOT_ATTACHED");
    });
  });

  describe("eval read proxies", () => {
    it("returns the run DTO for a project-matched run", async () => {
      const resumeSelection = { caseIds: [], totalCaseCount: 1 };
      mockConvexQueries({
        "testSuites:getTestSuiteRun": () => RUN_DOC,
        "testSuites:getTestSuiteRunResumeSelection": () => resumeSelection,
      });
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        resumeSelection,
        id: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
        environment: null,
        runNumber: 3,
        status: "completed",
        result: "passed",
        summary: { total: 2, passed: 2, failed: 0, passRate: 1 },
        source: "api",
        notes: null,
        // `null`, never omitted — the same convention `judges` uses below, and
        // for the same reason: a caller must be able to tell "no waiver in
        // force" from "an API deployment that does not report one", and an
        // absent field collapses those into one answer.
        gateWaiver: null,
        createdAt: 1,
        completedAt: 2,
        // Always present on the detail, so a caller can branch on
        // `judges.<name>.status` without first proving the field exists.
        // `null` here means this run was never sent to that judge.
        judges: {
          goalCompletion: {
            status: null,
            errorCode: null,
            summary: null,
            generatedAt: null,
            modelUsed: null,
            threshold: null,
            cases: [],
          },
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
      });
    });

    it("reads through convexReadFetch, so an upstream failure keeps its HTTP status", async () => {
      // Without this fetch the client drops the status of a non-2xx Convex
      // answer, and Sentry gets an empty `Error` (INSPECTOR-HONO-17).
      convexQueryMock.mockResolvedValueOnce(RUN_DOC);
      await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      );
      expect(ConvexHttpClient).toHaveBeenCalledWith(
        "https://convex.example.com",
        { fetch: convexReadFetch }
      );
    });

    it.each([
      ["createConvexClient", () => createConvexClient("tok")],
      ["createConvexClients", () => createConvexClients("tok").convexClient],
    ])("%s reads through convexReadFetch too", (_factory, create) => {
      // The shared factories serve most v1 routes and the eval run writes;
      // their failures reach Sentry through the same strict boundary.
      create();
      expect(ConvexHttpClient).toHaveBeenCalledTimes(1);
      expect(ConvexHttpClient).toHaveBeenCalledWith(
        "https://convex.example.com",
        { fetch: convexReadFetch },
      );
    });

    it("surfaces a RECORDED execution engine, and only when the run has one", async () => {
      // The omission case is pinned by the exact-match assertion above: a run
      // whose snapshot predates the field must not acquire `executionEngine`,
      // because absent means UNKNOWN and reporting `emulated` would be a claim
      // about a run nobody attributed.
      convexQueryMock.mockResolvedValueOnce({
        ...RUN_DOC,
        configSnapshot: { executionEngine: "harness:claude-code" },
      });
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      );
      expect(res.status).toBe(200);
      expect((await res.json()) as any).toMatchObject({
        id: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        executionEngine: "harness:claude-code",
      });
    });

    /**
     * The accounts a run used. The backend has already removed every email
     * this caller may not see, so the route forwards what it was given: an
     * email the backend kept, and none where it removed one.
     */
    describe("accounts", () => {
      // Fake values only.
      const PROJECT_ACCOUNT = {
        serverId: "srvasanaxxxxxxxxxxxxxxxxxxxxxxxx",
        kind: "shared",
        connectionId: "connsharedxxxxxxxxxxxxxxxxxxxxxx",
        name: "QA bot",
        tokenStoredBy: "Ana Ruiz",
        tokenStoredAt: 1763372820000,
        tokenUploaded: true,
        identity: {
          source: "token",
          subject: "qa-bot",
          issuer: "https://auth.example.com",
          email: "qa-bot@example.com",
          emailSource: "token",
        },
      };
      // A teammate's personal account, read by someone else: the backend
      // kept the name and subject and removed the email.
      const PERSONAL_ACCOUNT = {
        serverId: "srvlinearxxxxxxxxxxxxxxxxxxxxxxx",
        kind: "account",
        connectionId: "connpersonalxxxxxxxxxxxxxxxxxxxx",
        name: "test-automation-1",
        profileId: "profile-123",
        tokenExpiresAt: 1763376420000,
        identity: { source: "profile", name: "Test Automation", subject: "profile-123" },
      };

      it("returns each account on a run read, with an email only where the backend kept one", async () => {
        convexQueryMock.mockResolvedValueOnce({
          ...RUN_DOC,
          accountsAtRun: [PROJECT_ACCOUNT, PERSONAL_ACCOUNT],
        });
        const res = await request(
          makeApp(),
          "GET",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { accounts?: unknown[] };
        expect(body.accounts).toEqual([
          {
            serverId: "srvasanaxxxxxxxxxxxxxxxxxxxxxxxx",
            accountId: "connsharedxxxxxxxxxxxxxxxxxxxxxx",
            name: "QA bot",
            kind: "project",
            tokenUploaded: true,
            tokenStoredBy: "Ana Ruiz",
            tokenStoredAt: 1763372820000,
            identity: {
              source: "token",
              subject: "qa-bot",
              issuer: "https://auth.example.com",
              email: "qa-bot@example.com",
              emailSource: "token",
            },
          },
          {
            serverId: "srvlinearxxxxxxxxxxxxxxxxxxxxxxx",
            accountId: "connpersonalxxxxxxxxxxxxxxxxxxxx",
            name: "test-automation-1",
            kind: "personal",
            tokenExpiresAt: 1763376420000,
            identity: {
              source: "profile",
              name: "Test Automation",
              subject: "profile-123",
            },
          },
        ]);
        expect(JSON.stringify(body.accounts?.[1])).not.toContain("@");
      });

      it("lists accounts per run, and omits them on a run that recorded none", async () => {
        mockConvexQueries({
          "testSuites:listTestSuiteRuns": () => [
            { ...RUN_DOC, accountsAtRun: [PERSONAL_ACCOUNT] },
            { ...RUN_DOC, _id: "run2xxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
          ],
        });
        const res = await request(
          makeApp(),
          "GET",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-suites/suite1xxxxxxxxxxxxxxxxxxxxxxxxxx/runs"
        );
        expect(res.status).toBe(200);
        const { items } = (await res.json()) as {
          items: Array<{ id: string; accounts?: Array<{ name: string }> }>;
        };
        expect(items[0]?.accounts?.map((account) => account.name)).toEqual([
          "test-automation-1",
        ]);
        expect(items[1]?.id).toBe("run2xxxxxxxxxxxxxxxxxxxxxxxxxxxx");
        expect(items[1]).not.toHaveProperty("accounts");
      });
    });

    /**
     * The import-eligibility projection on the run DTO.
     *
     * This object decides whether a run may gate a deploy, so what a
     * partially-valid payload does matters more than what a good one does:
     * a gate cannot tell a missing field from a satisfied one, so half a
     * projection is worse than none.
     */
    describe("importEligibility", () => {
      const ELIGIBILITY = {
        status: "incomplete",
        gateable: false,
        importedCaseCount: 3,
        claimedExactCaseIds: ["case1xxxxxxxxxxxxxxxxxxxxxxxxxxx"],
        approvedApproximationCaseIds: ["case2xxxxxxxxxxxxxxxxxxxxxxxxxxx"],
        approvedApproximationReceipts: [
          {
            testCaseId: "case2xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            caseKey: "ui_abc",
            sourceCaseKey: "upstream/refunds/out-of-window",
            approvedBy: "user_9",
            approvedAt: 1756100000000,
            reason: "Reviewed against the upstream rubric.",
          },
        ],
        issues: [
          {
            code: "APPROXIMATION_NOT_APPROVED",
            testCaseId: "case3xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            caseKey: "ui_def",
            toolName: "render_gone",
          },
        ],
      };

      async function readRun(importEligibility: unknown) {
        convexQueryMock.mockResolvedValueOnce({
          ...RUN_DOC,
          ...(importEligibility !== undefined ? { importEligibility } : {}),
        });
        const res = await request(
          makeApp(),
          "GET",
          "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
        );
        expect(res.status).toBe(200);
        return (await res.json()) as { importEligibility?: unknown };
      }

      it("projects the eligibility, receipts and issues field by field", async () => {
        expect((await readRun(ELIGIBILITY)).importEligibility).toEqual(
          ELIGIBILITY
        );
      });

      it("omits the field entirely when the platform reported none", async () => {
        // Absence says "this deployment has no opinion"; `legacy` says "there
        // were no imported cases". A gate reading the second where the first
        // was true would vouch for a run nobody had checked.
        expect("importEligibility" in (await readRun(undefined))).toBe(false);
      });

      it("drops internal fields the platform sent alongside the contract", async () => {
        const body = await readRun({
          ...ELIGIBILITY,
          internalCursor: "should not be published",
          approvedApproximationReceipts: [
            {
              ...ELIGIBILITY.approvedApproximationReceipts[0],
              internalActorEmail: "someone@example.test",
            },
          ],
        });
        // Spreading whatever the platform sent would publish every field it
        // gains next without anybody deciding to — and a public field cannot
        // be un-published once a client depends on it.
        expect(body.importEligibility).toEqual(ELIGIBILITY);
      });

      it.each([
        ["an unknown status", { ...ELIGIBILITY, status: "probably-fine" }],
        ["a non-boolean gateable", { ...ELIGIBILITY, gateable: "false" }],
        ["no importedCaseCount", { ...ELIGIBILITY, importedCaseCount: null }],
        // The LISTS are validated exactly like the scalars. Coercing a
        // malformed one to `[]` would publish a projection that reads as
        // complete while the evidence behind it is missing — an `eligible`
        // run whose approval audit silently became empty.
        [
          "a missing claimedExactCaseIds",
          { ...ELIGIBILITY, claimedExactCaseIds: undefined },
        ],
        [
          "a non-array approvedApproximationCaseIds",
          { ...ELIGIBILITY, approvedApproximationCaseIds: "case2xxxxxxxxxxxxxxxxxxxxxxxxxxx" },
        ],
        [
          "a non-string entry among the case ids",
          { ...ELIGIBILITY, claimedExactCaseIds: ["case1xxxxxxxxxxxxxxxxxxxxxxxxxxx", 7] },
        ],
        [
          "a non-array approvedApproximationReceipts",
          { ...ELIGIBILITY, approvedApproximationReceipts: {} },
        ],
        ["a non-array issues", { ...ELIGIBILITY, issues: null }],
        [
          "an issue carrying no code",
          { ...ELIGIBILITY, issues: [{ testCaseId: "case2xxxxxxxxxxxxxxxxxxxxxxxxxxx" }] },
        ],
      ] as const)("drops the whole projection given %s", async (_l, payload) => {
        // Not partially projected: a gate cannot tell a missing field from a
        // satisfied one, and absence is already handled correctly downstream
        // as "older deployment, behave as before".
        expect("importEligibility" in (await readRun(payload))).toBe(false);
      });

      it("drops the whole projection for a receipt missing who, when, why, or which case", async () => {
        const body = await readRun({
          ...ELIGIBILITY,
          approvedApproximationReceipts: [
            ELIGIBILITY.approvedApproximationReceipts[0],
            { testCaseId: "case4xxxxxxxxxxxxxxxxxxxxxxxxxxx", approvedBy: "user_9", reason: "no time" },
          ],
        });
        // Every field of a receipt is load-bearing. One missing `approvedAt`
        // is not a weaker receipt; it is one a reader would have to guess at.
        //
        // The whole projection goes rather than just that entry: dropping the
        // entry alone would leave `approvedApproximationCaseIds` naming a case
        // whose receipt is nowhere, so the payload would contradict itself and
        // a reader could not tell that anything was missing at all.
        expect("importEligibility" in body).toBe(false);
      });
    });

    it("404s when the run belongs to a different project", async () => {
      convexQueryMock.mockResolvedValueOnce({ ...RUN_DOC, projectId: "proj2xxxxxxxxxxxxxxxxxxxxxxxxxxx" });
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      );
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code?: string }).code).toBe("NOT_FOUND");
    });

    it("404s when Convex reports the run as not visible", async () => {
      convexQueryMock.mockRejectedValueOnce(
        new Error("Test suite run not found or unauthorized")
      );
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      );
      expect(res.status).toBe(404);
    });

    it("maps iterations onto the page envelope with usage and latency", async () => {
      convexQueryMock.mockResolvedValueOnce(RUN_DOC).mockResolvedValueOnce({
        page: [
          {
            _id: "iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            testCaseId: "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            suiteRunId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            iterationNumber: 1,
            status: "completed",
            result: "passed",
            startedAt: 100,
            updatedAt: 5330,
            tokensUsed: 1342,
            usage: { inputTokens: 1100, outputTokens: 242 },
            actualToolCalls: [{ toolName: "echo", arguments: { a: 1 } }],
            testCaseSnapshot: {
              title: "case",
              model: "m",
              provider: "anthropic",
              expectedToolCalls: [{ toolName: "echo" }],
            },
          },
        ],
        isDone: false,
        continueCursor: "cursor_2",
      });

      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx/iterations?limit=1"
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: Array<Record<string, unknown>>;
        nextCursor?: string;
      };
      expect(body.nextCursor).toBe("cursor_2");
      expect(body.items[0]).toMatchObject({
        id: "iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
        title: "case",
        model: "m",
        provider: "anthropic",
        durationMs: 5230,
        tokensUsed: 1342,
        usage: { inputTokens: 1100, outputTokens: 242 },
        actualToolCalls: [{ toolName: "echo", arguments: { a: 1 } }],
      });
    });

    it("times an iteration to finishedAt after a judge write moves updatedAt", async () => {
      convexQueryMock.mockResolvedValueOnce(RUN_DOC).mockResolvedValueOnce({
        page: [
          {
            _id: "iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx",
            suiteRunId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            iterationNumber: 1,
            status: "completed",
            result: "passed",
            startedAt: 100,
            finishedAt: 5330,
            updatedAt: 90_000,
            testCaseSnapshot: {
              title: "case",
              model: "m",
              provider: "anthropic",
            },
          },
        ],
        isDone: true,
        continueCursor: "",
      });
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx/iterations",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: Array<Record<string, unknown>>;
      };
      expect(body.items[0]?.durationMs).toBe(5230);
    });

    it.each([
      [undefined, {}],
      [{ runUnloadedToolCalls: false, engineVersion: "3.24.1", privateNote: "internal" },
        { runUnloadedToolCalls: false, engineVersion: "3.24.1" }],
    ])("exports only recorded discovery settings in an eval trace", async (metadata, expected) => {
      convexQueryMock
        .mockResolvedValueOnce(RUN_DOC)
        .mockResolvedValueOnce({ suiteRunId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx", metadata });
      convexActionMock.mockResolvedValueOnce({ messages: [] });
      const res = await request(
        makeApp(), "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx/iterations/iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx/trace",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ messages: [], ...expected });
    });

    it("returns the trace blob and 404s with TRACE_NOT_AVAILABLE when missing", async () => {
      convexQueryMock
        .mockResolvedValueOnce(RUN_DOC)
        .mockResolvedValueOnce({ _id: "iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx", suiteRunId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx" });
      convexActionMock.mockResolvedValueOnce(null);
      const res = await request(
        makeApp(),
        "GET",
        "/api/v1/projects/proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx/iterations/iter1xxxxxxxxxxxxxxxxxxxxxxxxxxx/trace"
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({
        code: "NOT_FOUND",
        details: { reason: "TRACE_NOT_AVAILABLE" },
      });
    });
  });
});
