/**
 * Sign-in capture against a real server: the SDK's lazy-auth fixture in each
 * of its modes, read with no credential, and injected probes for what the
 * fixture cannot play (a server that asks on connect, one that advertises
 * Cross-App Access).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { validateMockDefinition } from "@mcpjam/sdk/mocks";
import {
  LAZY_AUTH_MODES,
  startLazyAuthServer,
  type LazyAuthMode,
  type LazyAuthServer,
} from "../../../../../sdk/tests/mock-servers/lazy-auth-server.js";
import { captureSignIn, type CaptureDependencies, type StoredSignIn } from "../sign-in-capture.js";
import { copiedSection, notMockedBy } from "../sign-in-copy.js";

const SERVER = "srv_real";
const STORED: StoredSignIn = { shared: false, accessTokenSeconds: 1800 };
const stored = (value: StoredSignIn = STORED) => vi.fn(async () => value);

const fixtures = new Map<LazyAuthMode, LazyAuthServer>();
beforeAll(async () => {
  for (const mode of LAZY_AUTH_MODES) fixtures.set(mode, await startLazyAuthServer({ mode }));
});
afterAll(async () => {
  await Promise.all([...fixtures.values()].map((fixture) => fixture.close()));
});

async function capture(mode: LazyAuthMode) {
  const fixture = fixtures.get(mode)!;
  const result = await captureSignIn(SERVER, { serverUrl: fixture.url, toolSchemes: {} }, stored(), { now: () => 7 });
  if (!result?.asks) throw new Error(`mode ${mode}: expected the fixture to ask for sign-in`);
  return { fixture, result, auth: copiedSection(result.copied!, SERVER, 7) };
}

/** Modes that publish their resource metadata where a client looks first. */
const WELL_KNOWN = LAZY_AUTH_MODES.filter((mode) => mode !== "prm-pointer-only" && mode !== "none");

describe("capture from the lazy-auth fixture", () => {
  it.each(WELL_KNOWN)("%s: copies the metadata, the tools' schemes and the stored token lifetime", async (mode) => {
    const { fixture, result, auth } = await capture(mode);
    const inherits = mode === "meta-inherited-default" || mode === "meta-no-default";
    expect(auth).toMatchObject({
      ask: "when-needed",
      scopes: [{ name: "orders:read" }, { name: "orders:write" }],
      tools: {
        list_products: "public",
        cancel_order: ["orders:write"],
        ...(inherits ? {} : { get_my_orders: ["orders:read"] }),
      },
      registration: { dynamic: true, clientIdMetadataDocuments: true },
      tokens: { accessTokenSeconds: 1800, refreshTokens: true },
    });
    // A tool that declares nothing inherits a default capture cannot locate: it needs the base scopes.
    if (inherits) expect(auth.tools).not.toHaveProperty("get_my_orders");
    expect(auth).not.toHaveProperty("anonymousLiveCalls");
    expect(auth).not.toHaveProperty("baseScopes");
    expect(auth.copiedFrom).toMatchObject({
      serverId: SERVER,
      capturedAt: 7,
      notMocked: [],
      sources: {
        ask: "challenge",
        scopes: "protected-resource-metadata",
        "tools.list_products": "tool-list",
        "registration.dynamic": "authorization-server-metadata",
        "tokens.refreshTokens": "authorization-server-metadata",
        "tokens.accessTokenSeconds": "your-sign-in",
      },
      snapshot: { unknown: ["challenge"] },
    });
    expect(validateMockDefinition({ auth }, { listedTools: ["list_products", "get_my_orders", "cancel_order"] }).ok).toBe(true);
    // The anonymous lists, read as a stranger: no request carried a token.
    expect(result.anonymousListing).toMatchObject({ capturedAt: 7 });
    expect(result.anonymousListing!.tools.map((tool) => tool.name)).toEqual(["list_products", "get_my_orders", "cancel_order"]);
    expect(result.anonymousListing!.prompts.map((prompt) => prompt.name)).toEqual(["product_pitch", "order_summary"]);
    expect(result.anonymousListing!.resources.map((resource) => resource.uri)).toEqual(["catalog://products", "orders://recent"]);
    expect(fixture.requests.some((entry) => entry.tokenHash !== undefined)).toBe(false);
    expect(fixture.requests.some((entry) => entry.rpcMethod === "tools/call")).toBe(false);
  });

  it("prm-pointer-only: with no metadata where a client looks, the scopes come from the tools", async () => {
    const { auth } = await capture("prm-pointer-only");
    expect(auth.scopes.map((scope) => scope.name)).toEqual(["orders:read", "orders:write"]);
    expect(auth.copiedFrom?.sources).toMatchObject({ scopes: "tool-list" });
    expect(auth).not.toHaveProperty("registration");
  });

  it("none: a server whose tools still declare oauth2 is copied from those declarations alone", async () => {
    const { auth } = await capture("none");
    expect(auth.copiedFrom?.sources.scopes).toBe("tool-list");
    expect(auth.tools).toMatchObject({ list_products: "public", get_my_orders: ["orders:read"] });
  });

  it("asks for the stored sign-in only once the server is known to ask", async () => {
    const read = stored();
    const open = await captureSignIn(SERVER, { serverUrl: "https://open.example/mcp", toolSchemes: {} }, read, {
      probe: async () => ({ kind: "probed", probe: probed("ready", {}) }),
      listAnonymously: async () => ({ listing: { tools: [{ name: "echo" }], prompts: [], resources: [] }, schemes: {} }),
    });
    expect(open).toEqual({ asks: false });
    expect(read).not.toHaveBeenCalled();
  });

  it("captures nothing when the egress guard refuses the server", async () => {
    const refused = await captureSignIn(SERVER, { serverUrl: "https://10.0.0.1/mcp", toolSchemes: {} }, stored(), {
      probe: async () => ({ kind: "refused", errorCode: "URL_NOT_ALLOWED", detail: "private" }),
    });
    expect(refused).toBeUndefined();
  });
});

const PRM = { resource: "https://orders.example/mcp", authorization_servers: ["https://auth.example"], scopes_supported: ["orders:read", "orders:write"] };
const AS = {
  issuer: "https://auth.example",
  authorization_endpoint: "https://auth.example/authorize",
  token_endpoint: "https://auth.example/token",
  grant_types_supported: ["authorization_code"],
  client_id_metadata_document_supported: true,
};

function probed(status: "ready" | "oauth_required", oauth: Record<string, unknown>) {
  return {
    url: "https://orders.example/mcp",
    protocolVersion: "2025-11-25",
    status,
    transport: { attempts: [] },
    oauth: { required: status === "oauth_required", optional: false, registrationStrategies: [], ...oauth },
  } as never;
}

/** A server that refuses `initialize` without a token, whose challenge names a scope. */
function onConnect(as: Record<string, unknown> = AS): CaptureDependencies {
  return {
    probe: async () => ({
      kind: "probed",
      probe: probed("oauth_required", {
        wwwAuthenticate: 'Bearer resource_metadata="https://orders.example/.well-known/oauth-protected-resource", scope="orders:read"',
        resourceMetadata: PRM,
        authorizationServerMetadata: as,
      }),
    }),
    listAnonymously: vi.fn(),
    now: () => 9,
  };
}

const OWN = {
  serverUrl: "https://orders.example/mcp",
  toolSchemes: {
    get_my_orders: { schemes: [{ type: "oauth2", scopes: ["orders:read"] }], source: "tool" as const },
    cancel_order: { schemes: [{ type: "oauth2", scopes: ["orders:write"] }], source: "tool" as const },
  },
};

describe("capture from a server that asks on connect", () => {
  it("asks on connect, takes the challenge's scope as the base scopes, and reads no anonymous list", async () => {
    const deps = onConnect();
    const result = await captureSignIn(SERVER, OWN, stored(), deps);
    if (!result?.asks) throw new Error("expected sign-in");
    const auth = copiedSection(result.copied!, SERVER, 9);
    expect(auth).toMatchObject({
      ask: "on-connect",
      baseScopes: ["orders:read"],
      registration: { dynamic: false, clientIdMetadataDocuments: true },
      tokens: { refreshTokens: false, accessTokenSeconds: 1800 },
    });
    expect(auth.copiedFrom?.sources).toMatchObject({ ask: "challenge", baseScopes: "challenge", scopes: "protected-resource-metadata" });
    expect(result.anonymousListing).toBeNull();
    expect(deps.listAnonymously).not.toHaveBeenCalled();
  });

  it("skips per-tool schemes from a caller-private listing", async () => {
    const result = await captureSignIn(SERVER, OWN, stored({ shared: false }), onConnect());
    if (!result?.asks) throw new Error("expected sign-in");
    expect(result.copied?.values).not.toHaveProperty("tools.get_my_orders");
    expect(copiedSection(result.copied!, SERVER, 9)).not.toHaveProperty("tools");
  });

  it("takes per-tool schemes from a listing the project shares", async () => {
    const result = await captureSignIn(SERVER, OWN, stored({ shared: true }), onConnect());
    if (!result?.asks) throw new Error("expected sign-in");
    expect(copiedSection(result.copied!, SERVER, 9).tools).toEqual({ get_my_orders: ["orders:read"], cancel_order: ["orders:write"] });
  });

  it("lists Cross-App Access as not mocked for a server that advertises it", async () => {
    const xaa = {
      issuer: "https://auth.example",
      token_endpoint: "https://auth.example/token",
      registration_endpoint: "https://auth.example/register",
      grant_types_supported: ["urn:ietf:params:oauth:grant-type:jwt-bearer"],
      authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"],
    };
    const result = await captureSignIn(SERVER, OWN, stored(), onConnect(xaa));
    if (!result?.asks) throw new Error("expected sign-in");
    const auth = copiedSection(result.copied!, SERVER, 9);
    expect(auth.copiedFrom?.notMocked).toEqual(["enterprise-managed-authorization"]);
    expect(auth).not.toHaveProperty("anonymousLiveCalls");
    expect(auth.tokens).toEqual({ refreshTokens: false, accessTokenSeconds: 1800 });
  });

  it("lists client-credentials-only and DPoP servers as not mocked", () => {
    const authorizationServerMetadata = { grant_types_supported: ["client_credentials"], dpop_signing_alg_values_supported: ["ES256"] };
    expect(notMockedBy({ authorizationServerMetadata })).toEqual(["client-credentials", "dpop"]);
  });
});
