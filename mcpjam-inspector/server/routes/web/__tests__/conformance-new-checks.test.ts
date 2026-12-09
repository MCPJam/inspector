import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real lists are empty until the first check lands behind the flag, so
// this file gives them test-only ids. Nothing outside this file sees them.
vi.mock("../../../../../sdk/src/conformance-new-check-ids", () => ({
  NEW_MCP_CHECK_IDS: ["test-new-protocol-check"],
  NEW_MCP_TASKS_CHECK_IDS: [
    "test-new-tasks-check",
    "test-new-tasks-tool-check",
  ],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: ["test-new-tasks-tool-check"],
  NEW_MCP_APPS_CHECK_IDS: ["test-new-apps-check"],
  NEW_OAUTH_CHECK_IDS: ["test-new-oauth-check"],
}));

const runs = vi.hoisted(() => ({
  protocol: vi.fn(),
  apps: vi.fn(),
  tasks: vi.fn(),
}));
const authorizeServerMock = vi.hoisted(() => vi.fn());
const resolveFlag = vi.hoisted(() => vi.fn());

// The route authorizes a saved mock as the caller; these cases use ordinary servers.
vi.mock("../mock-dial.js", () => ({ mockDialForRequest: () => undefined }));

vi.mock("../auth.js", async () => {
  const { z } = await import("zod");
  return {
    handleRoute: async (
      c: { json: (body: unknown, status: number) => Response },
      handler: () => Promise<unknown>,
    ) => {
      try {
        return c.json(await handler(), 200);
      } catch (error) {
        const { code, message, status } = error as {
          code?: string;
          message?: string;
          status?: number;
        };
        return c.json(
          { code: code ?? "INTERNAL_ERROR", message },
          status ?? 500,
        );
      }
    },
    projectServerSchema: z.object({}).passthrough(),
    authorizeServer: authorizeServerMock,
    toHttpConfig: (_auth: unknown, timeoutMs: number) => ({
      url: "https://mcp.example.test/mcp",
      requestInit: { headers: {} },
      timeout: timeoutMs,
    }),
  };
});

vi.mock("../../shared/conformance", () => ({
  runProtocolConformance: runs.protocol,
  runAppsConformance: runs.apps,
  runTasksConformance: runs.tasks,
  startOAuthConformance: vi.fn(),
  completeOAuthConformance: vi.fn(),
  submitOAuthConformanceCode: vi.fn(),
  UnsupportedTransportError: class extends Error {},
  OAuthConformanceSessionNotFoundError: class extends Error {},
  OAuthConformanceSessionFailedError: class extends Error {},
}));

// The resolver has its own tests; here it answers what each case says.
vi.mock("../../../utils/conformance-new-checks-rollout.js", () => ({
  resolveConformanceNewChecks: resolveFlag,
}));

async function post(suite: string, body: Record<string, unknown>) {
  const { default: conformanceWeb } = await import("../conformance.js");
  const res = await conformanceWeb.request(`/${suite}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer member-token",
    },
    body: JSON.stringify({ projectId: "p1", serverId: "s1", ...body }),
  });
  return {
    status: res.status,
    body: (await res.json()) as { message?: string },
  };
}

const SUITES = [
  ["protocol", "test-new-protocol-check", runs.protocol],
  ["apps", "test-new-apps-check", runs.apps],
  ["tasks", "test-new-tasks-check", runs.tasks],
] as const;

beforeEach(async () => {
  vi.clearAllMocks();
  // `mcp.example.test` never resolves. Pin the egress guard's DNS so these
  // tests reach the mocked runner in hosted mode too.
  const guard = await import("../../../utils/hosted-egress-guard.js");
  guard.setEgressHostResolverForTests(async () => ["93.184.216.34"]);
  authorizeServerMock.mockResolvedValue({
    serverConfig: {
      transportType: "http",
      url: "https://mcp.example.test/mcp",
    },
  });
  for (const [, , run] of SUITES)
    run.mockResolvedValue({ result: { outcome: "passed", checks: [] } });
});

afterEach(async () => {
  const guard = await import("../../../utils/hosted-egress-guard.js");
  guard.setEgressHostResolverForTests(null);
});

describe("hosted run routes with the flag off", () => {
  beforeEach(() => resolveFlag.mockResolvedValue(false));

  it.each(SUITES)(
    "%s refuses a new check like an unknown check id",
    async (suite, id, run) => {
      const refused = await post(suite, { checkIds: [id] });
      const typo = await post(suite, { checkIds: ["no-such-check"] });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(typo.body.message);
      expect(refused.body.message).not.toContain("test-new-");
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each(SUITES)("%s runs without the new checks", async (suite, _id, run) => {
    // A browser cannot turn the flag on for itself.
    const res = await post(suite, { newChecks: true, __newChecks: true });
    expect(res.status).toBe(200);
    expect(run.mock.calls[0]?.[0].newChecks).toBe(false);
    expect(run.mock.calls[0]?.[0]).not.toHaveProperty("__newChecks");
    expect(resolveFlag).toHaveBeenCalledWith("Bearer member-token");
  });

  it("refuses a tool pick for a new Tasks check", async () => {
    const res = await post("tasks", {
      checkOverrides: { "test-new-tasks-tool-check": { toolName: "tool" } },
    });
    expect(res.status).toBe(400);
    expect(runs.tasks).not.toHaveBeenCalled();
  });
});

describe("hosted run routes with the flag on", () => {
  beforeEach(() => resolveFlag.mockResolvedValue(true));

  it.each(SUITES)("%s runs a new check by id", async (suite, id, run) => {
    const res = await post(suite, { checkIds: [id] });
    expect(res.status).toBe(200);
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      checkIds: [id],
      newChecks: true,
    });
  });

  it.each(SUITES)("%s still refuses an unknown check id", async (suite) => {
    const res = await post(suite, { checkIds: ["no-such-check"] });
    expect(res.status).toBe(400);
  });
});
