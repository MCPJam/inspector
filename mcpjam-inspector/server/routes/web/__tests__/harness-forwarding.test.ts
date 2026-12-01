import { ExecutionControlError } from "../../../utils/harness/forwarding/execution-control.js";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { handleNativeForwarding } from "../harness-forwarding.js";

const state = vi.hoisted(() => ({
  expiresAt: Date.now() + 30 * 60_000,
  policyDigest: "a".repeat(64),
  gate: vi.fn(),
  disconnect: vi.fn(),
  report: vi.fn(),
  suite: false,
}));
const owner = {
  kind: "chat",
  userId: "user",
  serverId: "server",
  harnessSessionId: "lane",
};
vi.mock("../../../utils/harness/harness-proxy-policy-seal.js", () => ({
  unsealHarnessProxyToken: () => ({
    token: JSON.stringify({
      owner: state.suite
        ? {
            kind: "run",
            userId: "user",
            serverId: "server",
            sandboxRowId: "box",
            owner: { kind: "eval", iterationId: "case" },
          }
        : owner,
      turnId: state.suite ? "current-lease-turn" : "turn",
      ...(state.suite ? { delivery: "native" } : {}),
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
        expiresAt: state.expiresAt,
        turnId: "current-lease-turn",
        policyDigest: state.policyDigest,
      }),
    }),
  }),
);
vi.mock("../auth.js", () => ({
  createAuthorizedManager: async () => ({
    authenticatedUserId: "user",
    authorizedServerConfigs: {
      server: { url: "https://fixture.example/mcp", baseFetch: fetch },
    },
    manager: { disconnectAllServers: state.disconnect },
  }),
}));
vi.mock("../../../utils/harness/forwarding/execution-gate.js", () => ({
  executeForwardedOperation: state.gate,
}));

vi.mock("../../../utils/route-error-report.js", () => ({ reportRouteFailure: state.report }));
afterEach(() => {
  state.suite = false;
  vi.unstubAllEnvs();
});

it("refuses one-way suite traffic and reports the unsupported standalone HTTP stream", async () => {
  state.suite = true;
  vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
  vi.stubEnv("HARNESS_FORWARDING_ORGANIZATION_IDS", "internal");
  const app = new Hono();
  app.all("/:serverId", handleNativeForwarding);
  const header =
    "x-mcpjam-forwarding-" +
    createHash("sha256")
      .update(JSON.stringify(["server", "server:server"]))
      .digest("hex")
      .slice(0, 40);
  const before = state.gate.mock.calls.length;
  for (const method of ["GET", "DELETE"]) {
    const response = await app.request("/server", {
      method, headers: { [header]: "test-grant" },
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }
  const response = await app.request("/server", {
    method: "POST",
    headers: { "content-type": "application/json", [header]: "test-grant" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: "other" },
    }),
  });
  expect(response.status).toBe(403);
  expect(state.gate.mock.calls).toHaveLength(before);
});

it("passes the authorized lease deadline to the gate without a five-minute cap", async () => {
  vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
  vi.stubEnv("HARNESS_FORWARDING_ORGANIZATION_IDS", "internal");
  state.gate.mockResolvedValue(new Response("ok"));
  const app = new Hono();
  app.post("/:serverId", handleNativeForwarding);
  const header =
    "x-mcpjam-forwarding-" +
    createHash("sha256")
      .update(JSON.stringify(["server", "server:server"]))
      .digest("hex")
      .slice(0, 40);
  const response = await app.request("/server", {
    method: "POST",
    headers: { "content-type": "application/json", [header]: "test-grant" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read", _meta: { "claudecode/toolUseId": "toolu_native" } },
    }),
  });
  expect(response.status).toBe(200);
  expect(state.gate).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: expect.objectContaining({
        expiresAt: state.expiresAt,
        turnId: "current-lease-turn",
        nativeToolCallId: "toolu_native",
      }),
    }),
  );
  expect(state.disconnect).toHaveBeenCalledOnce();
});

it("refuses an old sealed policy under a newly bound grant", async () => {
  vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
  state.policyDigest = "b".repeat(64);
  const calls = state.gate.mock.calls.length;
  const app = new Hono();
  app.post("/:serverId", handleNativeForwarding);
  const header =
    "x-mcpjam-forwarding-" +
    createHash("sha256")
      .update(JSON.stringify(["server", "server:server"]))
      .digest("hex")
      .slice(0, 40);
  try {
    const response = await app.request("/server", {
      method: "POST",
      headers: { [header]: "new-grant" },
    });
    expect(response.status).toBe(409);
    expect(state.gate.mock.calls).toHaveLength(calls);
  } finally {
    state.policyDigest = "a".repeat(64);
  }
});

it.each([
  [new ExecutionControlError("approval_unavailable"), "approval_unavailable"],
  [new Error("private upstream credential"), "Error"],
])("reports safe failure identifiers without upstream error text", async (error, message) => {
  vi.stubEnv("HARNESS_NATIVE_FORWARDING", "true");
  vi.stubEnv("HARNESS_FORWARDING_ORGANIZATION_IDS", "internal");
  state.report.mockClear();
  state.gate.mockRejectedValueOnce(error);
  const app = new Hono();
  app.post("/:serverId", handleNativeForwarding);
  const header = "x-mcpjam-forwarding-" + createHash("sha256").update(JSON.stringify(["server", "server:server"])).digest("hex").slice(0, 40);
  const response = await app.request("/server", {method: "POST", headers: {"content-type": "application/json", [header]: "test-grant"}, body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "tools/call", params: {name: "read", _meta: {"claudecode/toolUseId": "toolu_native"}}})});
  expect(response.status).toBe(409);
  expect(state.report).toHaveBeenCalledWith("Native MCP forwarding failed", expect.objectContaining({message}), expect.anything());
  expect(await response.text()).not.toContain("private upstream credential");
});
