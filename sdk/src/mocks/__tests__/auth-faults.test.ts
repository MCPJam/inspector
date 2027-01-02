import { describe, expect, it } from "vitest";
import {
  activeMockAuthUrls,
  authorizationServerMetadata,
  decideMockAuth,
  MOCK_AUTH_FAULTS,
  MOCK_AUTH_FAULT_IDS,
  MOCK_AUTH_META_KEY,
  mockAuthFaultDelayMs,
  mockAuthResponse,
  mockAuthUrls,
  mockResourceMetadataAt,
  protectedResourceMetadata,
  readMockAuth,
} from "../index.js";
import type {
  MockAuth,
  MockAuthCaller,
  MockAuthDecision,
  MockAuthFaultId,
} from "../index.js";
import { mockToolCallChallenge } from "../auth/gate.js";
import { withSecuritySchemes } from "../auth/serve.js";
import { ADA, LAZY, ORDERS, RM } from "./auth-fixture.js";
import { useProtocolHarness } from "./protocol-harness.js";

const URLS = mockAuthUrls("https://app.mcpjam.com", "m1");
const VIA_CHALLENGE = `${RM}?via=challenge`;
const TOOLS = { ...LAZY.tools, export_orders: ["orders:write", "profile"] };

const settingsOf = (
  faults: MockAuthFaultId[],
  auth: Partial<MockAuth> = {}
) => {
  const settings = readMockAuth({
    auth: { ...LAZY, tools: TOOLS, ...auth, faults },
  });
  if (!settings) throw new Error("expected sign-in settings");
  return settings;
};
const call = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: {} },
});
/** What a call meets: the gate's answer, then the tool handler's challenge, as `buildMock` serves it. */
const decide = (
  faults: MockAuthFaultId[],
  tool: string,
  caller?: MockAuthCaller,
  auth?: Partial<MockAuth>
): MockAuthDecision => {
  const input = {
    settings: settingsOf(faults, auth),
    caller,
    resourceMetadata: RM,
  };
  const decision = decideMockAuth({ ...input, body: call(tool) });
  const result =
    decision.kind === "pass" ? mockToolCallChallenge(input, tool) : undefined;
  return result ? { kind: "tool-result", result } : decision;
};
const challengeOf = (decision: MockAuthDecision) => {
  if (decision.kind !== "http") throw new Error(`got ${decision.kind}`);
  return decision.challenge;
};
const toolResultOf = (decision: MockAuthDecision) => {
  if (decision.kind !== "tool-result") throw new Error(`got ${decision.kind}`);
  return decision.result;
};
const as = (scopes: string[]): MockAuthCaller => ({ ...ADA, scopes });
const TOOL_RESULT = { challenge: "tool-result" as const };
const SDK_FAULTS = MOCK_AUTH_FAULT_IDS.filter((id) =>
  ["sdk", "both"].includes(MOCK_AUTH_FAULTS[id].layer)
);

describe("SDK-layer sign-in faults", () => {
  it("never let a refused request through, whichever fault is on", () => {
    for (const fault of SDK_FAULTS) {
      for (const auth of [{}, TOOL_RESULT, { ask: "on-connect" as const }]) {
        // Token-less, under-scoped, and Ada's orders:read never reaching orders:write.
        expect(decide([fault], "cancel_order", undefined, auth).kind).not.toBe(
          "pass"
        );
        expect(decide([fault], "export_orders", ADA, auth).kind).not.toBe(
          "pass"
        );
        expect(decide([fault], "cancel_order", ADA, auth).kind).not.toBe(
          "pass"
        );
        expect(decide([fault], "my_orders", ADA, auth)).toEqual({
          kind: "pass",
        });
      }
    }
  });

  it("no-challenge-header: the 401 has no WWW-Authenticate", async () => {
    const challenge = challengeOf(
      decide(["no-challenge-header"], "cancel_order")
    );
    expect(challenge).toEqual({
      status: 401,
      body: {
        error: "invalid_token",
        error_description: "Sign in to call cancel_order, then try again.",
      },
    });
    const response = mockAuthResponse({ kind: "http", challenge });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBeNull();
    // A 403 is not a 401: it keeps its header.
    expect(
      challengeOf(decide(["no-challenge-header"], "cancel_order", ADA))
        .wwwAuthenticate
    ).toContain('error="insufficient_scope"');
  });

  it("bare-challenge: the 401 says only Bearer", () => {
    const challenge = challengeOf(decide(["bare-challenge"], "cancel_order"));
    expect(challenge.status).toBe(401);
    expect(challenge.wwwAuthenticate).toBe("Bearer");
  });

  it("no-scope-in-challenge: the 401 omits scope and keeps the metadata URL", () => {
    const challenge = challengeOf(
      decide(["no-scope-in-challenge"], "cancel_order")
    );
    expect(challenge.status).toBe(401);
    expect(challenge.wwwAuthenticate).toBe(`Bearer resource_metadata="${RM}"`);
  });

  it("metadata-only-in-header: the metadata is served only at the URL the challenge names", () => {
    const settings = settingsOf(["metadata-only-in-header"]);
    const challenge = challengeOf(
      decide(["metadata-only-in-header"], "cancel_order")
    );
    expect(challenge.status).toBe(401);
    expect(challenge.wwwAuthenticate).toBe(
      `Bearer scope="orders:write", resource_metadata="${VIA_CHALLENGE}"`
    );
    expect(mockResourceMetadataAt(settings, URLS, RM)).toBeUndefined();
    expect(mockResourceMetadataAt(settings, URLS, VIA_CHALLENGE)).toMatchObject(
      { resource: URLS.resource }
    );
    // With the fault off, only the well-known URL serves it.
    expect(mockResourceMetadataAt(settingsOf([]), URLS, RM)).toMatchObject({
      resource: URLS.resource,
    });
    expect(
      mockResourceMetadataAt(settingsOf([]), URLS, VIA_CHALLENGE)
    ).toBeUndefined();
  });

  it("no-resource-metadata: no metadata is served, and no challenge points at any", () => {
    const settings = settingsOf(["no-resource-metadata"]);
    expect(mockResourceMetadataAt(settings, URLS, RM)).toBeUndefined();
    expect(
      mockResourceMetadataAt(settings, URLS, VIA_CHALLENGE)
    ).toBeUndefined();
    const challenge = challengeOf(
      decide(["no-resource-metadata"], "cancel_order")
    );
    expect(challenge.status).toBe(401);
    expect(challenge.wwwAuthenticate).toBe('Bearer scope="orders:write"');
    // With no parameter left, the challenge is the bare scheme.
    const bare = challengeOf(
      decide(["no-resource-metadata", "no-scope-in-challenge"], "cancel_order")
    );
    expect(bare.wwwAuthenticate).toBe("Bearer");
  });

  it("wrong-resource-in-metadata: resource is a sibling of the mock's URL, not a prefix", () => {
    const { resource } = protectedResourceMetadata(
      settingsOf(["wrong-resource-in-metadata"]),
      URLS
    );
    expect(resource).toBe(`${URLS.resource}-elsewhere`);
    expect(`${URLS.resource}/`.startsWith(`${String(resource)}/`)).toBe(false);
  });

  it("wrong-issuer-in-metadata: the AS metadata's issuer is not the issuer; the endpoints stay", () => {
    const settings = settingsOf(["wrong-issuer-in-metadata"]);
    expect(authorizationServerMetadata(settings, URLS)).toMatchObject({
      issuer: `${URLS.issuer}-elsewhere`,
      token_endpoint: URLS.token,
    });
    expect(
      protectedResourceMetadata(settings, URLS).authorization_servers
    ).toEqual([URLS.issuer]);
  });

  it("no-pkce-in-metadata: the AS metadata leaves out code_challenge_methods_supported", () => {
    const metadata = authorizationServerMetadata(
      settingsOf(["no-pkce-in-metadata"]),
      URLS
    );
    expect(metadata).not.toHaveProperty("code_challenge_methods_supported");
    expect(authorizationServerMetadata(settingsOf([]), URLS)).toHaveProperty(
      "code_challenge_methods_supported",
      ["S256"]
    );
  });

  it("insufficient-scope-as-401: a scope shortfall gets 401 with insufficient_scope", () => {
    const challenge = challengeOf(
      decide(["insufficient-scope-as-401"], "cancel_order", ADA)
    );
    expect(challenge.status).toBe(401);
    expect(challenge.body.error).toBe("insufficient_scope");
    expect(challenge.wwwAuthenticate).toMatch(
      /^Bearer error="insufficient_scope", .*scope="orders:write orders:read"/
    );
  });

  it("no-scope-in-403: the 403 omits scope", () => {
    const challenge = challengeOf(
      decide(["no-scope-in-403"], "cancel_order", ADA)
    );
    expect(challenge.status).toBe(403);
    expect(challenge.wwwAuthenticate).not.toContain("scope=");
    expect(challenge.wwwAuthenticate).toContain(`resource_metadata="${RM}"`);
  });

  it("one-scope-at-a-time: each retry is challenged for the next missing scope", () => {
    const fault: MockAuthFaultId[] = ["one-scope-at-a-time"];
    expect(
      challengeOf(decide(fault, "export_orders")).wwwAuthenticate
    ).toContain('scope="orders:write"');
    const first = challengeOf(
      decide(fault, "export_orders", as(["orders:read"]))
    );
    expect(first.status).toBe(403);
    expect(first.wwwAuthenticate).toContain('scope="orders:write orders:read"');
    const second = challengeOf(
      decide(fault, "export_orders", as(["orders:read", "orders:write"]))
    );
    expect(second.wwwAuthenticate).toContain(
      'scope="profile orders:read orders:write"'
    );
    expect(
      decide(fault, "export_orders", as(["orders:write", "profile"]))
    ).toEqual({ kind: "pass" });
    // Off, one challenge names every scope the call needs.
    expect(
      challengeOf(decide([], "export_orders", as(["orders:read"])))
        .wwwAuthenticate
    ).toContain('scope="orders:write profile orders:read"');
  });

  it("no-implied-scopes: a scope counts only when granted by name", () => {
    const writer = as(["orders:write"]);
    expect(decide([], "my_orders", writer)).toEqual({ kind: "pass" });
    const challenge = challengeOf(
      decide(["no-implied-scopes"], "my_orders", writer)
    );
    expect(challenge.status).toBe(403);
    expect(challenge.wwwAuthenticate).toContain(
      'scope="orders:read orders:write"'
    );
  });

  it("challenge-as-string: the tool-result challenge is one string", () => {
    const result = toolResultOf(
      decide(["challenge-as-string"], "cancel_order", undefined, TOOL_RESULT)
    );
    expect(result.isError).toBe(true);
    expect(result._meta[MOCK_AUTH_META_KEY]).toBe(
      `Bearer error="insufficient_scope", error_description="Sign in to call cancel_order, then try again.", scope="orders:write", resource_metadata="${RM}"`
    );
  });

  it("no-error-description: the tool-result challenge omits error_description; the text stays", () => {
    const result = toolResultOf(
      decide(["no-error-description"], "cancel_order", undefined, TOOL_RESULT)
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      "Sign in to call cancel_order, then try again."
    );
    expect(result._meta[MOCK_AUTH_META_KEY]).toEqual([
      `Bearer error="insufficient_scope", scope="orders:write", resource_metadata="${RM}"`,
    ]);
  });

  it("authorization-server-moved: the metadata names <issuer>/moved", () => {
    const settings = settingsOf(["authorization-server-moved"]);
    const moved = activeMockAuthUrls(settings, URLS);
    expect(moved).toEqual({
      ...URLS,
      issuer: `${URLS.issuer}/moved`,
      authorizationServerMetadata: `${URLS.authorizationServerMetadata}/moved`,
    });
    expect(
      protectedResourceMetadata(settings, URLS).authorization_servers
    ).toEqual([moved.issuer]);
    expect(authorizationServerMetadata(settings, URLS)).toMatchObject({
      issuer: moved.issuer,
      authorization_endpoint: URLS.authorize,
    });
    expect(activeMockAuthUrls(settingsOf([]), URLS)).toBe(URLS);
  });

  it("slow-token: the token endpoint waits 20 s; nothing else does", () => {
    const slow = settingsOf(["slow-token"]);
    expect(mockAuthFaultDelayMs(slow, "token")).toBe(20_000);
    for (const endpoint of ["register", "authorize", "revoke"] as const) {
      expect(mockAuthFaultDelayMs(slow, endpoint)).toBe(0);
    }
    expect(mockAuthFaultDelayMs(settingsOf([]), "token")).toBe(0);
  });
});

describe("no-tool-schemes", () => {
  const h = useProtocolHarness();

  it("lists tools without securitySchemes, and still refuses a protected call", async () => {
    const definition = {
      ...ORDERS,
      auth: { ...LAZY, faults: ["no-tool-schemes" as const] },
    };
    const { client } = await h.connect(definition, {
      revision: "2025-06-18",
      backed: true,
      build: { auth: { caller: undefined, resourceMetadata: RM } },
    });
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool).not.toHaveProperty("securitySchemes");
      expect(tool._meta ?? {}).not.toHaveProperty("securitySchemes");
    }
    expect(decide(["no-tool-schemes"], "cancel_order").kind).toBe("http");
  });

  it("drops schemes the real server or a saved entry set, and keeps other metadata", () => {
    const scheme = [{ type: "oauth2", scopes: ["orders:read"] }];
    const tool = {
      name: "search",
      inputSchema: { type: "object" as const },
      securitySchemes: scheme,
      _meta: {
        securitySchemes: scheme,
        "openai/outputTemplate": "ui://orders",
      },
    };
    const [listed] = withSecuritySchemes([tool], {
      settings: settingsOf(["no-tool-schemes"]),
    } as Parameters<typeof withSecuritySchemes>[1]);
    expect(listed).not.toHaveProperty("securitySchemes");
    expect(listed._meta).toEqual({ "openai/outputTemplate": "ui://orders" });
    expect(withSecuritySchemes([tool], undefined)).toEqual([tool]);
  });
});
