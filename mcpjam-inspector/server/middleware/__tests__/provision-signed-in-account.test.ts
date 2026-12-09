/**
 * Which `/api/v1` callers get an account created, and that the request always
 * goes on. `authMethod` is set directly, as `bearerAuthMiddleware` would, so
 * this file pins the middleware rather than re-testing bearer classification.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { expectTelemetryFields } from "../../../shared/__tests__/explain-telemetry.js";

const { ensureMock, classifyMock, eventMock } = vi.hoisted(() => ({
  ensureMock: vi.fn(),
  classifyMock: vi.fn(),
  eventMock: vi.fn(),
}));

vi.mock("../../services/signed-in-account.js", () => ({
  ensureSignedInAccount: ensureMock,
}));
vi.mock("../../services/authkit-jwt.js", () => ({
  classifyAuthKitBearer: classifyMock,
}));
vi.mock("../../utils/request-logger.js", () => ({
  getRequestLogger: () => ({ event: eventMock }),
}));

const { provisionSignedInAccount } = await import(
  "../provision-signed-in-account.js"
);

type AuthMethod =
  | "authkit_jwt"
  | "unverified_passthrough"
  | "workos_api_key"
  | "workos_agent"
  | "slack_service"
  | "guest";

function app(authMethod: AuthMethod, workosUserId?: string) {
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("authMethod", authMethod);
    if (workosUserId) c.set("workosUserId", workosUserId);
    await next();
  });
  a.use("*", provisionSignedInAccount);
  a.get("/x", (c) => c.json({ ok: true }));
  return a;
}

const withBearer = (token = "tok") => ({
  headers: { authorization: `Bearer ${token}` },
});

beforeEach(() => {
  ensureMock.mockReset().mockResolvedValue({ kind: "ready" });
  classifyMock.mockReset();
  eventMock.mockReset();
});

describe("who gets an account", () => {
  it("a browser session verified at the gateway", async () => {
    const res = await app("authkit_jwt", "user_a").request("/x", withBearer());
    expect(res.status).toBe(200);
    expect(ensureMock).toHaveBeenCalledWith("user_a", "tok");
    expect(classifyMock).not.toHaveBeenCalled();
  });

  it("a hosted MCP or CLI token, correctly signed for another audience", async () => {
    classifyMock.mockResolvedValue({ kind: "foreign_audience", sub: "user_b" });
    const res = await app("unverified_passthrough").request(
      "/x",
      withBearer("mcp-tok"),
    );
    expect(res.status).toBe(200);
    expect(classifyMock).toHaveBeenCalledWith("mcp-tok");
    expect(ensureMock).toHaveBeenCalledWith("user_b", "mcp-tok");
  });

  it.each([
    { kind: "not_authkit" },
    { kind: "invalid", reason: "signature" },
    { kind: "keys_unavailable", issuer: "https://auth.example", reason: "x" },
  ])("not a passthrough bearer the gateway couldn't tie to a user ($kind)", async (verdict) => {
    classifyMock.mockResolvedValue(verdict);
    const res = await app("unverified_passthrough").request("/x", withBearer());
    expect(res.status).toBe(200);
    expect(ensureMock).not.toHaveBeenCalled();
  });

  it.each([
    "workos_api_key",
    "workos_agent",
    "slack_service",
    "guest",
  ] as const)("not %s, which resolves to an account or a guest already", async (method) => {
    const res = await app(method, "user_c").request("/x", withBearer());
    expect(res.status).toBe(200);
    expect(classifyMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
  });

  it("not a request without a bearer", async () => {
    const res = await app("authkit_jwt", "user_a").request("/x");
    expect(res.status).toBe(200);
    expect(ensureMock).not.toHaveBeenCalled();
  });
});

describe("what it reports", () => {
  it("a created account", async () => {
    ensureMock.mockResolvedValue({ kind: "created" });
    await app("authkit_jwt", "user_a").request("/x", withBearer());
    expect(eventMock).toHaveBeenCalledWith("auth.account.created", {});
  });

  it("a failure, and the request still runs", async () => {
    const error = new Error("Server Error");
    ensureMock.mockResolvedValue({ kind: "failed", reason: "refused", error });
    const res = await app("authkit_jwt", "user_a").request("/x", withBearer());
    expect(res.status).toBe(200);
    expect(eventMock).toHaveBeenCalledWith(
      "auth.account.create_failed",
      { reason: "refused" },
      { error },
    );
  });

  it("nothing for an account that was already there", async () => {
    await app("authkit_jwt", "user_a").request("/x", withBearer());
    expect(eventMock).not.toHaveBeenCalled();
  });

  it("only fields that reach Axiom", () => {
    expectTelemetryFields({ log: "auth.account.created" }, ["event"]);
    expectTelemetryFields(
      {
        log: "auth.account.create_failed",
        payload: { reason: "timeout" },
        error: new Error("x"),
      },
      ["event", "reason", "errorClass"],
    );
  });
});
