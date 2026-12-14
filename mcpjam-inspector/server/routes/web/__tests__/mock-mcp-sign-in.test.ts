/**
 * The mock door for a mock with sign-in, on the hosted Inspector: a request
 * with no bearer (the anonymous door decides), a mock token (the token door
 * decides, with the service credential), and a person's own key on a mock
 * that asks for sign-in. The backend is a fetch that answers as B1b's
 * `resolve` doors would; every request it receives is kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const state = vi.hoisted(() => ({ hosted: true }));
vi.mock("../../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../config.js")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return state.hosted;
    },
  };
});
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: async (c: any, next: any) => {
    const token = (c.req.header("authorization") ?? "").slice(7);
    if (!token.startsWith("sk_")) return c.json({ code: "UNAUTHORIZED", message: "Invalid API key" }, 401);
    c.set("authMethod", "workos_api_key");
    c.set("workosApiKeyId", token);
    c.set("workosUserId", token);
    return next();
  },
}));
vi.mock("../../../services/xaa-mint.js", () => ({ resolveXaaIssuer: () => "https://issuer.test" }));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-bearer",
  getConvexBearerForDelegation: async (user: string) => `delegated-${user}`,
}));
vi.mock("../auth.js", () => ({
  buildConvexAuthHeaders: (_c: unknown, bearer: string) => ({ Authorization: `Bearer ${bearer}` }),
  callerContextFromHono: (c: any) => ({ authMethod: c.get("authMethod"), workosUserId: c.get("workosUserId") }),
}));

import { resetMockDoorSourceLimitForTests, MOCK_ANONYMOUS_SOURCE_LIMIT } from "../../../middleware/mock-door-source-limit.js";
import {
  MCP_OPERATION_CALL_BURST,
  resetMcpOperationRateLimitForTests,
} from "../../../middleware/mcp-operation-rate-limit.js";
import { flushMockOutcomes } from "../../../services/mock/call-outcomes.js";
import { resetSignInDescriptorsForTests } from "../../../services/mock/sign-in-descriptor.js";
import mockMcp, { mockDoorMiddleware } from "../mock-mcp.js";

const app = new Hono();
app.use("/api/web/mock-mcp/*", ...mockDoorMiddleware);
app.route("/api/web/mock-mcp", mockMcp);

const SERVICE = "service-credential-0123456789";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const mockToken = (sub: string, mock = "wn") =>
  `${b64({ alg: "HS256" })}.${b64({ iss: `https://app.test/api/web/mock-auth/${mock}`, sub, sid: "s1" })}.sig`;
const TOKEN_ANN = mockToken("ann-1");

const descriptor = (ask: "on-connect" | "when-needed") => ({
  mockId: ask === "on-connect" ? "oc" : "wn",
  signIn: true,
  ask,
  challenge: "http",
  scopes: ["orders:read"],
  baseScopes: ["orders:read"],
  registration: { dynamic: true, clientIdMetadataDocuments: true, preregistered: false },
  tokens: { accessTokenSeconds: 3600, refreshTokens: true, refreshTokenDays: 30 },
});
/** On-connect mocks with challenge faults on. */
const FAULTED: Record<string, string[]> = {
  ocbare: ["bare-challenge"],
  ocnone: ["no-challenge-header"],
  ocmeta: ["metadata-only-in-header", "no-scope-in-challenge"],
  ocone: ["one-scope-at-a-time"],
};
const saved = (text: string) => ({ from: "saved", cases: [{ result: { content: [{ type: "text", text }] } }] });
const resolved = {
  mockId: "wn",
  projectId: "proj1",
  name: "Acme Orders",
  version: 3,
  headVersion: 3,
  contentHash: "a".repeat(64),
  baseServerId: null,
  definition: {
    auth: {
      ask: "when-needed",
      scopes: [{ name: "orders:read", description: "Read orders" }],
      baseScopes: ["orders:read"],
      tools: { ping: "public", list_orders: ["orders:read"] },
    },
    tools: {
      ping: { description: "Answers pong", answer: saved("pong") },
      list_orders: { description: "Lists orders", answer: saved("order 42") },
    },
  },
};

type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
let seen: Seen[];
let tokenAnswer: () => Response;

function backend(url: string, headers: Record<string, string>, body: Record<string, unknown>): Response {
  if (url.endsWith("/web/mock/call-outcomes")) return Response.json({ ok: true });
  if (!url.endsWith("/web/mock/resolve")) return new Response("unexpected", { status: 500 });
  const service = headers["x-inspector-service-token"] === SERVICE;
  if (body.anonymous === true) {
    if (!service) return Response.json({ code: "MOCK_UNAUTHORIZED" }, { status: 401 });
    if (body.mockId === "oc") return Response.json({ descriptor: descriptor("on-connect") });
    const faults = FAULTED[String(body.mockId)];
    if (faults) {
      const scopes = body.mockId === "ocone" && { baseScopes: ["orders:read", "profile"] };
      return Response.json({ descriptor: { ...descriptor("on-connect"), mockId: body.mockId, faults, ...scopes } });
    }
    if (body.mockId === "plain") return Response.json({ descriptor: { mockId: "plain", signIn: false } });
    return Response.json({ ...resolved, descriptor: descriptor("when-needed") });
  }
  if (body.token !== undefined) {
    if (!service) return Response.json({ code: "MOCK_UNAUTHORIZED" }, { status: 401 });
    return tokenAnswer();
  }
  return Response.json({ code: "MOCK_SIGN_IN_REQUIRED", message: "sign in" }, { status: 401 });
}

beforeEach(() => {
  state.hosted = true;
  process.env.CONVEX_HTTP_URL = "https://backend.test";
  process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://app.test";
  process.env.INSPECTOR_SERVICE_TOKEN = SERVICE;
  seen = [];
  tokenAnswer = () =>
    Response.json({
      ...resolved,
      signIn: { userId: "ann", orgId: "org1", subject: "ada-1", name: "Ada", scopes: ["orders:read"] },
    });
  resetSignInDescriptorsForTests();
  resetMockDoorSourceLimitForTests();
  resetMcpOperationRateLimitForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      seen.push({ url, headers, body });
      return backend(url, headers, body);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MCPJAM_INSPECTOR_PUBLIC_URL;
  delete process.env.INSPECTOR_SERVICE_TOKEN;
});

const rpc = (
  mock: string,
  message: object,
  { token, address = "203.0.113.7" }: { token?: string; address?: string } = {},
) =>
  app.request(`/api/web/mock-mcp/${mock}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      "cf-connecting-ip": address,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
  });

const call = (name: string) => ({ method: "tools/call", params: { name, arguments: {} } });

async function resultOf(response: Response) {
  const text = await response.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as { result?: any; error?: any };
}

describe("a request with no bearer, to a mock that asks on connect", () => {
  it("is challenged, after one anonymous-door call with the service credential", async () => {
    const response = await rpc("oc", { method: "tools/list" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer scope="orders:read", resource_metadata="https://app.test/.well-known/oauth-protected-resource/api/web/mock-mcp/oc"',
    );
    expect(seen).toHaveLength(1);
    expect(seen[0].body).toEqual({ mockId: "oc", anonymous: true });
    expect(seen[0].headers["x-inspector-service-token"]).toBe(SERVICE);
  });

  it("sends the challenge the mock's challenge faults shape", async () => {
    const challenge = async (mockId: string) => (await rpc(mockId, { method: "tools/list" })).headers.get("www-authenticate");
    expect(await challenge("ocbare")).toBe("Bearer");
    expect(await challenge("ocnone")).toBeNull();
    expect(await challenge("ocmeta")).toBe(
      'Bearer resource_metadata="https://app.test/.well-known/oauth-protected-resource/api/web/mock-mcp/ocmeta?via=challenge"',
    );
  });

  it("answers a 2025-03-26 initialize with the revision error, not a challenge", async () => {
    const response = await rpc("oc", {
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "old", version: "1" } },
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("www-authenticate")).toBeNull();
    const body = (await response.json()) as { error: { code: number; data: { requested: string } } };
    expect(body.error.code).toBe(-32602);
    expect(body.error.data.requested).toBe("2025-03-26");
  });

  it("keeps the anonymous door's answer for 30 seconds", async () => {
    await rpc("oc", { method: "tools/list" });
    await rpc("oc", { method: "tools/list" });
    expect(seen).toHaveLength(1);
  });

  it("is refused as an outage when this Inspector holds no service credential", async () => {
    delete process.env.INSPECTOR_SERVICE_TOKEN;
    const response = await rpc("oc", { method: "tools/list" });
    expect(response.status).toBe(503);
    expect(seen).toHaveLength(0);
  });
});

describe("a request with no bearer, to a mock that asks when needed", () => {
  it("lists the tools with their schemes and calls a public tool", async () => {
    const listed = await resultOf(await rpc("wn", { method: "tools/list" }));
    const ping = listed.result.tools.find((t: { name: string }) => t.name === "ping");
    expect(ping.securitySchemes).toEqual([{ type: "noauth" }]);
    const answered = await resultOf(await rpc("wn", call("ping")));
    expect(answered.result.content[0].text).toBe("pong");
  });

  it("challenges a call to a protected tool, and reports no outcome for an anonymous caller", async () => {
    const response = await rpc("wn", call("list_orders"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('scope="orders:read"');
    await rpc("wn", call("ping"));
    await flushMockOutcomes();
    expect(seen.some((s) => s.url.endsWith("/call-outcomes"))).toBe(false);
  });

  it("is refused as before on a mock without sign-in", async () => {
    const response = await rpc("plain", { method: "tools/list" });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { data: { mockCode: string } } };
    expect(body.error.data.mockCode).toBe("mock_unauthorized");
  });

  it("holds each source to its own anonymous limit on the mock", async () => {
    for (let i = 0; i < MOCK_ANONYMOUS_SOURCE_LIMIT; i += 1) {
      expect((await rpc("oc", { method: "tools/list" })).status).toBe(401);
    }
    const limited = await rpc("oc", { method: "tools/list" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await rpc("oc", { method: "tools/list" }, { address: "198.51.100.9" })).status).toBe(401);
  }, 30_000);

  it("holds the addresses of one IPv6 /64 to one anonymous limit", async () => {
    for (let i = 0; i < MOCK_ANONYMOUS_SOURCE_LIMIT; i += 1) {
      const address = `2001:db8:1:2::${(i + 1).toString(16)}`;
      expect(
        (await rpc("oc", { method: "tools/list" }, { address })).status,
      ).toBe(401);
    }
    expect(
      (
        await rpc(
          "oc",
          { method: "tools/list" },
          { address: "2001:db8:1:2::ffff" },
        )
      ).status,
    ).toBe(429);
    expect(
      (
        await rpc(
          "oc",
          { method: "tools/list" },
          { address: "2001:db8:1:3::1" },
        )
      ).status,
    ).toBe(401);
  }, 30_000);
});

describe("a mock token", () => {
  it("is sent only to the token door, with the service credential and this door's address", async () => {
    const answered = await resultOf(await rpc("wn", call("list_orders"), { token: TOKEN_ANN }));
    expect(answered.result.content[0].text).toBe("order 42");
    const door = seen.filter((s) => s.body.token !== undefined);
    expect(door).toHaveLength(1);
    expect(door[0].body).toEqual({ token: TOKEN_ANN, resource: "https://app.test/api/web/mock-mcp/wn" });
    expect(door[0].headers["x-inspector-service-token"]).toBe(SERVICE);

    await flushMockOutcomes();
    const report = seen.find((s) => s.url.endsWith("/call-outcomes"));
    expect(report?.headers.authorization).toBe("Bearer delegated-ann");
    const elsewhere = seen.filter((s) => s !== door[0]);
    expect(JSON.stringify(elsewhere)).not.toContain(TOKEN_ANN);
  });

  it("is refused in JSON-RPC when it goes over the per-token limit", async () => {
    let limited: Response | undefined;
    for (let i = 0; i <= MCP_OPERATION_CALL_BURST && !limited; i += 1) {
      const response = await rpc("wn", call("list_orders"), {
        token: TOKEN_ANN,
      });
      if (response.status === 429) limited = response;
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await limited?.json()) as {
      jsonrpc: string;
      error: { data: { mockCode: string } };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.data.mockCode).toBe("mock_rate_limited");
  });

  it("gets an invalid_token challenge when the backend refuses the token", async () => {
    tokenAnswer = () => Response.json({ code: "MOCK_TOKEN_INVALID", message: "bad" }, { status: 401 });
    const response = await rpc("wn", call("list_orders"), { token: TOKEN_ANN });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer error="invalid_token", error_description="[^"]+", scope="orders:read", resource_metadata=/);
    expect(await response.json()).toMatchObject({
      error: "invalid_token",
      error_description: "This mock didn't accept your sign-in. Sign in again.",
    });
  });

  it("is told the hosted address on a local Inspector, and the backend is never asked", async () => {
    state.hosted = false;
    const response = await rpc("wn", call("list_orders"), { token: TOKEN_ANN });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { message: string; data: { mockCode: string } } };
    expect(body.error.data.mockCode).toBe("mock_sign_in_hosted_only");
    expect(body.error.message).toContain("https://app.mcpjam.com/api/web/mock-mcp/wn");
    expect(seen).toHaveLength(0);
  });
});

describe("a person's own key on a mock that asks for sign-in", () => {
  it("is challenged on the hosted Inspector, and told the mock asks for sign-in", async () => {
    const response = await rpc("oc", { method: "tools/list" }, { token: "sk_ann" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "resource_metadata=",
    );
    const body = (await response.json()) as {
      error: { message: string; data: { mockCode: string } };
    };
    expect(body.error.data.mockCode).toBe("mock_sign_in_required");
    expect(body.error.message).toBe(
      "This mock asks for sign-in. Connect to it at its address on MCPJam and sign in when your client asks.",
    );
  });

  it("asks for one scope at a time when the mock's fault says so", async () => {
    const response = await rpc("ocone", { method: "tools/list" }, { token: "sk_ann" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('scope="orders:read"');
  });

  it("keeps the API key advice for a refused credential with no challenge", async () => {
    const response = await rpc(
      "plain",
      { method: "tools/list" },
      { token: "not-a-key" },
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBeNull();
    const body = (await response.json()) as {
      error: { data: { mockCode: string } };
    };
    expect(body.error.data.mockCode).toBe("mock_unauthorized");
  });

  it("is told the hosted address on a local Inspector", async () => {
    state.hosted = false;
    const response = await rpc("oc", { method: "tools/list" }, { token: "sk_ann" });
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toContain("https://app.mcpjam.com/api/web/mock-mcp/oc");
  });
});
