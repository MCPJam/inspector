// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import mcpApps from "../../routes/apps/mcp-apps/index.js";
import { initGuestTokenSecret, issueGuestToken } from "../guest-token.js";
import { openSandboxClaim } from "../sandbox-view-policy.js";
import { generateSessionToken } from "../session-token.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { MCPJAM_PLATFORM_SERVER_ID } from "../../../shared/mcpjam-agent-widgets.js";
import { SANDBOX_VIEW_REQUEST_MAX_BYTES } from "../../../shared/sandbox-view-limits.js";
import { requestLogContextMiddleware } from "../../middleware/request-log-context.js";
import { webBodyLimit } from "../../middleware/web-body-limit.js";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";

const calls = vi.hoisted(() => ({
  authorize: vi.fn(),
  project: vi.fn(),
  authorizeLocal: vi.fn(),
  prepare: vi.fn(),
  dispose: vi.fn(),
  prepareHosted: vi.fn(),
  releaseHosted: vi.fn(),
}));
const runtimeMode = vi.hoisted(() => ({ hosted: false }));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  get HOSTED_MODE() { return runtimeMode.hosted; },
}));
vi.mock("../sandbox-view-registry.js", () => ({
  sandboxViews: { prepare: calls.prepare, dispose: calls.dispose },
}));
vi.mock("../sandbox-view-hosted.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sandbox-view-hosted.js")>()),
  prepareHostedSandboxView: calls.prepareHosted,
  releaseHostedSandboxView: calls.releaseHosted,
}));
vi.mock("../../routes/web/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../routes/web/auth.js")>()),
  authorizeServer: calls.authorize,
  authorizeProject: calls.project,
  authorizeBatch: calls.authorizeLocal,
}));
import { sandboxViewAdmissionRoutes } from "../../routes/apps/mcp-apps/view-admissions.js";

let token: string;
let actor: string | undefined;
const body = () => ({
  viewInstanceId: "639f5fd0-f977-4813-b90f-d57cf2bf7c46",
  source: { serverId: "server", resourceUri: "ui://view", toolCallId: "call" },
  html: "<p>view</p>",
  mode: "declared",
  hostOrigin: "http://localhost:6274",
  policy: { permissive: false },
});
function app(web = false) {
  const instance = new Hono();
  instance.use("/api/web/*", webBodyLimit());
  const manager = new MCPClientManager({
    server: { url: "https://server.example/mcp" },
  });
  instance.use("*", async (c, next) => {
    c.mcpClientManager = manager;
    if (actor) {
      c.set("workosUserId", actor);
      c.set("workosSessionId", "fixture-session");
      c.set("authMethod", "authkit_jwt");
    }
    await next();
  });
  instance.route(
    `/api/${web ? "web/apps" : "apps"}/mcp-apps`,
    sandboxViewAdmissionRoutes(),
  );
  return instance;
}
function headers() {
  return {
    "Content-Type": "application/json",
    "X-MCP-Session-Auth": `Bearer ${token}`,
    Authorization: "Bearer fixture-user-token",
  };
}
beforeEach(() => {
  runtimeMode.hosted = false;
  token = generateSessionToken();
  actor = "fixture-user";
  calls.project.mockReset().mockResolvedValue({});
  calls.authorize.mockReset().mockResolvedValue({ authorized: true });
  calls.authorizeLocal.mockReset().mockResolvedValue({ results: { server: { ok: true } } });
  calls.prepare.mockReset().mockResolvedValue({
    admissionId: "639f5fd0-f977-4813-b90f-d57cf2bf7c46",
    proxyUrl: "http://127.0.0.1:53000/api/apps/mcp-apps/sandbox-proxy",
    htmlSha256: "a".repeat(64),
    expiresAt: Date.now() + 7200000,
  });
  calls.dispose.mockReset();
});

describe("App document admission route authority", () => {
  it("admits an App larger than 1MiB through the outer web limit and route", async () => {
    const html = "x".repeat(1_150_721);
    const response = await app(true).request("/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: headers(),
      body: JSON.stringify({ ...body(), projectId: "project", serverId: "server", html }),
    });
    expect(response.status).toBe(200);
    expect(calls.authorizeLocal).toHaveBeenCalledOnce();
    expect(calls.prepare.mock.calls[0][0].html).toBe(html);
  });

  it("puts local App documents on the port the browser used for the Inspector", async () => {
    const response = await app(true).request("http://127.0.0.1:8080/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: headers(),
      body: JSON.stringify({ ...body(), projectId: "project", serverId: "server" }),
    });
    expect(response.status).toBe(200);
    expect(calls.prepare.mock.calls[0][2]).toBe("8080");
  });

  it("accepts exactly the route's 16MiB envelope and refuses one more byte", async () => {
    const json = JSON.stringify({ ...body(), projectId: "project", serverId: "server" });
    const envelope = json + " ".repeat(SANDBOX_VIEW_REQUEST_MAX_BYTES - Buffer.byteLength(json));
    const instance = app(true);
    for (const [value, status] of [[envelope, 200], [envelope + " ", 413]] as const) {
      const response = await instance.request("/api/web/apps/mcp-apps/view-admissions", {
        method: "POST", headers: { ...headers(), "Content-Length": String(Buffer.byteLength(value)) }, body: value,
      });
      expect(response.status).toBe(status);
    }
    expect(calls.prepare).toHaveBeenCalledOnce();
  });

  it("rejects an unauthenticated web admission before reading a large body", async () => {
    const instance = new Hono();
    instance.use("/api/web/*", webBodyLimit());
    instance.use("/api/web/apps/mcp-apps/view-admissions", bearerAuthMiddleware);
    instance.route("/api/web/apps/mcp-apps", sandboxViewAdmissionRoutes());
    const request = new Request("http://localhost:6274/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: { "Content-Type": "application/json", "Content-Length": String(SANDBOX_VIEW_REQUEST_MAX_BYTES + 1) },
      body: JSON.stringify(body()),
    });
    const reader = vi.fn(request.body!.getReader.bind(request.body));
    Object.defineProperty(request.body, "getReader", { value: reader });
    const response = await instance.fetch(request);
    expect(response.status).toBe(401);
    expect(reader).not.toHaveBeenCalled();
    expect(calls.prepare).not.toHaveBeenCalled();
  });

  it.each([undefined, "Bearer invalid"])(
    "rejects local auth %s before reading the request body",
    async (authorization) => {
      const request = new Request(
        "http://localhost:6274/api/apps/mcp-apps/view-admissions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": "100000000",
            ...(authorization ? { "X-MCP-Session-Auth": authorization } : {}),
          },
          body: JSON.stringify(body()),
        },
      );
      const reader = vi.fn(request.body!.getReader.bind(request.body));
      Object.defineProperty(request.body, "getReader", { value: reader });
      const response = await app().fetch(request);
      expect(response.status).toBe(401);
      expect(reader).not.toHaveBeenCalled();
      expect(calls.prepare).not.toHaveBeenCalled();
    },
  );

  it("rejects a foreign browser Origin", async () => {
    const response = await app().request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: { ...headers(), Origin: "https://foreign.example" },
      body: JSON.stringify(body()),
    });
    expect(response.status).toBe(403);
    expect(calls.prepare).not.toHaveBeenCalled();
  });

  it("admits a saved App copy whose server is no longer connected", async () => {
    // A saved copy carries no receipt: its bytes come from the saved run.
    const response = await app().request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        ...body(),
        source: { ...body().source, serverId: "gone" },
      }),
    });
    expect(response.status).toBe(200);
    expect(calls.prepare).toHaveBeenCalledOnce();
  });

  it("refuses a live App read whose server is no longer connected", async () => {
    const response = await app().request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        ...body(),
        source: { ...body().source, serverId: "gone" },
        sourceReceipt: "v1.live-read-receipt",
      }),
    });
    expect(response.status).toBe(404);
    expect(calls.prepare).not.toHaveBeenCalled();
  });

  it("requires matching web server identity and reauthorizes every renewal", async () => {
    const instance = app(true);
    const url = "/api/web/apps/mcp-apps/view-admissions";
    const mismatch = await instance.request(url, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        ...body(),
        projectId: "project",
        serverId: "other",
      }),
    });
    expect(mismatch.status).toBe(403);
    expect(calls.authorizeLocal).not.toHaveBeenCalled();
    for (const extra of [{}, { admissionId: body().viewInstanceId }]) {
      const response = await instance.request(url, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          ...body(),
          projectId: "project",
          serverId: "server",
          ...extra,
        }),
      });
      expect(response.status).toBe(200);
    }
    expect(calls.authorizeLocal).toHaveBeenCalledTimes(2);
    expect(calls.authorizeLocal.mock.calls[0].slice(1, 4)).toEqual([
      "fixture-user-token",
      "project",
      ["server"],
    ]);
    expect(calls.authorize).not.toHaveBeenCalled();
  });

  it("keeps the caller and selected connection scope on local authorization", async () => {
    const response = await app(true).request("/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: headers(),
      body: JSON.stringify({ ...body(), projectId: "project", serverId: "server",
        connectionId: "connection", scenarioId: "scenario", accessVersion: 4 }),
    });
    expect(response.status).toBe(200);
    expect(calls.authorizeLocal.mock.calls[0][0]).toMatchObject({
      authMethod: "authkit_jwt", workosUserId: actor,
    });
    expect(calls.authorizeLocal.mock.calls[0][4]).toEqual({
      connectionId: "connection", scenarioId: "scenario", accessVersion: 4,
    });
  });

  it.each([undefined, { ok: false, status: 403, code: "FORBIDDEN", message: "Access revoked" }])(
    "refuses a missing or revoked local server before preparing a document",
    async (result) => {
      calls.authorizeLocal.mockResolvedValueOnce({ results: { server: result } });
      const response = await app(true).request("/api/web/apps/mcp-apps/view-admissions", {
        method: "POST", headers: headers(),
        body: JSON.stringify({ ...body(), projectId: "project", serverId: "server" }),
      });
      expect(response.status).toBe(403);
      expect(calls.prepare).not.toHaveBeenCalled();
    },
  );

  it("keeps hosted authorization on its hosted policy path", async () => {
    runtimeMode.hosted = true;
    calls.authorize.mockRejectedValueOnce(new WebRouteError(403, ErrorCode.FORBIDDEN, "Hosted refusal"));
    const response = await app(true).request("/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: headers(),
      body: JSON.stringify({ ...body(), projectId: "project", serverId: "server" }),
    });
    expect(response.status).toBe(403);
    expect(calls.authorize).toHaveBeenCalledOnce();
    expect(calls.authorizeLocal).not.toHaveBeenCalled();
    expect(calls.prepare).not.toHaveBeenCalled();
  });

  it("isolates projectless local views and refuses a project with no authenticated actor", async () => {
    actor = undefined;
    const instance = app();
    const prepare = (projectId?: string) => instance.request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-MCP-Session-Auth": "Bearer " + token },
      body: JSON.stringify({ ...body(), projectId }),
    });
    expect((await prepare("project")).status).toBe(401);
    expect((await prepare()).status).toBe(200);
    expect((await prepare()).status).toBe(200);
    const [one, two] = calls.prepare.mock.calls;
    expect(one[1].originOwner).not.toBe(two[1].originOwner);
  });

  it("scopes local reads, admissions and releases to the verified account and project", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("GUEST_JWT_PRIVATE_KEY", "");
    vi.stubEnv("GUEST_JWT_PUBLIC_KEY", "");
    initGuestTokenSecret();
    vi.unstubAllEnvs();
    const first = issueGuestToken();
    const second = issueGuestToken();
    const instance = new Hono();
    const manager = new MCPClientManager({ server: { url: "https://server.example/mcp" } });
    vi.spyOn(manager, "readResource").mockResolvedValue({
      contents: [{ uri: "ui://view", mimeType: "text/html;profile=mcp-app", text: body().html }],
    });
    vi.spyOn(manager, "listResources").mockResolvedValue({ resources: [] });
    instance.use("*", async (c, next) => {
      c.mcpClientManager = manager;
      await next();
    });
    const root = "/api/apps/mcp-apps";
    instance.use("*", requestLogContextMiddleware);
    instance.route(root, mcpApps);
    async function prepare(guest: typeof first, projectId: string) {
      const auth = { ...headers(), Authorization: "Bearer " + guest.token };
      const read = await instance.request(root + "/widget-content", {
        method: "POST", headers: auth,
        body: JSON.stringify({ ...body().source, projectId, toolId: "call", toolName: "show", cspMode: "widget-declared" }),
      });
      expect(read.status).toBe(200);
      const { sourceReceipt } = await read.json();
      const response = await instance.request(root + "/view-admissions", {
        method: "POST", headers: auth,
        body: JSON.stringify({ ...body(), projectId, sourceReceipt }),
      });
      expect(response.status).toBe(200);
      const owner = calls.prepare.mock.calls.at(-1)![1];
      expect(owner.ownerHash).toBe(openSandboxClaim(sourceReceipt).owner);
      const release = await instance.request(root + "/view-admissions/" + body().viewInstanceId, {
        method: "DELETE", headers: auth, body: JSON.stringify({ source: body().source, projectId }),
      });
      expect(release.status).toBe(204);
      expect(calls.dispose).toHaveBeenLastCalledWith(body().viewInstanceId, owner.ownerHash);
      return owner.originOwner;
    }
    const origin = await prepare(first, "one");
    expect(await prepare(first, "one")).toBe(origin);
    expect(await prepare(second, "one")).not.toBe(origin);
    expect(await prepare(first, "two")).not.toBe(origin);
  });

  it("binds the synthetic platform App to the authorized project through release", async () => {
    const url = "/api/web/apps/mcp-apps/view-admissions";
    const source = { ...body().source, serverId: MCPJAM_PLATFORM_SERVER_ID };
    const instance = app(true);
    const prepare = (projectId?: string) => instance.request(url, {
      method: "POST", headers: headers(), body: JSON.stringify({ ...body(), source, projectId }),
    });
    expect((await prepare()).status).toBe(400);
    calls.project.mockRejectedValueOnce(new WebRouteError(403, ErrorCode.FORBIDDEN, "Denied"));
    expect((await prepare("denied")).status).toBe(403);
    expect(calls.prepare).not.toHaveBeenCalled();
    for (const projectId of ["one", "one", "two"]) {
      expect((await prepare(projectId)).status).toBe(200);
      expect(calls.project).toHaveBeenLastCalledWith(expect.anything(), "fixture-user-token", projectId);
      await instance.request(url + "/" + body().viewInstanceId, {
        method: "DELETE", headers: headers(), body: JSON.stringify({ source, projectId }),
      });
      expect(calls.dispose).toHaveBeenLastCalledWith(body().viewInstanceId, calls.prepare.mock.calls.at(-1)![1].ownerHash);
    }
    const origins = calls.prepare.mock.calls.map(([, owner]) => owner.originOwner);
    expect(origins[0]).toBe(origins[1]);
    expect(origins[0]).not.toBe(origins[2]);
    expect(calls.authorize).not.toHaveBeenCalled();
  });

  it("refuses a synthetic platform caller without a verified actor", async () => {
    actor = undefined;
    const response = await app(true).request(
      "/api/web/apps/mcp-apps/view-admissions",
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          ...body(),
          projectId: "project",
          source: { ...body().source, serverId: MCPJAM_PLATFORM_SERVER_ID },
        }),
      },
    );
    expect(response.status).toBe(401);
    expect(calls.prepare).not.toHaveBeenCalled();
  });

  it("rejects a malformed body before authorization", async () => {
    const response = await app(true).request("/api/web/apps/mcp-apps/view-admissions", {
      method: "POST", headers: headers(), body: "{",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { admissionReason: "invalid_request" } });
    expect(calls.authorize).not.toHaveBeenCalled();
  });

  it("keeps retryable service failure distinct from a terminal admission refusal", async () => {
    const instance = app();
    calls.prepare.mockRejectedValueOnce(
      new WebRouteError(
        503,
        ErrorCode.INTERNAL_ERROR,
        "Temporarily unavailable",
      ),
    );
    let response = await instance.request(
      "/api/apps/mcp-apps/view-admissions",
      { method: "POST", headers: headers(), body: JSON.stringify(body()) },
    );
    expect(response.status).toBe(503);
    calls.prepare.mockRejectedValueOnce(new Error("Admission expired"));
    response = await instance.request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body()),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { admissionReason: "unexpected" } });
  });

  it("derives cleanup authority from the current actor rather than request fields", async () => {
    const instance = app();
    await instance.request("/api/apps/mcp-apps/view-admissions", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body()),
    });
    const preparedOwner = calls.prepare.mock.calls[0][1].ownerHash;
    actor = "different-user";
    const response = await instance.request(
      `/api/apps/mcp-apps/view-admissions/${body().viewInstanceId}`,
      {
        method: "DELETE",
        headers: headers(),
        body: JSON.stringify({
          source: body().source,
          ownerHash: preparedOwner,
        }),
      },
    );
    expect(response.status).toBe(204);
    expect(calls.dispose.mock.calls[0][1]).not.toBe(preparedOwner);
  });
});

describe("App documents in hosted dev (npm run dev:hosted)", () => {
  const url = "/api/web/apps/mcp-apps/view-admissions";
  const admit = (instance: Hono, extra: Record<string, unknown> = {}) =>
    instance.request(url, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        ...body(),
        projectId: "project",
        serverId: "server",
        ...extra,
      }),
    });
  const release = (instance: Hono) =>
    instance.request(`${url}/${body().viewInstanceId}`, {
      method: "DELETE",
      headers: headers(),
      body: JSON.stringify({ source: body().source, projectId: "project" }),
    });

  beforeEach(() => {
    runtimeMode.hosted = true;
    // What `dev:server` sets, with no sandbox origin configured.
    vi.stubEnv("ENVIRONMENT", "dev");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MCPJAM_SANDBOX_ORIGIN", "");
    vi.stubEnv("VITE_MCPJAM_SANDBOX_ORIGIN", "");
    calls.prepareHosted.mockReset().mockResolvedValue({
      admissionId: body().viewInstanceId,
      proxyUrl:
        "https://v-0123456789abcdef.sandbox.mcpjam.com/api/web/apps/mcp-apps/sandbox-proxy",
      htmlSha256: "a".repeat(64),
      expiresAt: Date.now() + 7200000,
    });
    calls.releaseHosted.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serves the App from this machine's loopback sandbox", async () => {
    const instance = app(true);
    expect((await admit(instance)).status).toBe(200);
    expect(calls.authorize).toHaveBeenCalledOnce();
    expect(calls.prepare).toHaveBeenCalledOnce();
    expect(calls.prepareHosted).not.toHaveBeenCalled();
    expect((await release(instance)).status).toBe(204);
    expect(calls.dispose).toHaveBeenCalledOnce();
    expect(calls.releaseHosted).not.toHaveBeenCalled();
  });

  it.each([
    ["a production build", { NODE_ENV: "production" }],
    ["a server the dev script did not start", { ENVIRONMENT: "" }],
    [
      "a configured sandbox origin",
      { MCPJAM_SANDBOX_ORIGIN: "https://sandbox.mcpjam.com" },
    ],
  ])("keeps the hosted sandbox for %s", async (_label, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const instance = app(true);
    expect((await admit(instance)).status).toBe(200);
    expect(calls.prepareHosted).toHaveBeenCalledOnce();
    expect(calls.prepare).not.toHaveBeenCalled();
    expect((await release(instance)).status).toBe(204);
    expect(calls.releaseHosted).toHaveBeenCalledOnce();
    expect(calls.dispose).not.toHaveBeenCalled();
  });

  it("refuses a page that is not on this machine", async () => {
    vi.stubEnv("ALLOWED_ORIGINS", "https://app.example");
    const response = await admit(app(true), {
      hostOrigin: "https://app.example",
    });
    expect(response.status).toBe(403);
    expect(calls.authorize).not.toHaveBeenCalled();
    expect(calls.prepare).not.toHaveBeenCalled();
    expect(calls.prepareHosted).not.toHaveBeenCalled();
  });
});
