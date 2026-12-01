import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPair, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { MCPClientManager } from "@mcpjam/sdk";
import { handleMCPJamFreeChatModel } from "../mcpjam-stream-handler.js";
import { TurnAuthorizationRegistry, type TurnAuthorization } from "../../services/turn-authorization.js";
import { RevokedSessionCache, setRevokedSessionCacheForTests } from "../../services/revoked-session-cache.js";

function sse(events: object[]) {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); setRevokedSessionCacheForTests(null); });

function turnAuthorization(getAuthorization: () => Promise<string>): TurnAuthorization {
  return {
    start: () => undefined,
    getAuthorization,
    getCleanupAuthorization: async () => "Bearer cleanup",
    dispose: () => undefined,
  };
}

it.each([false, true])("emulated UI stream renews before post-form model continuation; revoked=%s", async (revoked) => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://emulated.invalid");
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const keys = await generateKeyPair("RS256");
  const mint = () => new SignJWT({ sid: "same-session", org_id: "same-org" })
    .setProtectedHeader({ alg: "RS256" }).setSubject("same-actor")
    .setIssuedAt(Math.floor(now / 1000)).setExpirationTime(Math.floor(now / 1000) + 300).sign(keys.privateKey);
  const original = await mint();
  const verify = async (token: string) => {
    const { payload } = await jwtVerify(token, keys.publicKey, { currentDate: new Date(now) });
    return { sub: payload.sub!, sid: "same-session", orgId: "same-org" };
  };
  const registry = new TurnAuthorizationRegistry(verify);
  const owner = { subject: "same-actor", sessionId: "same-session", organizationId: "same-org" };
  const cache = new RevokedSessionCache({ fetchPage: async () => ({ sessions: [], cursor: null, isDone: true, watermark: now }) });
  await cache.scan(); setRevokedSessionCacheForTests(cache);
  let lease: ReturnType<typeof registry.create> | undefined;
  const started = vi.fn();
  const dispose = vi.fn(() => lease?.dispose());
  const authorization: TurnAuthorization = {
    start: (turnId, writer) => {
      started(turnId);
      lease = registry.create(owner, { projectId: "project", chatSessionId: "chat", turnId,
        requestId: "a094d256-5ee7-4a8c-b677-2f18a692f121" }, original);
      writer.write({ type: "data-turn-authorization", transient: true, data: lease.data });
    },
    getAuthorization: async () => lease!.getAuthorization(),
    getCleanupAuthorization: async () => lease!.getCleanupAuthorization(),
    dispose,
  };
  let fresh = "";
  const execute = vi.fn(async () => {
    now += 360_000;
    await cache.scan();
    await expect(verify(original)).rejects.toThrow();
    fresh = await mint();
    await registry.renew(lease!.data, owner, fresh);
    if (revoked) cache.markRevokedLocally("same-session");
    await authorization.getAuthorization();
    return { accepted: true, tolerance: 0 };
  });
  const fetchModel = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    expect(started).toHaveBeenCalledOnce();
    const expected = fetchModel.mock.calls.length === 1 ? original : fresh;
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${expected}`);
    await verify(expected);
    return fetchModel.mock.calls.length === 1
      ? sse([{ type: "tool-input-available", toolCallId: "only-call", toolName: "review", input: {} }, { type: "finish", finishReason: "tool-calls" }])
      : sse([{ type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "accepted once" },
        { type: "text-end", id: "answer" }, { type: "finish", finishReason: "stop" }]);
  });
  const response = await handleMCPJamFreeChatModel({
    messages: [{ role: "user", content: "Wait for my form answer" }],
    modelId: "openai/gpt-5-nano", systemPrompt: "",
    tools: { review: { inputSchema: z.object({}), execute } },
    mcpClientManager: new MCPClientManager({}), turnAuthorization: authorization,
    authHeader: `Bearer ${original}`, heartbeatIntervalMs: 0,
    onStreamComplete: dispose,
  });
  const stream = await response.text();
  expect(started).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
  expect(fetchModel).toHaveBeenCalledTimes(revoked ? 1 : 2);
  expect(stream).toContain('"type":"data-turn-authorization"');
  expect(stream).toContain('"transient":true');
  expect(stream).toContain(revoked ? '"type":"error"' : "accepted once");
  expect(dispose).toHaveBeenCalledOnce();
  await expect(authorization.getAuthorization()).rejects.toThrow();
});

it.each([
  { reason: "caller revocation", error: Object.assign(new Error("revoked"), { code: "SESSION_REVOKED" }) },
  { reason: "authority service failure", error: Object.assign(new Error("authority unavailable"), { status: 503 }) },
])("does not execute a model-returned tool when fresh auth fails: $reason", async ({ error }) => {
  let denied = false;
  const getAuthorization = vi.fn(async () => {
    if (denied) throw error;
    return "Bearer current";
  });
  const execute = vi.fn(async () => ({ accepted: true }));
  const fetchModel = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer current");
    denied = true;
    return sse([
      { type: "tool-input-available", toolCallId: "write-call", toolName: "write", input: {} },
      { type: "finish", finishReason: "tool-calls" },
    ]);
  });

  const response = await handleMCPJamFreeChatModel({
    messages: [{ role: "user", content: "Write once" }],
    modelId: "openai/gpt-5-nano",
    systemPrompt: "",
    tools: { write: { inputSchema: z.object({}), execute } },
    mcpClientManager: new MCPClientManager({}),
    turnAuthorization: turnAuthorization(getAuthorization),
    authHeader: "Bearer caller",
    heartbeatIntervalMs: 0,
  });

  await response.text();
  expect(fetchModel).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it("keeps authorized sibling tools concurrent and blocks the next model dispatch after revocation", async () => {
  let revoked = false;
  const getAuthorization = vi.fn(async () => {
    if (revoked) throw Object.assign(new Error("revoked"), { code: "SESSION_REVOKED" });
    return "Bearer current";
  });
  let signalFirstStart = () => undefined;
  const firstStarted = new Promise<void>((resolve) => { signalFirstStart = resolve; });
  let releaseFirst = () => undefined;
  const firstRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstExecute = vi.fn(async () => {
    signalFirstStart();
    await firstRelease;
    return { accepted: true };
  });
  const secondExecute = vi.fn(async () => ({ accepted: true }));
  const fetchModel = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([
    { type: "tool-input-available", toolCallId: "first-call", toolName: "first", input: {} },
    { type: "tool-input-available", toolCallId: "second-call", toolName: "second", input: {} },
    { type: "finish", finishReason: "tool-calls" },
  ]));

  const responsePromise = handleMCPJamFreeChatModel({
    messages: [{ role: "user", content: "Write twice" }],
    modelId: "openai/gpt-5-nano",
    systemPrompt: "",
    tools: {
      first: { inputSchema: z.object({}), execute: firstExecute },
      second: { inputSchema: z.object({}), execute: secondExecute },
    },
    mcpClientManager: new MCPClientManager({}),
    turnAuthorization: turnAuthorization(getAuthorization),
    authHeader: "Bearer caller",
    heartbeatIntervalMs: 0,
  });

  await firstStarted;
  await vi.waitFor(() => expect(secondExecute).toHaveBeenCalledOnce());
  expect(getAuthorization).toHaveBeenCalledTimes(3);
  revoked = true;
  releaseFirst();
  const response = await responsePromise;
  await response.text();

  expect(firstExecute).toHaveBeenCalledOnce();
  expect(secondExecute).toHaveBeenCalledOnce();
  expect(fetchModel).toHaveBeenCalledOnce();
});
