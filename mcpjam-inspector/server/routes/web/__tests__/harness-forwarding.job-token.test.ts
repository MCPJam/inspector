import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { handleNativeForwarding } from "../harness-forwarding.js";

/**
 * A forwarded request connects its server with the job token the authorize
 * answer carries, and with the service credential's acting-as only when the
 * backend sends none.
 */
const state = vi.hoisted(() => ({
  credentials: undefined as
    { bearer: string; bearerExpiresAt: number } | undefined,
  authorize: vi.fn(),
  gate: vi.fn(),
}));
vi.mock("../../../utils/harness/harness-proxy-policy-seal.js", () => ({
  unsealHarnessProxyToken: () => ({
    token: JSON.stringify({
      owner: {
        kind: "chat",
        userId: "user",
        serverId: "server",
        harnessSessionId: "lane",
      },
      turnId: "turn",
      policyDigest: "a".repeat(64),
    }),
  }),
}));
vi.mock(
  "../../../utils/harness/forwarding/execution-control.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../utils/harness/forwarding/execution-control.js")
    >()),
    createExecutionControl: () => ({
      authorize: async () => ({
        userId: "user",
        externalId: "external",
        projectId: "project",
        organizationId: "internal",
        expiresAt: Date.now() + 30 * 60_000,
        turnId: "turn",
        policyDigest: "a".repeat(64),
        ...(state.credentials ? { credentials: state.credentials } : {}),
      }),
    }),
  }),
);
vi.mock("../auth.js", () => ({ createAuthorizedManager: state.authorize }));
vi.mock("../../../utils/harness/forwarding/execution-gate.js", () => ({
  executeForwardedOperation: state.gate,
}));
vi.mock("../../../utils/route-error-report.js", () => ({
  reportRouteFailure: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  state.authorize.mockReset();
  state.credentials = undefined;
});

async function forward() {
  vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
  vi.stubEnv("HARNESS_FORWARDING_ORGANIZATION_IDS", "internal");
  state.gate.mockResolvedValue(new Response("ok"));
  state.authorize.mockResolvedValue({
    authenticatedUserId: "user",
    authorizedServerConfigs: {
      server: { url: "https://fixture.example/mcp", baseFetch: fetch },
    },
    manager: { disconnectAllServers: vi.fn() },
  });
  const app = new Hono();
  app.post("/:serverId", handleNativeForwarding);
  const header =
    "x-mcpjam-forwarding-" +
    createHash("sha256")
      .update(JSON.stringify(["server", "server:server"]))
      .digest("hex")
      .slice(0, 40);
  return app.request("/server", {
    method: "POST",
    headers: { "content-type": "application/json", [header]: "grant" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read" },
    }),
  });
}

it("connects as the grant's user with the authorize answer's job token", async () => {
  state.credentials = {
    bearer: "job-token",
    bearerExpiresAt: Date.now() + 60_000,
  };
  expect((await forward()).status).toBe(200);
  const [caller, bearer, projectId, serverIds] = state.authorize.mock.calls[0]!;
  expect(caller).toEqual({});
  expect(bearer).toBe("job-token");
  expect(projectId).toBe("project");
  expect(serverIds).toEqual(["server"]);
});

it("names the grant's user with the service credential when the backend sends no token", async () => {
  expect((await forward()).status).toBe(200);
  const [caller, bearer] = state.authorize.mock.calls[0]!;
  expect(caller).toEqual({
    authMethod: "workos_api_key",
    workosUserId: "external",
    mcpjamOrganizationId: "internal",
  });
  expect(bearer).toBe("");
});
