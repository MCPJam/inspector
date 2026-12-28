import { describe, expect, it } from "vitest";
import {
  decideMockAuth,
  MOCK_AUTH_META_KEY,
  mockAuthResponse,
  readMockAuth,
  validateMockDefinition,
} from "../index.js";
import type {
  MockAuth,
  MockAuthCaller,
  MockAuthDecision,
  MockDefinition,
} from "../index.js";
import { mockToolCallChallenge } from "../auth/gate.js";
import { ADA, LAZY, RM } from "./auth-fixture.js";

function settingsOf(auth: MockAuth) {
  const settings = readMockAuth({ auth });
  if (!settings) throw new Error("expected sign-in settings");
  return settings;
}

function decide(
  auth: MockAuth,
  body: unknown,
  caller?: MockAuthCaller,
  definition?: MockDefinition
): MockAuthDecision {
  const settings = settingsOf(auth);
  return decideMockAuth({
    settings,
    body,
    caller,
    resourceMetadata: RM,
    definition,
  });
}
const call = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: {} },
});
const request = (method: string, params: object = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params,
});
const challengeOf = (decision: MockAuthDecision) => {
  if (decision.kind !== "http") throw new Error(`got ${decision.kind}`);
  return decision.challenge;
};

describe("the gate's decisions", () => {
  it("answers a token-less initialize older than 2025-06-18 with the revision error and no challenge, whichever way the mock asks", async () => {
    for (const ask of ["on-connect", "when-needed"] as const) {
      const decision = decide(
        { ...LAZY, ask, tools: {} },
        request("initialize", { protocolVersion: "2025-03-26" })
      );
      expect(decision).toEqual({
        kind: "revision",
        id: 1,
        requested: "2025-03-26",
      });
      if (decision.kind !== "revision") throw new Error("unreachable");
      const response = mockAuthResponse(decision);
      expect(response.status).toBe(400);
      expect(response.headers.get("WWW-Authenticate")).toBeNull();
      const body = (await response.json()) as {
        id: number;
        error: { code: number; message: string; data: object };
      };
      expect(body.id).toBe(1);
      expect(body.error.code).toBe(-32602);
      expect(body.error.message).toContain("2025-06-18 or later");
      expect(body.error.data).toMatchObject({ requested: "2025-03-26" });
    }
    // With a token, the revision is the client's business.
    expect(
      decide(
        LAZY,
        request("initialize", { protocolVersion: "2025-03-26" }),
        ADA
      )
    ).toEqual({ kind: "pass" });
  });

  it("challenges every token-less request to an on-connect mock with the base scopes", async () => {
    const onConnect = { ...LAZY, ask: "on-connect" as const, tools: {} };
    for (const body of [
      request("initialize", { protocolVersion: "2025-06-18" }),
      request("tools/list"),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      undefined,
    ]) {
      const challenge = challengeOf(decide(onConnect, body));
      expect(challenge.status).toBe(401);
      expect(challenge.wwwAuthenticate).toBe(
        `Bearer scope="orders:read", resource_metadata="${RM}"`
      );
    }
    const response = mockAuthResponse(
      decide(onConnect, request("tools/list")) as Extract<
        MockAuthDecision,
        { kind: "http" }
      >
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${RM}"`
    );
    expect(await response.json()).toMatchObject({ error: "invalid_token" });
  });

  it("lets a token-less caller of a when-needed mock initialize, list, ping and call public tools", () => {
    for (const body of [
      request("initialize", { protocolVersion: "2025-11-25" }),
      request("ping"),
      request("server/discover"),
      request("tools/list"),
      request("prompts/list"),
      request("resources/list"),
      request("resources/templates/list"),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      call("list_products"),
    ]) {
      expect(decide(LAZY, body)).toEqual({ kind: "pass" });
    }
  });

  it("opens subscriptions/listen for list changes only: resource subscriptions need the base scopes", () => {
    const lists = request("subscriptions/listen", {
      notifications: { toolsListChanged: true },
    });
    const resources = request("subscriptions/listen", {
      notifications: { resourceSubscriptions: ["orders://recent"] },
    });
    const noScopes = { ...ADA, scopes: [] };
    expect(decide(LAZY, lists)).toEqual({ kind: "pass" });
    expect(decide(LAZY, lists, noScopes)).toEqual({ kind: "pass" });
    expect(decide(LAZY, request("server/discover"), noScopes)).toEqual({
      kind: "pass",
    });
    expect(challengeOf(decide(LAZY, resources))).toMatchObject({
      status: 401,
      wwwAuthenticate: `Bearer scope="orders:read", resource_metadata="${RM}"`,
    });
    expect(challengeOf(decide(LAZY, resources, noScopes)).status).toBe(403);
    expect(
      decide(LAZY, resources, { ...ADA, scopes: ["orders:read"] })
    ).toEqual({ kind: "pass" });
  });

  it("treats a token-less resources/read or prompts/get as needing the base scopes", () => {
    for (const body of [
      request("resources/read", { uri: "orders://recent" }),
      request("prompts/get", { name: "summarize" }),
      request("completion/complete"),
    ]) {
      const challenge = challengeOf(decide(LAZY, body));
      expect(challenge.status).toBe(401);
      expect(challenge.wwwAuthenticate).toContain('scope="orders:read"');
    }
  });

  it("challenges a token-less call to a protected or unlisted tool with the scopes it needs", () => {
    expect(challengeOf(decide(LAZY, call("cancel_order")))).toMatchObject({
      status: 401,
      wwwAuthenticate: `Bearer scope="orders:write", resource_metadata="${RM}"`,
      body: {
        error_description: "Sign in to call cancel_order, then try again.",
      },
    });
    expect(challengeOf(decide(LAZY, call("add"))).wwwAuthenticate).toContain(
      'scope="orders:read"'
    );
  });

  it("challenges a token-less call to a public tool whose answers touch records", () => {
    const definition = {
      tools: {
        list_products: { state: { op: "list" as const, collection: "orders" } },
      },
    };
    expect(
      challengeOf(decide(LAZY, call("list_products"), undefined, definition))
        .status
    ).toBe(401);
  });

  it("answers in a tool result, not over HTTP, when the mock challenges that way", () => {
    const toolResult = { ...LAZY, challenge: "tool-result" as const };
    const settings = settingsOf(toolResult);
    expect(decide(toolResult, call("cancel_order"))).toEqual({ kind: "pass" });
    const result = mockToolCallChallenge(
      { settings, caller: undefined, resourceMetadata: RM },
      "cancel_order"
    );
    expect(result).toMatchObject({ isError: true });
    expect(result?._meta[MOCK_AUTH_META_KEY]).toEqual([
      `Bearer error="insufficient_scope", error_description="Sign in to call cancel_order, then try again.", scope="orders:write", resource_metadata="${RM}"`,
    ]);
    // Only tool calls have a result to carry it.
    expect(challengeOf(decide(toolResult, request("prompts/get"))).status).toBe(
      401
    );
    expect(
      mockToolCallChallenge(
        { settings, caller: undefined, resourceMetadata: RM },
        "list_products"
      )
    ).toBeUndefined();
  });

  it("passes a token whose scopes, expanded by implies, cover the call", () => {
    const writer = { ...ADA, scopes: ["orders:write"] };
    expect(decide(LAZY, call("cancel_order"), writer)).toEqual({
      kind: "pass",
    });
    expect(decide(LAZY, call("my_orders"), writer)).toEqual({ kind: "pass" });
    expect(decide(LAZY, request("resources/read"), writer)).toEqual({
      kind: "pass",
    });
    expect(decide(LAZY, call("list_products"), { ...ADA, scopes: [] })).toEqual(
      { kind: "pass" }
    );
  });

  it("answers a token that lacks scopes with 403 insufficient_scope, naming what the call needs and what was granted", () => {
    const profileOnly = { ...ADA, scopes: ["profile"] };
    const challenge = challengeOf(
      decide(LAZY, call("cancel_order"), profileOnly)
    );
    expect(challenge.status).toBe(403);
    expect(challenge.wwwAuthenticate).toBe(
      `Bearer error="insufficient_scope", error_description="To call cancel_order, your sign-in also needs orders:write. Sign in again and grant it, then try again.", scope="orders:write profile", resource_metadata="${RM}"`
    );
    expect(
      challengeOf(decide(LAZY, request("prompts/get"), profileOnly)).status
    ).toBe(403);
    // A tool-result mock steps up in the result.
    const settings = settingsOf({ ...LAZY, challenge: "tool-result" });
    const result = mockToolCallChallenge(
      { settings, caller: profileOnly, resourceMetadata: RM },
      "cancel_order"
    );
    expect(result?._meta[MOCK_AUTH_META_KEY][0]).toContain(
      'scope="orders:write profile"'
    );
  });

  it("refuses a batch by its first refused message", () => {
    const decision = decide(LAZY, [
      request("tools/list"),
      call("cancel_order"),
      call("add"),
    ]);
    expect(challengeOf(decision).wwwAuthenticate).toContain(
      'scope="orders:write"'
    );
  });
});

describe("{{auth.*}} references", () => {
  const withState = (state: object, auth?: MockAuth) =>
    validateMockDefinition({
      tools: { mine: { state } },
      ...(auth && { auth: { ...auth, tools: {}, anonymousLiveCalls: [] } }),
    });

  it("are accepted in a declaration of a mock with sign-in", () => {
    expect(
      withState(
        {
          op: "list",
          collection: "orders",
          where: { owner: "{{auth.subject}}" },
          result: { email: "{{auth.email}}" },
        },
        LAZY
      )
    ).toMatchObject({ ok: true });
  });

  it("are refused in a saved answer on a mock without sign-in, and for a field the sign-in does not have", () => {
    const withSaved = (text: string, auth?: MockAuth) =>
      validateMockDefinition({
        tools: {
          mine: {
            answer: {
              from: "saved",
              cases: [{ result: { content: [{ type: "text", text }] } }],
            },
          },
        },
        ...(auth && { auth: { ...auth, tools: {}, anonymousLiveCalls: [] } }),
      });
    expect(withSaved("Orders for {{auth.email}}")).toMatchObject({
      ok: false,
      issues: [
        {
          path: "tools.mine.answer.cases.0.result.content[0].text",
          message: expect.stringContaining("asks for no sign-in"),
        },
      ],
    });
    expect(withSaved("Orders for {{auth.phone}}", LAZY)).toMatchObject({
      ok: false,
      issues: [{ message: expect.stringContaining("is not a sign-in field") }],
    });
    expect(withSaved("Orders for {{auth.email}}", LAZY)).toMatchObject({
      ok: true,
    });
  });

  it("are refused on a mock without sign-in, and for a field the sign-in does not have", () => {
    const unsigned = withState({
      op: "get",
      collection: "orders",
      key: "{{auth.subject}}",
    });
    expect(unsigned).toMatchObject({
      ok: false,
      issues: [
        {
          path: "tools.mine.state.key",
          message: expect.stringContaining("asks for no sign-in"),
        },
      ],
    });
    const unknownField = withState(
      { op: "get", collection: "orders", key: "{{auth.phone}}" },
      LAZY
    );
    expect(unknownField).toMatchObject({
      ok: false,
      issues: [{ message: expect.stringContaining("is not a sign-in field") }],
    });
  });
});
