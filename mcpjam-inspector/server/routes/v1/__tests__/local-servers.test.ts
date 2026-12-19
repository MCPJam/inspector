import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

// Covers the v1 local-server surface (EFTW-139): open (the caller's hidden
// local server for a name, then its grant) answers without the tunnel's key,
// and close revokes the grant without touching the row.

const {
  validateGuestTokenMock,
  convexMutationMock,
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
} = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  convexMutationMock: vi.fn(),
  validateApiKeyMock: vi.fn(),
  resolveUserByExternalIdMock: vi.fn(),
  lookupWorkosKeyBindingMock: vi.fn(),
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
      mutation: convexMutationMock,
      query: vi.fn(),
      action: vi.fn(),
    };
  }),
}));

import v1Routes from "../index.js";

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
  token = "tok"
): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
}

const GRANT = {
  ok: true,
  slug: "calm-otter",
  url: "https://calm-otter.tunnels.example.com/api/mcp/adapter-http/srv_1?k=plain-secret",
  secret: "plain-secret",
  secretHash: "deadbeef",
  secretVersion: 7,
  connectToken: "ct_abc",
  connectTokenExpiresAt: 1234,
  relayWsUrl: "wss://relay.example.com/agent",
};

type FetchStub = {
  projectServers?: unknown;
  projectServersStatus?: number;
  token?: unknown;
  tokenStatus?: number;
  closeStatus?: number;
};

function stubBackendFetch(stub: FetchStub = {}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (target: RequestInfo | URL) => {
    const url = String(target);
    if (url.includes("/v1/project-servers")) {
      return Response.json(stub.projectServers ?? { items: [] }, {
        status: stub.projectServersStatus ?? 200,
      });
    }
    if (url.includes("/tunnels/token")) {
      return Response.json(stub.token ?? GRANT, {
        status: stub.tokenStatus ?? 200,
      });
    }
    if (url.includes("/tunnels/close")) {
      return Response.json(
        stub.closeStatus && stub.closeStatus >= 400
          ? { error: "close failed" }
          : { ok: true },
        { status: stub.closeStatus ?? 200 }
      );
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("v1 local-server routes", () => {
  const originalEnv = {
    CONVEX_URL: process.env.CONVEX_URL,
    CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL,
  };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_URL = "https://convex.example.com";
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
    convexMutationMock.mockResolvedValue({ serverId: "srv_1", created: true });
  });

  afterEach(() => {
    process.env.CONVEX_URL = originalEnv.CONVEX_URL;
    process.env.CONVEX_HTTP_URL = originalEnv.CONVEX_HTTP_URL;
    global.fetch = originalFetch;
  });

  it("opens the caller's hidden local server and answers without the tunnel's key", async () => {
    const fetchMock = stubBackendFetch();
    const response = await request(
      makeApp(),
      "POST",
      "/api/v1/projects/p1/local-servers",
      { name: "echo", kind: "stdio" }
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      serverId: "srv_1",
      name: "echo",
      slug: "calm-otter",
      url: "https://calm-otter.tunnels.example.com/api/mcp/adapter-http/srv_1",
      connectToken: "ct_abc",
      connectTokenExpiresAt: 1234,
      relayWsUrl: "wss://relay.example.com/agent",
      secretVersion: 7,
    });
    expect(JSON.stringify(body)).not.toContain("plain-secret");
    expect(
      convexMutationMock.mock.calls.map((call) => [
        getFunctionName(call[0]),
        call[1],
      ])
    ).toEqual([
      [
        "tunnels:openLocalServer",
        { projectId: "p1", name: "echo", targetKind: "stdio" },
      ],
    ]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/tunnels/token?serverId=srv_1&transport=relay"
    );
  });

  it("rejects a kind it doesn't know", async () => {
    stubBackendFetch();
    const response = await request(
      makeApp(),
      "POST",
      "/api/v1/projects/p1/local-servers",
      { name: "echo", kind: "socket" }
    );
    expect(response.status).toBe(400);
    expect(convexMutationMock).not.toHaveBeenCalled();
  });

  it("closes the tunnel without touching the row", async () => {
    const fetchMock = stubBackendFetch();
    const response = await request(
      makeApp(),
      "POST",
      "/api/v1/projects/p1/local-servers/srv_1/close"
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      serverId: "srv_1",
      status: "closed",
    });
    expect(convexMutationMock).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/tunnels/close");
  });
});
