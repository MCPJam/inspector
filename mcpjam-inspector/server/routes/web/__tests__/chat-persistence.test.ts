import { COMPLETED_TURN_RETRY_TTL_MS } from "../../../../shared/persist-receipt.js";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PersistReceiptData } from "@/shared/persist-receipt";
const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  membership: true,
  tokenBlocked: false,
  hosted: false,
}));
vi.mock("../../../config.js", async (original) => ({ ...await original<object>(), get HOSTED_MODE() { return mocks.hosted; } }));
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: async (
    c: {
      req: { header: (key: string) => string };
      set: (key: string, value: string) => void;
      json: (body: unknown, status: number) => Response;
    },
    next: () => Promise<void>,
  ) => {
    const token = c.req.header("authorization");
    mocks.verify(token);
    if (!token?.startsWith("Bearer fresh-"))
      return c.json({ error: "Expired" }, 401);
    c.set("authMethod", "authkit_jwt");
    c.set("workosSessionId", "session");
    c.set("workosUserId", token.slice("Bearer fresh-".length));
    return next();
  },
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async (c: {
    req: { header: (name: string) => string };
  }) =>
    mocks.tokenBlocked
      ? new Promise<string>(() => {})
      : c.req.header("authorization").slice(7),
}));
import routes from "../chat-persistence.js";
import { persistChatSessionToConvex } from "../../../utils/chat-ingestion.js";
import { finishPendingPersist, markRetainedTurnUnknownAfterPersistFailure } from "../../../utils/completed-turn-finalization.js";
import { CompletedTurnPersistence, completedTurnPersistence } from "../../../services/completed-turn-persistence.js";
import { setRevokedSessionCacheForTests } from "../../../services/revoked-session-cache.js";
import { createStoppedTurnRecovery } from "../../../../client/src/lib/stopped-turn-persistence.js";
import { createPersistReceiptRecovery } from "../../../../client/src/lib/persist-receipt-recovery.js";

const app = new Hono().route("/api/web/chat-persistence", routes);
const bodies: string[] = [];
beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
  setRevokedSessionCacheForTests(null);
  bodies.length = 0;
  mocks.membership = true;
  mocks.tokenBlocked = false;
  mocks.hosted = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit) => {
      if (input.endsWith("/web/authorize-project"))
        return Response.json(
          mocks.membership
            ? { chatEnvironments: true }
            : { error: "No access" },
          { status: mocks.membership ? 200 : 403 },
        );
      expect(input).toBe("https://convex.test/ingest-chat");
      bodies.push(String(init.body));
      return init.headers &&
        new Headers(init.headers).get("authorization") === "Bearer expired"
        ? Response.json(
            { error: "Could not validate token: token expired" },
            { status: 500 },
          )
        : Response.json({ version: 2 });
    }),
  );
});
afterEach(() => {
  setRevokedSessionCacheForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("recovers an expired final ingest through a real route and client receipt without replaying the completed operation", async () => {
  let operations = 0;
  operations++;
  const first = await persistChatSessionToConvex({
    chatSessionId: "chat",
    modelId: "model",
    modelSource: "mcpjam",
    origin: "playground",
    startedAt: 1,
    projectId: "project",
    authHeader: "Bearer expired",
    retryOwner: { subject: "actor", projectId: "project" },
    turnTrace: { turnId: "turn" } as never,
    sessionMessages: [{ role: "user", content: "private completed payload" }],
  });
  expect(first.outcome).toBe("failed");
  const recovery = createPersistReceiptRecovery(async (input, init) =>
    app.request(String(input), {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fresh-actor",
      },
    }),
  );
  let clientResult: Promise<PersistReceiptData> | undefined;
  const result = await finishPendingPersist(
    first,
    {
      write(chunk) {
        if (chunk.type !== "data-persist-receipt")
          throw new Error("Unexpected part");
        const data = chunk.data as PersistReceiptData;
        clientResult = recovery(data);
        expect(recovery(data)).toBe(clientResult);
      },
    },
    { chatSessionId: "chat", turnId: "turn" },
  );
  expect(result).toEqual({ outcome: "saved", version: 2 });
  expect(await clientResult).toMatchObject({ outcome: "saved", version: 2 });
  expect(new Set(bodies).size).toBe(1);
  expect(operations).toBe(1);
  expect(bodies).toHaveLength(4); // Three bounded expired attempts, one fresh save.
});

it("keeps a confirmed local receipt when lease cleanup outlasts the retry deadline", async () => {
  vi.useFakeTimers();
  const store = new CompletedTurnPersistence();
  const owner = { subject: "actor", projectId: "project", chatSessionId: "chat", turnId: "slow-cleanup" };
  const id = store.register(owner, "{}", owner.chatSessionId, owner.turnId, true)!;
  const cleanup = Promise.withResolvers<void>();
  const finalize = vi.fn(async () => { await cleanup.promise; return true; });
  const waiter = store.wait(id, finalize);
  await vi.advanceTimersByTimeAsync(COMPLETED_TURN_RETRY_TTL_MS - 1);
  const receipt = { outcome: "saved", version: 2 } as const;
  const recover = store.retry(id, owner, async () => receipt, true, async () => "fresh-actor");
  await vi.advanceTimersByTimeAsync(2);
  await expect(recover).resolves.toBe("pending");
  await expect(waiter).resolves.toEqual(receipt);
  await vi.advanceTimersByTimeAsync(COMPLETED_TURN_RETRY_TTL_MS + 1);
  await expect(store.findInterrupted(owner)).resolves.toBeUndefined();
  expect(finalize).toHaveBeenCalledExactlyOnceWith(receipt, "fresh-actor");
  cleanup.resolve();
  await vi.advanceTimersByTimeAsync(0);
  await expect(store.findInterrupted(owner)).resolves.toEqual(receipt);
});

it("rejects forged scope and replacement bodies without consuming the owner; revocation releases its waiter", async () => {
  const id = completedTurnPersistence.register(
    { subject: "actor", projectId: "project" },
    '{"chatSessionId":"chat","turnId":"turn"}',
    "chat",
    "turn",
  )!;
  const body = {
    retryHandle: id,
    projectId: "project",
    chatSessionId: "chat",
    turnId: "turn",
  };
  const request = (value: unknown, token = "fresh-actor") =>
    app.request("/api/web/chat-persistence", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(value),
    });
  expect((await request(body, "expired")).status).toBe(401);
  expect((await request(body, "fresh-other")).status).toBe(404);
  expect((await request({ ...body, projectId: "other" })).status).toBe(404);
  expect((await request({ ...body, turnId: "other" })).status).toBe(404);
  expect((await request({ ...body, body: "replacement" })).status).toBe(400);
  const waiting = completedTurnPersistence.wait(id);
  mocks.membership = false;
  expect((await request(body)).status).toBe(403);
  expect(await waiting).toMatchObject({ outcome: "failed" });
  expect((await request(body)).status).toBe(404);
  expect(bodies).toHaveLength(0);
});

it("cancels a waiting finalizer on client disconnect without any replay", async () => {
  const id = completedTurnPersistence.register(
    { subject: "actor", projectId: "project" },
    "{}",
    "chat",
    "turn",
  )!;
  const controller = new AbortController();
  const result = finishPendingPersist(
    { outcome: "failed", failureKind: "http_error", retryHandle: id },
    { write() {} },
    { chatSessionId: "chat", turnId: "turn" },
    controller.signal,
  );
  controller.abort();
  expect(await result).toMatchObject({ outcome: "failed" });
  expect(
    await completedTurnPersistence.retry(
      id,
      {
        subject: "actor",
        projectId: "project",
        chatSessionId: "chat",
        turnId: "turn",
      },
      vi.fn(),
    ),
  ).toBe("missing");
  expect(bodies).toHaveLength(0);
});

it.each(["token", "authorization"])(
  "ends the HTTP request and releases the waiter when %s never settles",
  async (stage) => {
    vi.useFakeTimers();
    mocks.tokenBlocked = stage === "token";
    vi.mocked(global.fetch).mockImplementation(
      async () => new Promise<Response>(() => {}),
    );
    const id = completedTurnPersistence.register(
      { subject: "actor", projectId: "project" },
      "{}",
      "chat",
      "turn",
    )!;
    const waiting = completedTurnPersistence.wait(id);
    const response = app.request("/api/web/chat-persistence", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fresh-actor",
      },
      body: JSON.stringify({
        retryHandle: id,
        projectId: "project",
        chatSessionId: "chat",
        turnId: "turn",
      }),
    });
    await vi.advanceTimersByTimeAsync(COMPLETED_TURN_RETRY_TTL_MS);
    expect((await response).status).toBe(200);
    expect(await waiting).toMatchObject({ outcome: "failed" });
    vi.useRealTimers();
  },
);

it("saves hosted completed bytes with fresh authority on another replica after authorization failed", async () => {
  mocks.hosted = true;
  vi.stubEnv("HISTORY_PROVENANCE_SECRET", "fixture shared hosted signing key long enough");
  const first = await persistChatSessionToConvex({
    chatSessionId: "chat", modelId: "model", modelSource: "mcpjam", origin: "playground",
    startedAt: 1, projectId: "project", authorizationFailure: { status: 503 },
    retryOwner: { subject: "actor", projectId: "project" },
    turnTrace: { turnId: "turn" } as never,
    sessionMessages: [{ role: "assistant", content: "Completed operation, never repeat it" }],
  });
  expect(first).toMatchObject({ outcome: "failed", retryHandle: expect.stringMatching(/^mjpr1\./) });
  expect(bodies).toEqual([]);
  if (first.outcome !== "failed" || !first.retryHandle) throw new Error("Missing retry ticket");
  const payload = { retryHandle: first.retryHandle, projectId: "project", chatSessionId: "chat", turnId: "turn" };
  const send = (actor: string) => app.request("/api/web/chat-persistence", { method: "POST", headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
  expect((await send("other-actor")).status).toBe(404);
  mocks.membership = false;
  expect((await send("actor")).status).toBe(403);
  expect(bodies).toEqual([]);
  mocks.membership = true;
  const result = await send("actor");
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ outcome: "saved", version: 2 });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("Completed operation, never repeat it");
});

it("returns a terminal receipt without ingest when the stopped request skipped its save", async () => {
  const owner = { subject: "actor", projectId: "project", chatSessionId: "chat", turnId: "stopped-before-dispatch" };
  const request = (actor: string) => app.request("/api/web/chat-persistence", {
    method: "POST",
    headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" },
    body: JSON.stringify({ projectId: owner.projectId, chatSessionId: owner.chatSessionId, turnId: owner.turnId }),
  });
  expect((await request(owner.subject)).status).toBe(202);
  await completedTurnPersistence.rememberInterrupted(owner, { outcome: "skipped" });

  const response = await request(owner.subject);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ outcome: "skipped", chatSessionId: owner.chatSessionId, turnId: owner.turnId });
  expect((await request("other")).status).toBe(202);
  expect(bodies).toHaveLength(0);
});

it.each(["none", "before commit", "after commit"] as const)(
  "recovers a hosted stop on a different replica with lost settlement acknowledgment: %s",
  async (lostSettlement) => {
    mocks.hosted = true;
    vi.stubEnv("HISTORY_PROVENANCE_SECRET", "a-hosted-history-secret-for-cross-replica-retry-tests");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "a-hosted-service-token-for-retry-tests");
    const sharedReceipts = new Map<string, object>();
    let loseRegistration = true;
    let loseSettlement = lostSettlement !== "none";
    const fetchService = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/internal/v1/interrupted-chat-save")) {
        expect(new Headers(init?.headers).get("x-inspector-service-token")).toBe("a-hosted-service-token-for-retry-tests");
        const body = JSON.parse(String(init?.body));
        const key = JSON.stringify(body.owner);
        if (body.operation === "write") {
          if (body.receipt.outcome === "failed" && loseRegistration)
            return new Response(null, { status: 503 });
          if (body.receipt.outcome === "saved" && loseSettlement) {
            loseSettlement = false;
            if (lostSettlement === "after commit") sharedReceipts.set(key, body.receipt);
            throw new TypeError("response lost");
          }
          sharedReceipts.set(key, body.receipt);
        }
        return body.operation === "read" && sharedReceipts.has(key)
          ? Response.json(sharedReceipts.get(key))
          : new Response(null, { status: 204 });
      }
      if (String(input).endsWith("/web/authorize-project")) {
        return mocks.membership
          ? Response.json({ chatEnvironments: true })
          : Response.json({ error: "No access" }, { status: 403 });
      }
      expect(input).toBe("https://convex.test/ingest-chat");
      bodies.push(String(init?.body));
      return Response.json({ version: 2 });
    });
    vi.stubGlobal("fetch", fetchService);
    const scope = { projectId: "project", chatSessionId: "chat", turnId: "hosted-cross-replica" };
    const owner = { subject: "actor", ...scope };
    const origin = new CompletedTurnPersistence();
    const retryHandle = origin.register(owner, '{"scrubbed":"turn body"}', scope.chatSessionId, scope.turnId, true);
    expect(retryHandle).toBeDefined();
    const initialReceipt = { outcome: "failed", failureKind: "http_error", status: 401, retryHandle } as const;
    expect(await origin.rememberInterrupted(owner, initialReceipt)).toBe(false);
    const recover = (actor: string, handle?: string) => app.request("/api/web/chat-persistence", {
      method: "POST",
      headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" },
      body: JSON.stringify({ ...scope, retryHandle: handle }),
    });
    expect((await recover(owner.subject)).status).toBe(202);
    expect((await recover(owner.subject, retryHandle)).status).toBe(202);
    expect(bodies).toHaveLength(0);
    loseRegistration = false;
    expect(await origin.findInterrupted(owner)).toMatchObject(initialReceipt);
    const other = await recover("another-actor");
    expect(other.status, await other.text()).toBe(202);
    mocks.membership = false;
    fetchService.mockClear();
    expect((await recover(owner.subject)).status).toBe(403);
    expect(fetchService).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(0);
    mocks.membership = true;
    const attempt = await recover(owner.subject);
    if (lostSettlement !== "none") {
      expect(attempt.status).toBe(202);
      expect(await attempt.json()).toEqual({ pending: true });
    }
    const result = lostSettlement === "none" ? attempt : await recover(owner.subject);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ outcome: "saved", version: 2 });
    expect(await (await recover(owner.subject)).json()).toMatchObject({ outcome: "saved" });
    expect(bodies).toEqual(['{"scrubbed":"turn body"}']);
  },
);

it("returns the explicit save receipt on concurrent and later stopped-turn lookups without reingesting", async () => {
  const scope = { projectId: "project", chatSessionId: "chat", turnId: "stopped-explicit-save" };
  const owner = { ...scope, subject: "actor" };
  const retryHandle = completedTurnPersistence.register(owner, "{}", scope.chatSessionId, scope.turnId);
  expect(retryHandle).toBeDefined();
  await completedTurnPersistence.rememberInterrupted(owner, {
    outcome: "failed", failureKind: "http_error", retryHandle,
  });
  const request = (body: typeof scope & { retryHandle?: string }, actor = owner.subject) =>
    app.request("/api/web/chat-persistence", {
      method: "POST",
      headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const lookup = completedTurnPersistence.findInterrupted.bind(completedTurnPersistence);
  const saveWhileReading = vi.spyOn(completedTurnPersistence, "findInterrupted")
    .mockImplementationOnce(async (id) => {
      const staleReceipt = await lookup(id);
      const fromRetry = await request({ ...scope, retryHandle });
      expect(fromRetry.status).toBe(200);
      expect(await fromRetry.json()).toMatchObject({ outcome: "saved", version: 2 });
      return staleReceipt;
    });
  const concurrent = await request(scope);
  saveWhileReading.mockRestore();
  expect(concurrent.status).toBe(200);
  const receipt = await concurrent.json();
  expect(receipt).toMatchObject({ outcome: "saved", version: 2 });
  const fromLookup = await request(scope);
  expect(fromLookup.status).toBe(200);
  expect(await fromLookup.json()).toEqual(receipt);
  expect((await request(scope, "other")).status).toBe(202);
  expect(bodies).toHaveLength(1);
});

it("recovers an interrupted local write with fresh browser auth and the request ID after its response was cancelled", async () => {
  const identity = { projectId: "project", chatSessionId: "chat", turnId: "stopped-local" };
  const request = (actor: string, scope = identity) => app.request("/api/web/chat-persistence", {
    method: "POST", headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" },
    body: JSON.stringify(scope),
  });
  expect((await request("actor")).status).toBe(202);
  const outcome = await persistChatSessionToConvex({
    ...identity, modelId: "model", modelSource: "mcpjam", origin: "playground", startedAt: 1,
    authHeader: "Bearer expired", retryOwner: { subject: "actor", projectId: identity.projectId },
    turnTrace: { turnId: identity.turnId, finishReason: "interrupted", spans: [], modelId: "model", promptIndex: 0, startedAt: 1, endedAt: 2 },
    sessionMessages: [{ role: "user", content: "write a note" }],
  });
  expect(outcome.outcome).toBe("failed");
  expect((await request("other")).status).toBe(202);
  expect((await request("actor", { ...identity, turnId: "another-request" })).status).toBe(202);
  mocks.membership = false;
  expect((await request("actor")).status).toBe(403);
  mocks.membership = true;
  const { recover } = createStoppedTurnRecovery(async (_url, init) => {
    expect(JSON.parse(String(init?.body))).toEqual(identity);
    return request("actor");
  }, { open: () => undefined, failed: vi.fn() });
  const [retry] = await recover({ ...identity, subject: "actor" }, identity.turnId);
  expect(retry).toMatchObject({ outcome: "saved", version: 2 });
  expect(await (await request("actor")).json()).toMatchObject({ outcome: "saved", version: 2 });
  expect(new Set(bodies).size).toBe(1);
  expect(bodies).toHaveLength(4);
});

it("reauthorizes a hosted interrupted ingest and saves the same bytes after disconnect", async () => {
  mocks.hosted = true;
  const refresh = vi.fn(async () => "Bearer fresh-actor");
  const saved = await persistChatSessionToConvex({
    chatSessionId: "chat", modelId: "model", modelSource: "mcpjam", origin: "playground", startedAt: 1,
    projectId: "project", authHeader: "Bearer expired", retryOwner: { subject: "actor", projectId: "project" },
    refreshInterruptedAuthorization: refresh,
    turnTrace: { turnId: "stopped-hosted", finishReason: "interrupted", spans: [], modelId: "model", promptIndex: 0, startedAt: 1, endedAt: 2 },
    sessionMessages: [{ role: "user", content: "write a note" }],
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(saved).toEqual({ outcome: "saved", version: 2 });
  expect(new Set(bodies).size).toBe(1);
  expect(bodies).toHaveLength(4);
});

it("recovers a hosted Stop by its request ID after the save authorization refresh fails", async () => {
  mocks.hosted = true;
  vi.stubEnv("HISTORY_PROVENANCE_SECRET", "fixture shared hosted signing key long enough");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture shared Inspector service token");
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  const receipts = new Map<string, unknown>();
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (!String(input).endsWith("/internal/v1/interrupted-chat-save"))
      return originalFetch(input, init);
    const body = JSON.parse(String(init?.body));
    const key = JSON.stringify(body.owner);
    if (body.operation === "write") receipts.set(key, body.receipt);
    if (body.operation === "read" && receipts.has(key))
      return Response.json(receipts.get(key));
    return new Response(null, { status: 204 });
  });
  const scope = { projectId: "project", chatSessionId: "chat", turnId: "stopped-hosted-refresh-failed" };
  const refreshInterruptedAuthorization = vi.fn(async () => {
    throw new Error("Refresh unavailable");
  });
  const outcome = await persistChatSessionToConvex({
    ...scope, modelId: "model", modelSource: "mcpjam", origin: "playground", startedAt: 1,
    authorizationFailure: { status: 401 }, retryOwner: { subject: "actor", projectId: scope.projectId },
    refreshInterruptedAuthorization,
    turnTrace: { turnId: scope.turnId, finishReason: "interrupted", spans: [], modelId: "model", promptIndex: 0, startedAt: 1, endedAt: 2 },
    sessionMessages: [{ role: "user", content: "write a note" }],
  });
  expect(refreshInterruptedAuthorization).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({ outcome: "failed", status: 401, retryHandle: expect.any(String) });
  const request = (actor: string) => app.request("/api/web/chat-persistence", {
    method: "POST", headers: { authorization: `Bearer fresh-${actor}`, "content-type": "application/json" },
    body: JSON.stringify(scope),
  });
  expect((await request("other")).status).toBe(202);
  mocks.membership = false;
  expect((await request("actor")).status).toBe(403);
  mocks.membership = true;
  expect(bodies).toHaveLength(0);
  const expected = { outcome: "saved", version: 2, chatSessionId: scope.chatSessionId, turnId: scope.turnId };
  expect(await (await request("actor")).json()).toEqual(expected);
  expect(await (await request("actor")).json()).toEqual(expected);
  expect(bodies).toHaveLength(1);
});

it.each([
  { initialStatus: 401, status: 409, reply: { error: "VERSION_CONFLICT", currentVersion: 4 },
    expected: { outcome: "conflict", currentVersion: 4 } },
  { initialStatus: 503, status: 409, reply: { error: "VERSION_CONFLICT", currentVersion: 4 },
    expected: { outcome: "conflict", currentVersion: 4, commitDisposition: "unknown" } },
  { initialStatus: 200, status: 409, reply: { error: "VERSION_CONFLICT", currentVersion: 4 },
    expected: { outcome: "conflict", currentVersion: 4, commitDisposition: "committed" } },
  { initialStatus: 503, status: 403, reply: { error: "Denied" },
    expected: { outcome: "failed", failureKind: "http_error", status: 403, commitDisposition: "unknown" } },
  { initialStatus: 503, status: 200, reply: { skipped: true, version: 4 },
    expected: { outcome: "skipped", version: 4, commitDisposition: "unknown" } },
])("returns the authenticated $status after $initialStatus without a retry ticket", async ({
  initialStatus, status, reply, expected,
}) => {
  vi.useFakeTimers();
  mocks.hosted = true;
  vi.stubEnv("HISTORY_PROVENANCE_SECRET", "fixture shared hosted signing key long enough");
  const authHeaders: Array<string | null> = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: string, init: RequestInit) => {
    const authorization = new Headers(init.headers).get("authorization");
    authHeaders.push(authorization);
    bodies.push(String(init.body));
    return authorization === "Bearer fresh-actor"
      ? Response.json(reply, { status })
      : Response.json(initialStatus === 200 ? { version: 3 } : { error: "Unavailable with original authority" }, { status: initialStatus });
  }));

  const pending = persistChatSessionToConvex({
    chatSessionId: "chat", modelId: "model", modelSource: "mcpjam", origin: "playground", startedAt: 1,
    projectId: "project", authHeader: "Bearer expired", retryOwner: { subject: "actor", projectId: "project" },
    refreshInterruptedAuthorization: async () => "Bearer fresh-actor",
    requireTraceReceipt: initialStatus === 200,
    turnTrace: { turnId: "stopped-hosted", finishReason: "interrupted", spans: [], modelId: "model", promptIndex: 0, startedAt: 1, endedAt: 2 },
    sessionMessages: [{ role: "user", content: "write a note" }],
  });
  await vi.advanceTimersByTimeAsync(2_000);
  const outcome = await pending;
  expect(outcome).toEqual(expected);
  expect(authHeaders).toEqual([
    ...Array(initialStatus === 401 ? 1 : 3).fill("Bearer expired"),
    "Bearer fresh-actor",
  ]);
  expect(new Set(bodies).size).toBe(1);

  const markUnknown = vi.fn(async () => {});
  await markRetainedTurnUnknownAfterPersistFailure(outcome, markUnknown, vi.fn());
  expect(markUnknown).toHaveBeenCalledOnce();
});
