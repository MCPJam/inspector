import { describe, expect, it } from "vitest";
import {
  MOCK_AUTH_FAULTS,
  MOCK_AUTH_FAULT_IDS,
  MOCK_AUTH_META_KEY,
  applyFieldEdit,
  authorizationServerMetadata,
  changeEntries,
  expandMockScopes,
  insufficientScopeChallenge,
  isMockAuthFaultId,
  missingMockScopes,
  mockAuthSettingsKey,
  mockAuthUrls,
  mockScopesNeeded,
  mockToolRule,
  protectedResourceMetadata,
  readMockAuth,
  toolResultChallenge,
  unauthorizedChallenge,
  validateMockDefinition,
  type MockAuth,
  type MockDefinition,
} from "../index.js";

const SCOPES = [
  { name: "orders:read", description: "See your orders" },
  {
    name: "orders:write",
    description: "Cancel your orders",
    implies: ["orders:read"],
  },
];
const LAZY: MockAuth = {
  ask: "when-needed",
  scopes: SCOPES,
  baseScopes: ["orders:read"],
  tools: { list_products: "public", cancel_order: ["orders:write"] },
};
const TOOLS = { list_products: { description: "Products." } };

function settingsOf(auth: object) {
  const settings = readMockAuth({ auth });
  if (!settings) throw new Error("expected sign-in settings");
  return settings;
}

function issuesOf(auth: unknown, extra: object = {}, listedTools?: string[]) {
  const result = validateMockDefinition(
    { tools: TOOLS, ...extra, auth },
    { listedTools: listedTools ?? ["list_products", "cancel_order"] }
  );
  return result.ok ? [] : result.issues;
}
const paths = (auth: unknown, extra?: object, listed?: string[]) =>
  issuesOf(auth, extra, listed).map((issue) => issue.path);

describe("validating auth", () => {
  it("accepts a lazy section that names tools from the definition and the saved listing", () => {
    const result = validateMockDefinition(
      { tools: TOOLS, auth: LAZY },
      { listedTools: ["cancel_order"] }
    );
    expect(result).toEqual({
      ok: true,
      definition: { tools: TOOLS, auth: LAZY },
    });
  });

  it("refuses an unknown field, a bad scope name and a scope count out of range, naming each field", () => {
    expect(paths({ ...LAZY, colour: "red" })).toEqual(["auth"]);
    expect(issuesOf({ ...LAZY, colour: "red" })[0]?.code).toBe("unknown_field");
    expect(
      paths({ scopes: [{ name: "has space", description: "x" }] })
    ).toEqual(["auth.scopes.0.name"]);
    expect(paths({ scopes: [] })).toEqual(["auth.scopes"]);
    expect(issuesOf({ scopes: [] })[0]?.message).toBe(
      "auth.scopes must have at least 1 item."
    );
  });

  it("refuses an undeclared scope, a repeated one and an implies cycle", () => {
    expect(paths({ ...LAZY, baseScopes: ["orders:admin"] })).toEqual([
      "auth.baseScopes.0",
    ]);
    expect(
      paths({ scopes: [...SCOPES, { name: "orders:read", description: "x" }] })
    ).toEqual(["auth.scopes"]);
    const cycle = issuesOf({
      scopes: [
        { name: "a", description: "A", implies: ["b"] },
        { name: "b", description: "B", implies: ["a"] },
      ],
    });
    expect(cycle.map((issue) => issue.message)).toEqual([
      "auth.scopes imply each other in a cycle (a -> b -> a). Remove one of those implies.",
    ]);
  });

  it("refuses a tools key the mock does not list, or a hidden one", () => {
    expect(paths({ ...LAZY, tools: { nope: [] } })).toEqual([
      "auth.tools.nope",
    ]);
    expect(
      paths(
        { ...LAZY, tools: { search: [] } },
        { tools: { search: { hidden: true } } },
        ["search"]
      )
    ).toEqual(["auth.tools.search"]);
  });

  it("accepts an unknown tools key with a note when the saved listing cannot be read", () => {
    const result = validateMockDefinition({
      tools: TOOLS,
      auth: { ...LAZY, tools: { cancel_order: ["orders:write"] } },
    });
    expect(result).toMatchObject({
      ok: true,
      warnings: [{ code: "unchecked", path: "auth.tools.cancel_order" }],
    });
  });

  it("refuses public tools on connect, public tools with records, and live calls on tools that are not public", () => {
    expect(issuesOf({ ...LAZY, ask: "on-connect" })[0]?.message).toContain(
      'Set auth.ask to "when-needed"'
    );
    const records = {
      tools: {
        list_products: { state: { op: "list", collection: "products" } },
      },
    };
    expect(paths(LAZY, records)).toEqual(["auth.tools.list_products"]);
    expect(
      paths({ ...LAZY, anonymousLiveCalls: ["list_products", "cancel_order"] })
    ).toEqual(["auth.anonymousLiveCalls.1"]);
  });

  it("refuses registration with every method off, a repeated client and a bad redirect URI", () => {
    expect(
      paths({
        ...LAZY,
        registration: { dynamic: false, clientIdMetadataDocuments: false },
      })
    ).toEqual(["auth.registration"]);
    const client = { clientId: "acme-qa", redirectUris: ["https://a.test/cb"] };
    expect(
      paths({ ...LAZY, registration: { preregistered: [client, client] } })
    ).toEqual(["auth.registration.preregistered"]);
    const uris = [
      "http://127.0.0.1:3000/cb",
      "http://evil.test/cb",
      "https://a.test/cb#x",
      "/cb",
    ];
    expect(
      paths({
        ...LAZY,
        registration: {
          preregistered: [{ clientId: "c", redirectUris: uris }],
        },
      })
    ).toEqual(
      [1, 2, 3].map(
        (j) => `auth.registration.preregistered.0.redirectUris.${j}`
      )
    );
  });

  it("refuses lifetimes out of range and a refresh token that does not outlast the access token", () => {
    expect(paths({ ...LAZY, tokens: { accessTokenSeconds: 30 } })).toEqual([
      "auth.tokens.accessTokenSeconds",
    ]);
    expect(paths({ ...LAZY, tokens: { refreshTokenDays: 91 } })).toEqual([
      "auth.tokens.refreshTokenDays",
    ]);
    expect(
      paths({
        ...LAZY,
        tokens: { accessTokenSeconds: 86400, refreshTokenDays: 1 },
      })
    ).toEqual(["auth.tokens.refreshTokenDays"]);
    expect(
      paths({
        ...LAZY,
        tokens: {
          accessTokenSeconds: 86400,
          refreshTokenDays: 1,
          refreshTokens: false,
        },
      })
    ).toEqual([]);
  });

  it("refuses an unknown fault, and a fault the settings give no effect, naming the setting", () => {
    expect(paths({ ...LAZY, faults: ["make-it-fail"] })).toEqual([
      "auth.faults.0",
    ]);
    const issues = issuesOf({
      ...LAZY,
      tokens: { refreshTokens: false },
      faults: ["refresh-refused", "challenge-as-string", "no-implied-scopes"],
    });
    expect(issues.map((issue) => issue.message)).toEqual([
      'auth.faults.0 is "refresh-refused", which has no effect without auth.tokens.refreshTokens on. Change that setting, or remove the fault.',
      'auth.faults.1 is "challenge-as-string", which has no effect without auth.challenge "tool-result". Change that setting, or remove the fault.',
    ]);
  });

  it("refuses auth: null, which only a save may send", () => {
    expect(paths(null)).toEqual(["auth"]);
  });
});

describe("reading auth", () => {
  it("has no settings without a section, and fills every default", () => {
    expect(readMockAuth({ tools: {} })).toBeUndefined();
    expect(readMockAuth({ auth: { scopes: [SCOPES[0]] } })).toEqual({
      ask: "on-connect",
      challenge: "http",
      scopes: [{ ...SCOPES[0], implies: [] }],
      baseScopes: [],
      tools: {},
      anonymousLiveCalls: [],
      registration: {
        dynamic: true,
        clientIdMetadataDocuments: true,
        preregistered: [],
      },
      tokens: {
        accessTokenSeconds: 3600,
        refreshTokens: true,
        refreshTokenDays: 30,
      },
      faults: [],
    });
  });

  it("answers the scope questions, expanding implies", () => {
    const settings = settingsOf(LAZY);
    expect(expandMockScopes(settings, ["orders:write"]).sort()).toEqual([
      "orders:read",
      "orders:write",
    ]);
    expect(mockToolRule(settings, "list_products")).toBe("public");
    expect(mockToolRule(settings, "unlisted")).toEqual(["orders:read"]);
    expect(mockScopesNeeded(settings).sort()).toEqual([
      "orders:read",
      "orders:write",
    ]);
    expect(
      missingMockScopes(settings, mockScopesNeeded(settings), ["orders:write"])
    ).toEqual([]);
    expect(
      missingMockScopes(settings, mockScopesNeeded(settings), ["orders:read"])
    ).toEqual(["orders:write"]);
  });

  it("gives a listed tool its own scopes in place of the base scopes, while a run still needs both", () => {
    const settings = settingsOf({
      ...LAZY,
      scopes: [
        SCOPES[0],
        { name: "orders:write", description: "Cancel your orders" },
      ],
    });
    const rule = mockToolRule(settings, "cancel_order");
    expect(rule).toEqual(["orders:write"]);
    expect(
      missingMockScopes(settings, rule as string[], ["orders:write"])
    ).toEqual([]);
    expect(mockScopesNeeded(settings)).toContain("orders:read");
    expect(
      missingMockScopes(settings, mockScopesNeeded(settings), ["orders:write"])
    ).toEqual(["orders:read"]);
  });

  it("keys the settings without copiedFrom and without key order", () => {
    const copied = {
      ...LAZY,
      copiedFrom: {
        serverId: "s",
        capturedAt: 1,
        sources: {},
        notMocked: [],
      },
    };
    const reordered = {
      tools: LAZY.tools,
      scopes: SCOPES,
      baseScopes: ["orders:read"],
      ask: "when-needed",
    };
    const key = mockAuthSettingsKey(readMockAuth({ auth: LAZY }));
    expect(mockAuthSettingsKey(readMockAuth({ auth: copied }))).toBe(key);
    expect(mockAuthSettingsKey(readMockAuth({ auth: reordered }))).toBe(key);
    expect(
      mockAuthSettingsKey(
        readMockAuth({ auth: { ...LAZY, faults: ["slow-token"] } })
      )
    ).not.toBe(key);
    expect(mockAuthSettingsKey(undefined)).toBe("none");
  });
});

describe("fault ids", () => {
  it("lists the 23 faults, each with a layer, a description and a rule", () => {
    expect(MOCK_AUTH_FAULT_IDS).toHaveLength(23);
    for (const id of MOCK_AUTH_FAULT_IDS) {
      expect(MOCK_AUTH_FAULTS[id]).toMatchObject({
        layer: expect.stringMatching(/^(sdk|backend|inspector-route|both)$/),
        description: expect.any(String),
        rule: expect.any(String),
      });
    }
    expect(isMockAuthFaultId("slow-token")).toBe(true);
    expect(isMockAuthFaultId("toString")).toBe(false);
  });
});

describe("metadata", () => {
  const urls = mockAuthUrls("https://app.mcpjam.com/", "m1");
  const settings = settingsOf(LAZY);

  it("puts the well-known segment before each path", () => {
    expect(urls).toEqual({
      resource: "https://app.mcpjam.com/api/web/mock-mcp/m1",
      issuer: "https://app.mcpjam.com/api/web/mock-auth/m1",
      resourceMetadata:
        "https://app.mcpjam.com/.well-known/oauth-protected-resource/api/web/mock-mcp/m1",
      authorizationServerMetadata:
        "https://app.mcpjam.com/.well-known/oauth-authorization-server/api/web/mock-auth/m1",
      register: "https://app.mcpjam.com/api/web/mock-auth/m1/register",
      authorize: "https://app.mcpjam.com/api/web/mock-auth/m1/authorize",
      token: "https://app.mcpjam.com/api/web/mock-auth/m1/token",
      revoke: "https://app.mcpjam.com/api/web/mock-auth/m1/revoke",
    });
  });

  it("builds resource metadata naming the issuer and every scope", () => {
    expect(protectedResourceMetadata(settings, urls)).toEqual({
      resource: urls.resource,
      authorization_servers: [urls.issuer],
      scopes_supported: ["orders:read", "orders:write"],
      bearer_methods_supported: ["header"],
    });
  });

  it("builds authorization server metadata that advertises only what is on", () => {
    const full = authorizationServerMetadata(settings, urls);
    expect(full).toMatchObject({
      issuer: urls.issuer,
      registration_endpoint: urls.register,
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(full).not.toHaveProperty("revocation_endpoint");
    expect(
      authorizationServerMetadata(settings, urls, { revocation: true })
    ).toMatchObject({ revocation_endpoint: urls.revoke });
    const off = settingsOf({
      ...LAZY,
      registration: {
        dynamic: false,
        clientIdMetadataDocuments: false,
        preregistered: [{ clientId: "c", redirectUris: ["https://a.test/cb"] }],
      },
      tokens: { refreshTokens: false },
    });
    const lean = authorizationServerMetadata(off, urls);
    expect(lean).not.toHaveProperty("registration_endpoint");
    expect(lean).not.toHaveProperty("client_id_metadata_document_supported");
    expect(lean.grant_types_supported).toEqual(["authorization_code"]);
  });
});

describe("challenges", () => {
  const resourceMetadata =
    "https://app.mcpjam.com/.well-known/oauth-protected-resource/api/web/mock-mcp/m1";

  it("asks a caller with no token for the base scopes, with no error code", () => {
    expect(
      unauthorizedChallenge({ resourceMetadata, scopes: ["orders:read"] })
    ).toEqual({
      status: 401,
      wwwAuthenticate: `Bearer scope="orders:read", resource_metadata="${resourceMetadata}"`,
      body: { error: "invalid_token" },
    });
    expect(
      unauthorizedChallenge({
        resourceMetadata,
        scopes: [],
        invalidToken: true,
        description: "Sign in again.",
      }).wwwAuthenticate
    ).toBe(
      `Bearer error="invalid_token", error_description="Sign in again.", resource_metadata="${resourceMetadata}"`
    );
  });

  it("names every scope in a 403 and escapes quotes", () => {
    const challenge = insufficientScopeChallenge({
      resourceMetadata,
      scopes: ["orders:read", "orders:write"],
      description: 'Needs "orders:write".',
    });
    expect(challenge.status).toBe(403);
    expect(challenge.wwwAuthenticate).toBe(
      `Bearer error="insufficient_scope", error_description="Needs \\"orders:write\\".", scope="orders:read orders:write", resource_metadata="${resourceMetadata}"`
    );
  });

  it("keeps line breaks and other control characters out of the header", () => {
    const description =
      "Sign in.\r\nThen retry.\u0000Ada's orders\u2014all of them.";
    const challenge = insufficientScopeChallenge({
      resourceMetadata,
      scopes: ["orders:write"],
      description,
    });
    expect(challenge.wwwAuthenticate).toBe(
      `Bearer error="insufficient_scope", error_description="Sign in. Then retry. Ada's orders all of them.", scope="orders:write", resource_metadata="${resourceMetadata}"`
    );
    expect(
      () =>
        new Headers({ "WWW-Authenticate": String(challenge.wwwAuthenticate) })
    ).not.toThrow();
    expect(challenge.body.error_description).toBe(description);
    const result = toolResultChallenge({
      resourceMetadata,
      scopes: ["orders:write"],
      description,
    });
    expect(result.content[0]?.text).toBe(description);
    expect(result._meta[MOCK_AUTH_META_KEY][0]).not.toMatch(/[\r\n\0]/);
  });

  it("puts the same challenge in a tool result, as a list", () => {
    const result = toolResultChallenge({
      resourceMetadata,
      scopes: ["orders:write"],
      description: "Sign in to cancel orders.",
    });
    expect(result).toEqual({
      content: [{ type: "text", text: "Sign in to cancel orders." }],
      isError: true,
      _meta: {
        [MOCK_AUTH_META_KEY]: [
          `Bearer error="insufficient_scope", error_description="Sign in to cancel orders.", scope="orders:write", resource_metadata="${resourceMetadata}"`,
        ],
      },
    });
  });
});

describe("auth as a server-wide setting", () => {
  const definition: MockDefinition = {
    auth: { ...LAZY, faults: ["no-tool-schemes"] },
  };

  it("lists each sign-in setting as a field of one change a patch can take", () => {
    const [entry] = changeEntries(definition);
    expect(entry).toMatchObject({ path: "auth", target: "server" });
    expect(entry?.fields).toContain("auth.faults");
    expect(entry?.summary).toContain("Changed the sign-in setting auth.faults");
  });

  it("patches one path, so faults turn off without sending the section", () => {
    const patched = applyFieldEdit(definition, {
      path: ["auth", "faults"],
      value: [],
    });
    expect(patched).toMatchObject({ ok: true, path: ["auth", "faults"] });
    if (!patched.ok) return;
    expect(patched.definition.auth).toEqual({ ...LAZY, faults: [] });
    expect(validateMockDefinition(patched.definition).ok).toBe(true);
  });

  it("accepts the retry of a removal that pruned its parent", () => {
    const edit = { path: ["auth", "tokens", "refreshTokens"], remove: true };
    const first = applyFieldEdit(
      { auth: { scopes: SCOPES, tokens: { refreshTokens: false } } },
      edit
    );
    if (!first.ok) throw new Error(first.message);
    expect(first.definition.auth).toEqual({ scopes: SCOPES });
    const retry = applyFieldEdit(first.definition, edit);
    expect(retry).toMatchObject({ ok: true, definition: first.definition });
    expect(
      applyFieldEdit({ auth: { scopes: SCOPES, tokens: 5 } } as never, edit)
    ).toMatchObject({ ok: false });
  });

  it("keeps an emptied auth section, so validation refuses the missing scopes", () => {
    const emptied = applyFieldEdit(
      { auth: { scopes: SCOPES } },
      { path: ["auth", "scopes"], remove: true }
    );
    if (!emptied.ok) throw new Error(emptied.message);
    expect(emptied.definition).toEqual({ auth: {} });
    const checked = validateMockDefinition(emptied.definition);
    expect(checked.ok ? [] : checked.issues.map((i) => i.path)).toContain(
      "auth.scopes"
    );
    const removed = applyFieldEdit(definition, {
      path: ["auth"],
      remove: true,
    });
    expect(removed).toMatchObject({ ok: true, definition: {} });
  });
});
