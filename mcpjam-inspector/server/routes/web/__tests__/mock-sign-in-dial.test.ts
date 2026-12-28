/**
 * MCPJam's own clients on a mock with sign-in (D16): authorize answers the
 * mock as a hosted OAuth server at its hosted address with the person's stored
 * mock token, the in-process door sends that token to the token door only, a
 * refused token is renewed by one forced refresh (never by authorizing again),
 * and the OAuth checks grade the hosted address. Hosted only. The backend is a
 * stub; the mock has no base, as the hosted app dials no loopback server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockDefinition } from "@mcpjam/sdk/mocks";
import {
  HOSTED_MOCK_ADDRESS,
  stubMockBackend,
  testMockToken,
  type MockBackendStub,
  type MockSignInStub,
} from "../../mcp/__tests__/helpers/mock-backend-stub.js";
import { signTestProxyToken } from "../../../utils/harness/__tests__/sign-test-token.js";

const definition: MockDefinition = {
  tools: {
    lookup_ticket: {
      description: "Reads a ticket (mock).",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      answer: { from: "saved", cases: [{ when: { id: "123" }, result: { content: [{ type: "text", text: "saved 123" }] } }] },
    },
  },
};

let backend: MockBackendStub;
let signIn: MockSignInStub & { token: string };

/** Fresh modules: `HOSTED_MODE` is read when the config first loads. */
async function loadHosted() {
  vi.resetModules();
  const guard = await import("../../../utils/hosted-egress-guard.js");
  guard.setEgressHostResolverForTests(async (host) => {
    if (host.endsWith(".invalid")) throw new Error("ENOTFOUND");
    return ["93.184.216.34"];
  });
  const registry = await import("../../../services/mock/registry.js");
  const route = await import("../../../services/mock/route.js");
  registry.registerMockInProcessHandler(route.inProcessMockHandler());
  return { registry };
}

async function harnessRpc(method: string, params: Record<string, unknown> = {}) {
  const { Hono } = await import("hono");
  const { harnessMcp } = await import("../harness-mcp.js");
  const app = new Hono().route("/api/web/harness-mcp", harnessMcp);
  const response = await app.request("/api/web/harness-mcp/mock-row", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-MCPJam-Proxy-Token": signTestProxyToken({
        serverId: "mock-row",
        projectId: "proj1",
        externalId: "user_ext_1",
        orgId: "org_1",
      }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return response.json();
}

const tokenDoorCalls = () => backend.calls.filter((call) => call.path === "/web/mock/resolve");

beforeEach(() => {
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubEnv("MCPJAM_INSPECTOR_PUBLIC_URL", "https://inspector.example");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token-for-sign-in-tests");
  vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-harness-proxy-secret-32-chars");
  backend = stubMockBackend({ definition, base: { transportType: "http", url: "http://unused.test" }, baseless: true });
  signIn = { token: testMockToken(1), scopes: ["tickets:read", "tickets:write"], refused: new Set(), refreshes: 0 };
  backend.signIn = signIn;
});

afterEach(() => {
  backend.restore();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("a mock with sign-in behind the harness proxy", () => {
  it("serves the caller's stored sign-in through the token door, never as a grant", async () => {
    const { registry } = await loadHosted();
    const answer = await harnessRpc("tools/call", { name: "lookup_ticket", arguments: { id: "123" } });
    expect(answer.result.content[0].text).toBe("saved 123");

    const doors = tokenDoorCalls();
    expect(doors.length).toBeGreaterThan(0);
    for (const call of doors) {
      expect(call.body).toEqual({ token: signIn.token, resource: HOSTED_MOCK_ADDRESS });
      expect(call.headers["x-inspector-service-token"]).toBe("svc-token-for-sign-in-tests");
    }
    // The mock token goes to the token door and nowhere else.
    const elsewhere = backend.calls.filter((call) => call.path !== "/web/mock/resolve");
    expect(JSON.stringify(elsewhere)).not.toContain(signIn.token);
    expect(backend.placeholderRequests).toEqual([]);
    registry.registerMockInProcessHandler(undefined);
  });

  it("after Expire, renews the token with one forced refresh and answers the call", async () => {
    const { registry } = await loadHosted();
    // Expire: the stored token is refused from now on; authorizing again would hand it back.
    const expired = signIn.token;
    signIn.refused.add(expired);
    const answer = await harnessRpc("tools/call", { name: "lookup_ticket", arguments: { id: "123" } });
    expect(answer.result.content[0].text).toBe("saved 123");
    expect(signIn.refreshes).toBe(1);
    expect(backend.calls.filter((call) => call.path === "/web/oauth/force-refresh")).toHaveLength(1);
    // The token the refresh handed out: one made here could carry a later expiry second.
    expect(signIn.token).not.toBe(expired);
    expect(tokenDoorCalls().at(-1)?.body).toEqual({ token: signIn.token, resource: HOSTED_MOCK_ADDRESS });
    registry.registerMockInProcessHandler(undefined);
  });
});

describe("the hosted OAuth checks on a mock", () => {
  async function startOAuth() {
    const shared = await import("../../shared/conformance.js");
    const start = vi.spyOn(shared, "startOAuthConformance").mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example/authorize",
      completedSteps: [],
    });
    const { default: conformanceWeb } = await import("../conformance.js");
    const response = await conformanceWeb.request("/oauth/start", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer person-bearer" },
      body: JSON.stringify({ projectId: "proj1", serverId: "mock-row", callbackOrigin: "https://app.example" }),
    });
    return { response, start };
  }

  it("grades a mock with sign-in at its hosted address, with no credential", async () => {
    const { registry } = await loadHosted();
    const { response, start } = await startOAuth();
    expect(response.status).toBe(200);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ defaultServerUrl: HOSTED_MOCK_ADDRESS, defaultCustomHeaders: undefined }),
    );
    expect(tokenDoorCalls()).toEqual([]);
    registry.registerMockInProcessHandler(undefined);
  });

  it("still refuses a mock that asks for no sign-in", async () => {
    backend.signIn = undefined;
    const { registry } = await loadHosted();
    const { response, start } = await startOAuth();
    expect(response.status).toBe(400);
    expect((await response.json()).message).toMatch(/this mock server has none/);
    expect(start).not.toHaveBeenCalled();
    registry.registerMockInProcessHandler(undefined);
  });
});
