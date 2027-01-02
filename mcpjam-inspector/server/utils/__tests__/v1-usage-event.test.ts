/**
 * `api_v1_request_completed`: one event per Platform API request, emitted by
 * the request-log middleware. Driven through a real Hono app so the route
 * pattern, the status after `v1OnError`, and a middleware's early refusal are
 * the ones production sees.
 */
import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context, type Next } from "hono";

const captureMock = vi.fn();
const posthogOptions: Array<Record<string, unknown>> = [];

vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function (_key: string, options: Record<string, unknown>) {
    posthogOptions.push(options);
    return { capture: captureMock, shutdown: vi.fn() };
  }),
}));

const hosted = vi.hoisted(() => ({ value: true }));
vi.mock("../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config.js")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return hosted.value;
    },
  };
});

vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock("../logger.js", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    flush: vi.fn(),
    event: vi.fn(),
    systemEvent: vi.fn(),
  },
}));

import { reportSkillsUndelivered } from "../../services/environments/skills-delivered-event.js";
import { requestLogContextMiddleware } from "../../middleware/request-log-context.js";
import { v1Error, v1OnError } from "../../routes/v1/envelope.js";
import { logger } from "../logger.js";
import { resolveSurface } from "../v1-usage-event.js";
import { z } from "zod";
import {
  markChatSendCompleted,
  markChatSendRejected,
  markChatSendSchemaRejected,
  recordChatSendIntent,
  recordUnreadableChatSend,
} from "../chat-send-telemetry.js";
import { readJsonObjectBody } from "../../routes/v1/adapter.js";
import { parseWithSchema } from "../../routes/web/errors.js";
import {
  expectTelemetryFields,
  explainTelemetry,
} from "../../../shared/__tests__/explain-telemetry.js";

enableMockTelemetry();

/** A WorkOS user id in the shape the transport accepts as an actor. */
const WORKER_USER = "user_01J9ZXQ4M8V2N6P3R5T7W9Y1A3";

type Auth = Partial<{
  authMethod: string;
  workosUserId: string;
  workosApiKeyId: string;
  analyticsUserId: string;
  analyticsVerifiedAuthKitSubject: string;
  guestId: string;
  mcpjamOrganizationId: string;
}>;

const strictSend = z
  .strictObject({
    strict: z.literal(true),
    sessionId: z.string().optional(),
    idempotencyKey: z.string(),
    message: z.string().min(1),
    environmentId: z.string().optional(),
    serverIds: z.array(z.string()).optional(),
  })
  .refine((value) => !(value.environmentId && value.serverIds));

function createApp(auth: Auth) {
  const app = new Hono();
  app.use("/api/*", requestLogContextMiddleware);
  const v1 = new Hono();
  v1.use("*", async (c: Context, next: Next) => {
    for (const [key, value] of Object.entries(auth)) {
      c.set(key as never, value as never);
    }
    await next();
  });
  // A middleware that answers first, like a rate limiter.
  v1.use("/limited/*", (c: Context) =>
    v1Error(c, "RATE_LIMITED", "Slow down"),
  );
  // A real mounted route: the allowlist keeps only routes the app serves.
  v1.get("/built-in-tools/:builtInToolId/definitions", (c) =>
    c.json({ ok: true }),
  );
  v1.get("/missing/:id", (c) => v1Error(c, "NOT_FOUND", "No such thing"));
  v1.get("/boom", () => {
    throw new Error("kaboom secret detail");
  });
  v1.get("/limited/:id", (c) => c.json({ ok: true }));
  v1.post("/stream", (c) =>
    c.body("data: hi\n\n", 200, { "content-type": "text/event-stream" }),
  );
  v1.post("/chat-sessions/messages", async (c) => {
    let input: Record<string, unknown>;
    try {
      input = await readJsonObjectBody(c);
    } catch (error) {
      recordUnreadableChatSend(c);
      throw error;
    }
    recordChatSendIntent(c, input);
    if (input.strict) {
      try {
        parseWithSchema(strictSend, input);
      } catch (error) {
        markChatSendSchemaRejected(c, strictSend, input);
        throw error;
      }
    }
    if (input.hostId === "unpinned") {
      markChatSendRejected(c, "host_target_required");
      return v1Error(c, "VALIDATION_ERROR", "Re-send the hostId");
    }
    if (!input.message)
      return v1Error(c, "VALIDATION_ERROR", "Message required");
    if (input.hostId === "needs-input") return c.json({ status: "input" }, 202);
    markChatSendCompleted(c, "b".repeat(32));
    return c.json({ status: "done" });
  });
  v1.onError((e, c) => v1OnError(e, c));
  app.route("/api/v1", v1);
  app.get("/api/web/other", (c) => c.json({ ok: true }));
  return app;
}

function captured(): Record<string, any> {
  expect(captureMock).toHaveBeenCalledTimes(1);
  return captureMock.mock.calls[0][0];
}

describe("api_v1_request_completed", () => {
  beforeEach(() => {
    captureMock.mockClear();
    hosted.value = true;
    delete process.env.DO_NOT_TRACK;
    delete process.env.VITE_DISABLE_POSTHOG_LOCAL;
  });

  it("scopes personless skill analytics to the originating request", async () => {
    // Exercise the real reporter with the PostHog transport mocked above.
    vi.stubEnv("VITEST", "");
    try {
      const app = new Hono();
      app.use("/api/*", requestLogContextMiddleware);
      app.get("/api/v1/skills", async (c) => {
        await Promise.resolve();
        reportSkillsUndelivered("api", c.req.query("two") ? 2 : 1);
        return c.json({ ok: true });
      });
      const path = "/api/v1/skills";
      const responses = await Promise.all([
        app.request(path, { headers: { DNT: "1" } }),
        app.request(path + "?two=1"),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(captured()).toMatchObject({
        event: "skills_delivered",
        properties: { failed_count: 2, $process_person_profile: false },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("honors each caller's privacy headers without silencing another request", async () => {
    const { saw } = await checkProperty(
      async (draw) => {
        captureMock.mockClear();
        vi.mocked(logger.event).mockClear();
        const [path, method, status] = draw.pick([
          ["/api/v1/built-in-tools/p/definitions", "GET", 200],
          ["/api/v1/limited/p", "GET", 429],
          ["/api/v1/stream", "POST", 200],
        ] as const);
        const [dnt, gpc, optedOut] = draw.pick([
          ["1", "", true],
          ["", "1", true],
          ["0", "0, 1", true],
          [" 0, TrUe", "0", true],
          ["0", "YES", true],
          ["0", "0", false],
          ["10", "unrelated", false],
          ["", "", false],
        ] as const);
        const headers = new Headers();
        if (dnt) headers.set("DNT", dnt);
        if (gpc) headers.set("Sec-GPC", gpc);
        const control = createApp({ authMethod: "guest", guestId: "guest_control" });
        const worker = createApp({
          authMethod: "unverified_passthrough",
          analyticsUserId: WORKER_USER,
        });
        const responses = await Promise.all([
          worker.request(path, { method, headers }),
          control.request(path, { method }),
        ]);
        await Promise.all(responses.map((response) => response.text()));
        expect(responses.map((response) => response.status)).toEqual([status, status]);
        const terminal = path.endsWith("/stream")
          ? "http.stream.closed"
          : "http.request.completed";
        const outcomes = vi.mocked(logger.event).mock.calls
          .filter(([event]) => event === terminal);
        expect(outcomes).toHaveLength(2);
        expect(new Set(outcomes.map(([, ctx]) => ctx.requestId)).size).toBe(2);
        const actors = captureMock.mock.calls.map(([event]) => event.distinctId).sort();
        draw.saw(optedOut ? "suppressed" : "eligible");
        expect(actors).toEqual(
          optedOut ? ["guest_control"] : ["guest_control", WORKER_USER],
        );
      },
      { everyCase: true, maxCases: 24, maxMs: 500 },
    );
    expect(saw).toEqual({ suppressed: 15, eligible: 9 });
  });

  it("records a worker call by the token's user, with the declared client", async () => {
    const app = createApp({
      authMethod: "unverified_passthrough",
      analyticsUserId: WORKER_USER,
      analyticsVerifiedAuthKitSubject: WORKER_USER,
    });
    const res = await app.request("/api/v1/built-in-tools/p_123/definitions?secret=1", {
      headers: {
        "user-agent": "mcpjam-mcp-worker/0.2.0 mcpjam-sdk/1.0.0",
        "x-mcpjam-client": JSON.stringify({
          kind: "mcp",
          client: "claude-code",
          version: "2.1.0",
        }),
      },
    });
    expect(res.status).toBe(200);

    const event = captured();
    expect(event.event).toBe("api_v1_request_completed");
    expect(event.distinctId).toBe(WORKER_USER);
    expect(event.properties).toMatchObject({
      method: "GET",
      operation: "GET /api/v1/built-in-tools/:builtInToolId/definitions",
      http_status: 200,
      outcome: "ok",
      streamed: false,
      auth_method: "unverified_passthrough",
      authkit_user_verified: true,
      surface: "mcp",
      mcp_client: "claude-code",
      is_guest: false,
      deployment: "hosted",
    });
    expect(event.properties.duration_ms).toEqual(expect.any(Number));
    // No path values, query strings or raw user agent.
    expect(JSON.stringify(event.properties)).not.toMatch(
      /p_123|secret|mcpjam-mcp-worker/,
    );

    // And every field survives the transport's allowlist.
    expectTelemetryFields(
      {
        analytics: event.event,
        actorId: event.distinctId,
        properties: event.properties,
      },
      [
        "method",
        "operation",
        "http_status",
        "outcome",
        "duration_ms",
        "streamed",
        "auth_method",
        "authkit_user_verified",
        "surface",
        "mcp_client",
        "is_guest",
      ],
    );
  });

  it.each([
    ["cli", "8.0.1", "mcpjam-sdk/12.3.0", "8.0.1"],
    ["github_action", "7.4.1", "mcpjam-sdk/12.3.0", "7.4.1"],
    [undefined, undefined, "Private Tool mcpjam-sdk/12.3.0", "12.3.0"],
    ["cli", "8.0.1-private", "mcpjam-sdk/12.3.0", undefined],
    [undefined, undefined, "mcpjam-sdk/12.3.0-private", undefined],
    ["mcp", "2.0.0", "mcpjam-sdk/12.3.0", undefined],
  ] as const)(
    "reports only the bounded version for surface %s with declared release %s",
    async (kind, clientVersion, userAgent, want) => {
      const app = createApp({
        authMethod: "authkit_jwt",
        workosUserId: WORKER_USER,
        analyticsVerifiedAuthKitSubject: WORKER_USER,
      });
      await app.request("/api/v1/built-in-tools/project/definitions", {
        headers: {
          "user-agent": userAgent,
          "x-mcpjam-client": JSON.stringify({ kind, version: clientVersion }),
        },
      });
      const { event, distinctId, properties } = captured();
      expect(properties.client_version).toBe(want);
      expect(properties.authkit_user_verified).toBe(true);
      expect(JSON.stringify(properties)).not.toMatch(/Private Tool|-private/);
      const { forwarded } = explainTelemetry({ analytics: event, actorId: distinctId, properties });
      expect(forwarded.client_version).toBe(want);
    },
  );

  it.each([
    { method: "workos_api_key", path: "/built-in-tools/project/definitions" },
    { method: "workos_agent", path: "/built-in-tools/project/definitions" },
    { method: "unverified_passthrough", path: "/built-in-tools/project/definitions" },
    { method: "unverified_passthrough", path: "/missing/inaccessible", subject: WORKER_USER },
  ])("leaves $method on $path outside verified AuthKit attribution", async ({
    method, path, subject,
  }) => {
    await createApp({
      authMethod: method,
      analyticsUserId: WORKER_USER,
      analyticsVerifiedAuthKitSubject: subject,
    }).request(`/api/v1${path}`, {
      headers: { "user-agent": "mcpjam-sdk/12.3.0" },
    });
    const { event, distinctId, properties } = captured();
    expect(properties).not.toHaveProperty("authkit_user_verified");
    const { forwarded } = explainTelemetry({
      analytics: event,
      actorId: distinctId,
      properties: { ...properties, authkit_user_verified: true },
    });
    if (method !== "unverified_passthrough" || subject) {
      expect(forwarded).not.toHaveProperty("authkit_user_verified");
    }
  });

  it.each([
    ["/missing/inaccessible", 404],
    ["/boom", 500],
  ])("attributes an authenticated failure through capture and transport on %s", async (path, status) => {
    const response = await createApp({
      authMethod: "authkit_jwt",
      workosUserId: WORKER_USER,
      analyticsVerifiedAuthKitSubject: WORKER_USER,
    }).request(`/api/v1${path}`, {
      headers: { "user-agent": "mcpjam-sdk/12.3.0" },
    });
    expect(response.status).toBe(status);
    const { event, distinctId, properties } = captured();
    expect(properties.authkit_user_verified).toBe(true);
    const { forwarded } = explainTelemetry({
      analytics: event,
      actorId: distinctId,
      properties,
    });
    expect(forwarded.authkit_user_verified).toBe(true);
  });

  it("names an unrecognized agent other, never its own text", async () => {
    const app = createApp({ authMethod: "workos_api_key", workosUserId: WORKER_USER });
    await app.request("/api/v1/built-in-tools/p/definitions", {
      headers: {
        "x-mcpjam-client": JSON.stringify({ kind: "mcp", client: "Acme Bot" }),
      },
    });
    expect(captured().properties.mcp_client).toBe("other");
  });

  it("records the error code of a declared failure", async () => {
    const app = createApp({ authMethod: "workos_api_key", workosUserId: "user_1" });
    const res = await app.request("/api/v1/missing/x");
    expect(res.status).toBe(404);
    expect(captured().properties).toMatchObject({
      operation: "GET /api/v1/missing/:id",
      http_status: 404,
      outcome: "client_error",
      error_code: "NOT_FOUND",
      surface: "api",
    });
  });

  it("records a thrown error as the status the caller got, without its message", async () => {
    const app = createApp({ authMethod: "workos_api_key", workosUserId: "user_1" });
    const res = await app.request("/api/v1/boom");
    expect(res.status).toBe(500);
    const event = captured();
    expect(event.properties).toMatchObject({
      http_status: 500,
      outcome: "server_error",
    });
    expect(JSON.stringify(event.properties)).not.toContain("kaboom");
  });

  it("names the route a middleware refusal was aimed at", async () => {
    const app = createApp({ authMethod: "workos_api_key", workosUserId: "user_1" });
    const res = await app.request("/api/v1/limited/abc");
    expect(res.status).toBe(429);
    expect(captured().properties).toMatchObject({
      operation: "GET /api/v1/limited/:id",
      error_code: "RATE_LIMITED",
    });
  });

  it("records a stream when it opens", async () => {
    const app = createApp({ authMethod: "authkit_jwt", workosUserId: "user_1" });
    const res = await app.request("/api/v1/stream", { method: "POST" });
    await res.text();
    expect(captured().properties).toMatchObject({
      operation: "POST /api/v1/stream",
      streamed: true,
    });
  });

  it("records guests by guest id", async () => {
    const app = createApp({ authMethod: "guest", guestId: "guest_9" });
    await app.request("/api/v1/built-in-tools/p/definitions");
    const event = captured();
    expect(event.distinctId).toBe("guest_9");
    expect(event.properties.is_guest).toBe(true);
  });

  it("carries the organization an API key is bound to", async () => {
    const app = createApp({
      authMethod: "workos_api_key",
      workosUserId: "user_1",
      mcpjamOrganizationId: "org_1",
    });
    await app.request("/api/v1/built-in-tools/p/definitions");
    expect(captured().properties.organization_id).toBe("org_1");
  });

  it("drops a request with no identity", async () => {
    await createApp({}).request("/api/v1/built-in-tools/p/definitions");
    expect(captureMock).not.toHaveBeenCalled();
  });

  it("sends nothing from a self-hosted server", async () => {
    hosted.value = false;
    await createApp({ workosUserId: "user_1" }).request("/api/v1/built-in-tools/p/definitions");
    expect(captureMock).not.toHaveBeenCalled();
  });

  it("ignores routes outside /api/v1", async () => {
    await createApp({ workosUserId: "user_1" }).request("/api/web/other");
    expect(captureMock).not.toHaveBeenCalled();
  });

  it("uses a batching PostHog client", async () => {
    await createApp({ workosUserId: "user_1" }).request("/api/v1/built-in-tools/p/definitions");
    expect(posthogOptions.at(-1)).toMatchObject({ flushAt: 20 });
  });
});

describe("chat-send impact telemetry", () => {
  const org = "a".repeat(32);
  const sessionId = "b".repeat(32);
  const idempotencyKey = "caller-content-in-key";
  const auth = {
    authMethod: "workos_api_key",
    workosUserId: WORKER_USER,
    workosApiKeyId: "synthetic-key-id",
    mcpjamOrganizationId: org,
  };

  beforeEach(() => {
    hosted.value = true;
    vi.stubEnv("CHAT_SEND_TELEMETRY_SECRET", "synthetic-test-secret-for-chat");
  });

  afterEach(() => vi.unstubAllEnvs());

  async function send(input: Record<string, unknown>, caller: Auth = auth) {
    captureMock.mockClear();
    const response = await createApp(caller).request(
      "/api/v1/chat-sessions/messages",
      { method: "POST", body: JSON.stringify(input) },
    );
    const event = captured();
    const sample = {
      analytics: event.event,
      actorId: event.distinctId,
      properties: event.properties,
    };
    return { response, sample, props: explainTelemetry(sample).forwarded };
  }

  it("ties a rejection and a completed response to the same intent, not to pending input", async () => {
    const input = { sessionId, idempotencyKey };
    const rejected = await send(input);
    const pending = await send({
      ...input,
      message: "caller-private-message",
      hostId: "needs-input",
    });
    const completed = await send({
      ...input,
      idempotencyKey: ` ${idempotencyKey} `,
      message: "caller-private-message",
    });
    expect(rejected.response.status).toBe(400);
    expect(rejected.props).toMatchObject({
      chat_turn_phase: "continuation",
      chat_session_ref: expect.stringMatching(/^cs1_[a-f0-9]{64}$/),
      chat_turn_ref: expect.stringMatching(/^ct1_[a-f0-9]{64}$/),
      chat_observed_at_ms: expect.any(Number),
    });
    expect(completed.props).toMatchObject({
      chat_session_ref: rejected.props.chat_session_ref,
      chat_turn_ref: rejected.props.chat_turn_ref,
      chat_turn_completed: true,
    });
    expect(pending.props.chat_turn_ref).toBe(rejected.props.chat_turn_ref);
    expect(pending.props).not.toHaveProperty("chat_turn_completed");
    expect(rejected.props).not.toHaveProperty("chat_turn_completed");
    expect(JSON.stringify(completed.sample.properties)).not.toMatch(
      new RegExp(`${sessionId}|${idempotencyKey}|caller-private-message|synthetic-key-id`),
    );
  });

  it("scopes session references to the organization and turn references to the key and resource", async () => {
    const input = { sessionId, idempotencyKey };
    const { props: base } = await send(input);
    const { props: otherOrg } = await send(input, {
      ...auth,
      mcpjamOrganizationId: "c".repeat(32),
    });
    const { props: otherKey } = await send(input, {
      ...auth,
      workosApiKeyId: "other-key",
    });
    const { props: first } = await send({ projectId: sessionId, idempotencyKey });
    expect(otherOrg.chat_session_ref).not.toBe(base.chat_session_ref);
    expect(otherKey.chat_session_ref).toBe(base.chat_session_ref);
    expect(otherOrg.chat_turn_ref).not.toBe(base.chat_turn_ref);
    expect(otherKey.chat_turn_ref).not.toBe(base.chat_turn_ref);
    expect(first.chat_turn_phase).toBe("first");
    expect(first.chat_turn_ref).toEqual(expect.stringMatching(/^ct1_[a-f0-9]{64}$/));
    expect(first.chat_turn_ref).not.toBe(base.chat_turn_ref);
    expect(first).not.toHaveProperty("chat_session_ref");

    const { props: savedFirst } = await send({
      projectId: sessionId,
      idempotencyKey,
      message: "first turn",
    });
    expect(savedFirst).toMatchObject({
      chat_turn_ref: first.chat_turn_ref,
      chat_session_ref: base.chat_session_ref,
      chat_turn_completed: true,
    });
  });

  it("does not correlate missing secrets, invalid keys or unverified callers", async () => {
    vi.stubEnv("CHAT_SEND_TELEMETRY_SECRET", "");
    const noSecret = await send({ sessionId, idempotencyKey });
    expect(noSecret.props.chat_turn_phase).toBe("continuation");
    expect(noSecret.props).not.toHaveProperty("chat_turn_ref");
    expect(noSecret.props).not.toHaveProperty("chat_session_ref");

    vi.stubEnv("CHAT_SEND_TELEMETRY_SECRET", "synthetic-test-secret-for-chat");
    const noKey = await send({ sessionId, idempotencyKey: " " });
    expect(noKey.props).not.toHaveProperty("chat_turn_ref");
    expect(noKey.props).toHaveProperty("chat_session_ref");
    const unverified = await send(
      { sessionId, idempotencyKey },
      { ...auth, authMethod: "authkit_jwt" },
    );
    expect(unverified.props).not.toHaveProperty("chat_turn_phase");
    expect(unverified.props).not.toHaveProperty("chat_turn_ref");
    const invalidSession = await send({ sessionId: "invalid-id", idempotencyKey });
    expect(invalidSession.props).not.toHaveProperty("chat_session_ref");
    expect(invalidSession.props).not.toHaveProperty("chat_turn_ref");
  });

  it("names the refused rule without the caller's text", async () => {
    const strict = { strict: true, sessionId, idempotencyKey };
    const field = await send({ ...strict, message: "" });
    expect(field.response.status).toBe(400);
    expect(field.props).toMatchObject({
      chat_turn_phase: "continuation",
      chat_validation_reason: "invalid_field",
      chat_validation_field: "message",
    });

    const unknown = await send({ ...strict, message: "hi", callerPrivateKey: 1 });
    expect(unknown.props.chat_validation_reason).toBe("unknown_field");
    expect(unknown.props).not.toHaveProperty("chat_validation_field");
    expect(JSON.stringify(unknown.sample.properties)).not.toContain("callerPrivateKey");

    const conflict = await send({
      ...strict,
      message: "hi",
      environmentId: "env",
      serverIds: ["srv"],
    });
    expect(conflict.props.chat_validation_reason).toBe("conflicting_fields");

    const rule = await send({ sessionId, idempotencyKey, message: "hi", hostId: "unpinned" });
    expect(rule.props.chat_validation_reason).toBe("host_target_required");

    const completed = await send({ sessionId, idempotencyKey, message: "hi" });
    expect(completed.props).not.toHaveProperty("chat_validation_reason");
  });

  it("counts a body that never parsed, with no phase", async () => {
    captureMock.mockClear();
    const response = await createApp(auth).request(
      "/api/v1/chat-sessions/messages",
      { method: "POST", body: "{caller-private" },
    );
    expect(response.status).toBe(400);
    const event = captured();
    const props = explainTelemetry({
      analytics: event.event,
      actorId: event.distinctId,
      properties: event.properties,
    }).forwarded;
    expect(props.chat_validation_reason).toBe("invalid_body");
    expect(props).not.toHaveProperty("chat_turn_phase");
    expect(JSON.stringify(event.properties)).not.toContain("caller-private");
  });

  it("forwards only known reasons, on refusals, with schema-shaped fields", async () => {
    const { sample } = await send({ sessionId, idempotencyKey, hostId: "unpinned" });
    const forward = (properties: Record<string, unknown>) =>
      explainTelemetry({
        ...sample,
        properties: { ...sample.properties, ...properties },
      }).forwarded;
    expect(forward({ chat_validation_reason: "made_up" })).not.toHaveProperty(
      "chat_validation_reason",
    );
    expect(
      forward({ http_status: 200, chat_validation_reason: "invalid_field" }),
    ).not.toHaveProperty("chat_validation_reason");
    expect(
      forward({
        chat_validation_reason: "invalid_field",
        chat_validation_field: "caller text",
      }),
    ).not.toHaveProperty("chat_validation_field");
  });

  it("drops chat fields on other operations and rejects raw IDs and false completions", async () => {
    const { sample } = await send({ sessionId, idempotencyKey });
    const wrongRoute = explainTelemetry({
      ...sample,
      properties: { ...sample.properties, operation: "POST /api/v1/projects" },
    }).forwarded;
    expect(
      Object.keys(wrongRoute).filter((key) => key.startsWith("chat_")),
    ).toEqual([]);

    const invalid = explainTelemetry({
      ...sample,
      properties: {
        ...sample.properties,
        chat_session_ref: sessionId,
        chat_turn_ref: idempotencyKey,
        chat_turn_completed: true,
      },
    }).forwarded;
    expect(invalid).not.toHaveProperty("chat_session_ref");
    expect(invalid).not.toHaveProperty("chat_turn_ref");
    expect(invalid).not.toHaveProperty("chat_turn_completed");
  });
});

describe("resolveSurface", () => {
  it.each([
    ["mcp", undefined, "mcp"],
    ["cli", undefined, "cli"],
    ["github_action", undefined, "cli"],
    [undefined, "my-app/1 mcpjam-sdk/1.2.0", "sdk"],
    [undefined, "curl/8.0", "api"],
    [undefined, undefined, "api"],
  ])("kind %s, user agent %s → %s", (kind, ua, expected) => {
    expect(resolveSurface(kind, ua)).toBe(expected);
  });
});
