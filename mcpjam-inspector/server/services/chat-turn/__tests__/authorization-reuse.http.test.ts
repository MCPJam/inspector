// @vitest-environment node
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { bearerAuthMiddleware } from "../../../middleware/bearer-auth.js";
import {
  authorizeManagedProject,
  prepareTurnAuthorization,
} from "../turn-authorization.js";
import {
  startHarnessModelBroker,
  revokeHarnessModelBroker,
} from "../../../utils/harness/harness-model-broker.js";
import { pinClaudeEvidence } from "../../../utils/harness/claude-evidence.js";
import { ClaudeTurnCapture } from "../../../utils/harness/claude-turn-capture.js";
import { StreamTurnDriver } from "../../../utils/stream-turn-driver.js";
import { persistChatSessionToConvex } from "../../../utils/chat-ingestion.js";
import http from "node:http";
import { generateKeyPair, SignJWT } from "jose";
import type { AuthKitVerifyDeps } from "../../authkit-jwt.js";
const verification = vi.hoisted(() => ({
  deps: undefined as AuthKitVerifyDeps | undefined,
}));
vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("../../authkit-jwt.js", async (original) => {
  const actual = await original<typeof import("../../authkit-jwt.js")>();
  return {
    ...actual,
    classifyAuthKitBearer: (token: string) =>
      actual.classifyAuthKitBearer(
        token,
        verification.deps && {
          ...verification.deps,
          anyAudienceIssuers: new Set([issuer]),
        },
      ),
    verifyAuthKitToken: (
      token: string,
      _deps: AuthKitVerifyDeps | undefined,
      options: { allowMcpResourceAudience?: boolean },
    ) => actual.verifyAuthKitToken(token, verification.deps, options),
  };
});
vi.mock("../resolve-hosted-chat-setup.js", () => ({
  resolveHostedChatSetup: async () => ({
    mode: "interactive",
    hostRuntimeConfig: {},
    environmentSpec: null,
    scenarioEnvironment: null,
    effectiveCapabilities: null,
    clientTurn: false,
    attribution: null,
    pluginDisabled: [],
    authoritativeConnectionPolicy: false,
    pinsEnvironment: false,
    authoritativeCapabilities: false,
    toolConfiguration: null,
    toolConfigurationUnavailable: false,
    workspaceToolsBarred: false,
  }),
}));
vi.mock("../../../utils/built-in-tools/built-in-tool-policy.js", () => ({
  resolveTurnBuiltInToolIds: async () => ({ ids: [], dropped: [] }),
}));
vi.mock("../../../utils/harness/local/run-resources.js", async (original) => ({
  ...(await original<
    typeof import("../../../utils/harness/local/run-resources.js")
  >()),
  shouldUseLocalHarness: async () => false,
}));
vi.mock("../../../utils/skill-tools.js", async (original) => ({
  ...(await original<typeof import("../../../utils/skill-tools.js")>()),
  listLocalRuntimeSkills: async () => [],
}));
import { resolveManagedTurnSetup } from "../managed-setup.js";
import { getBackgroundRunBearerForRequest } from "../../../utils/v1-convex-token.js";
import { createHostedRpcLogCollector } from "../../../routes/web/hosted-rpc-logs.js";
import {
  RevokedSessionCache,
  setRevokedSessionCacheForTests,
} from "../../revoked-session-cache.js";
const issuer = "https://login.mcpjam.com";
const clientId = "client_01K4C1TVPBE7JTBFQJF9SDW9P9";
const requests: {
  path: string;
  authorization?: string;
  organization?: string;
  proof?: string;
  body?: string;
}[] = [];
const broker = "/web/harness/model-broker/";
const snapshot = {
  partial: true,
  attempts: [
    { entries: [["inline", "sample"]], id: crypto.randomUUID(), partial: true },
    { entries: 0, id: crypto.randomUUID(), partial: true },
  ],
  source: "hosted",
};
let backend: http.Server;
let backendUrl: string;
let token: string;
let replacementToken: string;
let session: string;
let tokenIndex = 0;
let legacyAuthorization = false;
let revoked: RevokedSessionCache;
let sign: (subject: string, sid: string) => Promise<string>;
beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  verification.deps = {
    clientId,
    resolveKey: (value) => (value === issuer ? publicKey : null),
  };
  sign = (subject, sid) =>
    new SignJWT({ sid })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setSubject(subject)
      .setAudience(clientId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  backend = http.createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    let body = "";
    for await (const chunk of req) body += chunk;
    const proof = String(req.headers["x-mcpjam-claude-proof"] ?? "");
    requests.push({
      proof, body,
      path,
      authorization: req.headers.authorization,
      organization: String(req.headers["x-mcpjam-acting-in-org"] ?? ""),
    });
    res.setHeader("content-type", "application/json");
    if (path === "/web/authorize-project") {
      res.end(
        JSON.stringify({
          organizationId: "authorized-org",
          ...(legacyAuthorization ? {} : { projectRole: "editor" }),
        }),
      );
    } else if (path === broker + "start") {
      const { runId, modelId } = JSON.parse(body);
      res.end(
        JSON.stringify({
          ok: true,
          runId,
          expiresAt: Date.now() + 60000,
          protocol: modelId.split("/")[0],
          proxyBaseUrl: "https://proxy.test",
          delivery: "e2b-network-transform",
          ...(proof ? { claudeCaptureHandle: "handle" } : {}),
        }),
      );
    } else if (path === broker + "claude-inventory") {
      res.end(JSON.stringify(proof ? snapshot : null));
    } else if (path === broker + "revoke") {
      res.end(JSON.stringify({ ok: true }));
    } else if (path === "/ingest-chat") {
      res.end(JSON.stringify({ version: 1 }));
    } else if (path === "/api/query") {
      res.end(
        JSON.stringify({
          status: "success",
          value: [
            { _id: "project-1", organizationId: "lookup-org" },
            { _id: "project-2", organizationId: "second-project-org" },
          ],
        }),
      );
    } else if (path === "/web/delegated-token") {
      res.end(
        JSON.stringify({
          ok: true,
          token: "fixture-delegation",
          expiresAt: Date.now() + 2 * 60 * 60 * 1000,
        }),
      );
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Unexpected fixture path" }));
    }
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  const address = backend.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture address");
  backendUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  backend.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    backend.close((error) => (error ? reject(error) : resolve())),
  );
  setRevokedSessionCacheForTests(undefined);
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  requests.length = 0;
  legacyAuthorization = false;
  session = `session-${++tokenIndex}`;
  token = await sign(`user-${tokenIndex}`, session);
  replacementToken = await sign(
    `replacement-${tokenIndex}`,
    `${session}-replacement`,
  );
  revoked = new RevokedSessionCache({
    fetchPage: async () => ({
      sessions: [],
      cursor: null,
      isDone: true,
      watermark: Date.now(),
    }),
  });
  await revoked.scan();
  setRevokedSessionCacheForTests(revoked);
  vi.stubEnv("CONVEX_URL", backendUrl);
  vi.stubEnv("CONVEX_HTTP_URL", backendUrl);
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service");
});
function app() {
  return new Hono().post("/:mode", async (c) => {
    c.set("authMethod", "authkit_jwt");
    const mode = c.req.param("mode");
    try {
      if (mode !== "no-setup") {
        const setup = await resolveManagedTurnSetup({
          c,
          bearerToken: token,
          localIngress: true,
          rawBody: {
            projectId: "project-1",
            selectedServerIds: [],
            messages: [{ role: "user", content: "hello" }],
            model: {
              id: "openai/gpt-5-mini",
              provider: "openai",
              name: "GPT-5 Mini",
            },
          },
          rpcCollector: createHostedRpcLogCollector({}),
        });
        if (setup.response) return setup.response;
      }
      if (mode === "new-bearer")
        c.req.raw.headers.set("authorization", `Bearer ${replacementToken}`);
      if (mode === "revoked") revoked.markRevokedLocally(session);
      const bearer = await getBackgroundRunBearerForRequest(
        c,
        mode === "other-project" ? "project-2" : "project-1",
      );
      return c.json({ bearer: await bearer() });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        403,
      );
    }
  });
}
function request(target: Hono, mode: string) {
  return target.request(`/${mode}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
}
function count(path: string) {
  return requests.filter((entry) => entry.path === path).length;
}
describe("managed setup to delegation over HTTP", () => {
  it.each([
    ["claude-code", "anthropic/claude-haiku-4.5"],
    ["opencode", "anthropic/claude-haiku-4.5"],
    ["codex", "openai/gpt-5-mini"],
    ["copilot-cli", "openai/gpt-5-mini"],
  ] as const)("captures initial and warm %s turns without extra authorization or save calls", async (harnessId, modelId) => {
    vi.stubEnv("WORKOS_CLIENT_ID", clientId);
    vi.stubEnv("AUTHKIT_DOMAIN", "login.mcpjam.com");
    const key = "fixture-service-key";
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", " " + key + " ");
    const verifier = await crypto.subtle.importKey(
      "raw",
      Buffer.from(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const hash = (value: string) =>
      createHash("sha256").update(value).digest("hex");
    const projectId = "project-1",
      chatSessionId = "chat";
    const executionTarget = { kind: "adhoc", projectId } as const;
    let promptIndex = 0;
    const target = new Hono().post(
      "/api/web/chat-v2",
      bearerAuthMiddleware,
      async (c) => {
        await authorizeManagedProject(c, token, {
          projectId,
          chatSessionId,
          target: executionTarget,
          serverIds: [],
        });
        const auth = await prepareTurnAuthorization(
          c,
          { projectId, chatSessionId, executionTarget },
          { own: vi.fn() },
        );
        if (!auth) throw new Error("Missing turn authorization");
        const turnId = crypto.randomUUID(),
          runId = crypto.randomUUID();
        const claudeEvidence = pinClaudeEvidence(
          c,
          projectId,
          chatSessionId,
          "box",
        );
        let bearer = await auth.getAuthorization();
        const t0 = performance.now();
        const capture = new ClaudeTurnCapture(
          { sessionId: chatSessionId, turnId },
          projectId,
          async () => bearer,
          claudeEvidence,
        );
        const start = await startHarnessModelBroker({
          box: { kind: "sandbox", sandboxRowId: "box" },
          harnessId,
          modelId,
          runId,
          bearer,
          claudeCapture: capture.binding,
          claudeEvidence,
        });
        if (!start.ok) throw new Error("Start failed");
        const t1 = performance.now();
        if (start.claudeCaptureHandle)
          capture.bindHosted(start.claudeCaptureHandle, runId);
        const driver = new StreamTurnDriver({
          turnId,
          promptIndex,
          modelId,
          engine: "harness",
          traceBaseMs: Date.now(),
          spans: [],
        });
        const writer = { write: vi.fn() };
        capture.step(driver, writer);
        bearer = await auth.getCleanupAuthorization();
        await revokeHarnessModelBroker({ runId, bearer });
        const t2 = performance.now();
        await capture.finish(driver, writer);
        const t3 = performance.now();
        const turnTrace = driver.buildPersistedTrace();
        expect(writer.write.mock.calls[0]?.[0].data.claudeInventory).toEqual(
          snapshot,
        );
        expect(
          claudeEvidence?.forSave(
            JSON.stringify({
              sourceType: "direct",
              origin: "playground",
              modelSource: "mcpjam",
              projectId,
              chatSessionId,
              turnId: "startup",
              turnTrace: { ...turnTrace, turnId: "startup" },
            }),
          ),
        ).toBeUndefined();
        const t4 = performance.now();
        const saved = await persistChatSessionToConvex(
          {
            projectId,
            chatSessionId,
            modelId,
            modelSource: "mcpjam",
            origin: "playground",
            sourceType: "direct",
            startedAt: turnTrace.startedAt,
            turnTrace,
            authHeader: await auth.getAuthorization(),
            claudeEvidence,
          },
          c,
        );
        const t5 = performance.now();
        if (process.env.REPORT_TURN_TIMINGS === "1") {
          process.stdout.write(
            JSON.stringify({
              promptIndex,
              start: t1 - t0,
              stepAndRevoke: t2 - t1,
              final: t3 - t2,
              save: t5 - t4,
            }) + "\n",
          );
        }
        return c.json({
          outcome: saved.outcome,
          live: writer.write.mock.calls.length,
        });
      },
    );
    for (promptIndex of [0, 1, 2, 3]) {
      requests.length = 0;
      const result = await request(target, "api/web/chat-v2");
      expect.soft(await result.json()).toEqual({ outcome: "saved", live: 1 });
      expect
        .soft(requests.map((r) => r.path))
        .toEqual([
          "/web/authorize-project",
          ...(!promptIndex ? ["/web/delegated-token"] : []),
          broker + "start",
          broker + "claude-inventory",
          broker + "revoke",
          broker + "claude-inventory",
          "/ingest-chat",
        ]);
      expect.soft(requests.filter((r) => r.proof)).toHaveLength(4);
      const start = JSON.parse(
        requests.find((row) => row.path === broker + "start")?.body ?? "{}",
      );
      const save = JSON.parse(requests.at(-1)?.body ?? "{}");
      expect(save.turnTrace).not.toHaveProperty("claudeInventory");
      expect(save.turnId).toBe(start.claudeCapture.turnId);
      expect(save.turnTrace.turnId).toBe(save.turnId);
      for (const { proof, path, body } of requests) {
        if (!proof) continue;
        expect(body).not.toContain(proof);
        expect(body).not.toContain(session);
        const [payload, signature] = proof.split(".");
        expect(
          await crypto.subtle.verify(
            "HMAC",
            verifier,
            Buffer.from(signature, "base64url"),
            Buffer.from("mcpjam:claude-inventory:v1." + payload),
          ),
        ).toBe(true);
        const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
        const op =
          path === broker + "start"
            ? "bind"
            : path === "/ingest-chat"
              ? "ingest"
              : "read";
        expect(claims).toEqual({
          aud: "mcpjam-backend",
          op,
          iat: expect.any(Number),
          exp: claims.iat + 30000,
          sessionExp: expect.any(Number),
          sid: session,
          sub: "user-" + tokenIndex,
          organizationId: "authorized-org",
          projectId,
          sessionId: chatSessionId,
          turnId: save.turnId,
          runId: start.runId,
          sandboxRowId: "box",
          bearerHash: hash("fixture-delegation"),
          ...(op === "bind" ? {} : { handle: "handle" }),
          ...(op === "ingest"
            ? {
                promptIndex,
                startedAt: save.turnTrace.startedAt,
                snapshotHash: hash(JSON.stringify(snapshot)),
              }
            : {}),
        });
      }
      for (const row of requests.filter(
        (r) => r.path.startsWith(broker) || r.path === "/ingest-chat",
      ))
        expect(row.authorization).toBe("Bearer fixture-delegation");
    }
  });
  it("binds once on the original bearer and stops signing after revocation", async () => {
    vi.stubEnv("AUTHKIT_DOMAIN", "login.mcpjam.com");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-key");
    const projectId = "project-1",
      chatSessionId = "chat";
    const target = new Hono().post(
      "/api/web/chat-v2",
      bearerAuthMiddleware,
      async (c) => {
        await authorizeManagedProject(c, token, {
          projectId,
          chatSessionId,
          target: { kind: "adhoc", projectId },
          serverIds: [],
        });
        expect(
          pinClaudeEvidence(c, "other", chatSessionId, "box"),
        ).toBeUndefined();
        const evidence = pinClaudeEvidence(c, projectId, chatSessionId, "box");
        if (!evidence) throw new Error("Expected an eligible session");
        const authorization = "Bearer " + token;
        const binding = { sessionId: chatSessionId, turnId: "turn" };
        const url = backendUrl + broker;
        expect(
          evidence.bind(url + "start", authorization, "other", "run", binding),
        ).toBeUndefined();
        const start = await startHarnessModelBroker({
          box: { kind: "sandbox", sandboxRowId: "box" },
          harnessId: "claude-code",
          modelId: "anthropic/claude-haiku-4.5",
          runId: "run",
          bearer: authorization,
          claudeCapture: binding,
          claudeEvidence: evidence,
        });
        expect(start).toMatchObject({
          ok: true,
          claudeCaptureHandle: "handle",
        });
        expect(
          evidence.bind(url + "start", authorization, "box", "other", binding),
        ).toBeUndefined();
        const read = url + "claude-inventory";
        expect(
          evidence.read(read, authorization, "other", "handle"),
        ).toBeUndefined();
        expect(
          evidence.read(
            "https://other.test" + broker + "claude-inventory",
            authorization,
            "run",
            "handle",
          ),
        ).toBeUndefined();
        const trace = { turnId: "turn", promptIndex: 1, traceBaseMs: 123 };
        expect(
          evidence.read(read, authorization, "run", "handle"),
        ).toBeTruthy();
        expect(
          evidence.read(read, authorization, "run", "other"),
        ).toBeUndefined();
        evidence.finish("handle", snapshot, trace);
        const save = {
          sourceType: "direct",
          origin: "playground",
          modelSource: "mcpjam",
          projectId,
          chatSessionId,
          turnId: "turn",
          turnTrace: { turnId: "turn", promptIndex: 1, startedAt: 123 },
        };
        for (const change of [
          { chatSessionId: "other" },
          { turnId: "other" },
          { surface: "share_link" },
          { modelSource: "byok" },
          { projectId: "other" },
          { turnTrace: { ...save.turnTrace, startedAt: 456 } },
        ]) {
          expect(
            evidence.forSave(JSON.stringify({ ...save, ...change })),
          ).toBeUndefined();
        }
        const signSave = evidence.forSave(JSON.stringify(save));
        const ingest = backendUrl + "/ingest-chat";
        expect(signSave?.(ingest, authorization)).toBeTruthy();
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 600000);
        try {
          expect(signSave?.(ingest, authorization)).toBeUndefined();
        } finally {
          clock.mockRestore();
        }
        revoked.markRevokedLocally(session);
        expect(
          evidence.read(read, authorization, "run", "handle"),
        ).toBeUndefined();
        expect(signSave?.(ingest, authorization)).toBeUndefined();
        return c.json({ ok: true });
      },
    );
    expect((await request(target, "api/web/chat-v2")).status).toBe(200);
    expect(requests.map((r) => r.path)).toEqual([
      "/web/authorize-project",
      broker + "start",
    ]);
    const payload = requests.at(-1)?.proof?.split(".")[0] ?? "";
    expect(
      JSON.parse(Buffer.from(payload, "base64url").toString()),
    ).toMatchObject({
      op: "bind",
      sid: session,
      bearerHash: createHash("sha256").update(token).digest("hex"),
    });
  });
  it("uses actual project authorization without a project-list request", async () => {
    const response = await request(app(), "same");
    expect(await response.json()).toEqual({ bearer: "fixture-delegation" });
    expect(count("/web/authorize-project")).toBe(1);
    expect(count("/api/query")).toBe(0);
    expect(
      requests.find((entry) => entry.path === "/web/delegated-token")
        ?.organization,
    ).toBe("authorized-org");
  });
  it.each(["other-project", "new-bearer"])(
    "looks up access for %s",
    async (mode) => {
      expect((await request(app(), mode)).status).toBe(200);
      expect(count("/api/query")).toBe(1);
      expect(
        requests.find((entry) => entry.path === "/api/query")?.authorization,
      ).toBe(`Bearer ${mode === "new-bearer" ? replacementToken : token}`);
      expect(
        requests.find((entry) => entry.path === "/web/delegated-token")
          ?.organization,
      ).toBe(mode === "other-project" ? "second-project-org" : "lookup-org");
    },
  );
  it("does not carry proof into another HTTP request", async () => {
    const target = app();
    expect((await request(target, "same")).status).toBe(200);
    expect((await request(target, "no-setup")).status).toBe(200);
    expect(count("/web/authorize-project")).toBe(1);
    expect(count("/api/query")).toBe(1);
  });
  it("rechecks revocation after setup before delegation", async () => {
    expect((await request(app(), "revoked")).status).toBe(403);
    expect(count("/web/authorize-project")).toBe(1);
    expect(count("/api/query")).toBe(0);
    expect(count("/web/delegated-token")).toBe(0);
  });
  it("keeps lookup when older authorization omits the role", async () => {
    legacyAuthorization = true;
    expect((await request(app(), "same")).status).toBe(200);
    expect(count("/api/query")).toBe(1);
    expect(
      requests.find((entry) => entry.path === "/web/delegated-token")
        ?.organization,
    ).toBe("lookup-org");
  });
});
