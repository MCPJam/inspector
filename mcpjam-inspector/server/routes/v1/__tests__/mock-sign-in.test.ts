/**
 * Sign-in capture at the mock routes: a create fills `auth` from the real
 * server unless the request names `auth`, the anonymous lists go to the
 * version save, and a refresh previews and applies the sign-in entry.
 *
 * Convex is mocked at `convex/browser`, the connection as the caller at
 * `runEphemeralConnection`, and the capture itself at `captureSignIn`
 * (`services/mock/__tests__/sign-in-capture.test.ts` runs it against a real
 * server).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import type { SignInCapture } from "../../../services/mock/sign-in-capture.js";
import { copiedSection, copySignIn, type SignInFacts } from "../../../services/mock/sign-in-copy.js";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  capture: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock("../../../services/mock/address.js", () => ({
  mockServerAddress: (mockId: string) => `https://inspector.test/api/web/mock-mcp/${mockId}`,
}));
vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: async () => ({ valid: false }),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { setAuth: vi.fn(), query: mocks.query, mutation: mocks.mutation };
  }),
}));
vi.mock("../../../services/mock/sign-in-capture.js", async () => ({
  ...(await vi.importActual<typeof import("../../../services/mock/sign-in-capture.js")>("../../../services/mock/sign-in-capture.js")),
  captureSignIn: mocks.capture,
}));
const TOOLS = [
  { name: "list_products", inputSchema: { type: "object" } },
  { name: "get_my_orders", inputSchema: { type: "object" } },
  { name: "cancel_order", inputSchema: { type: "object" } },
];
vi.mock("../../web/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../web/auth.js")>("../../web/auth.js");
  return {
    ...actual,
    runEphemeralConnection: async (
      _c: unknown,
      rawBody: Record<string, unknown>,
      schema: { parse(value: unknown): { serverId: string } },
      fn: (manager: unknown, body: { serverId: string }, refused: object) => Promise<unknown>,
    ) => {
      const manager = {
        listTools: async () => ({ tools: TOOLS }),
        getInitializationInfo: () => ({ serverCapabilities: { tools: {} } }),
        getServerConfig: () => ({ url: "https://orders.example/mcp" }),
        getToolSecuritySchemes: () => ({ schemes: [], source: "unresolved" }),
      };
      return fn(manager, schema.parse(rawBody), {});
    },
  };
});

import v1Routes from "../index.js";

const PROJECT = "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = "srvxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const MOCK = "mockxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const MOCKS = `/api/v1/projects/${PROJECT}/mock-servers`;
const POLICY = { forwarding: "block", scope: "workspace", updatedAt: 9 };

function facts(over: Partial<SignInFacts> = {}): SignInFacts {
  return {
    serverId: BASE,
    capturedAt: 1,
    answersWithoutToken: true,
    resourceMetadata: { scopes_supported: ["orders:read", "orders:write"] },
    toolSchemes: {
      list_products: { schemes: [{ type: "noauth" }], source: "tool" },
      get_my_orders: { schemes: [{ type: "oauth2", scopes: ["orders:read"] }], source: "tool" },
    },
    accessTokenSeconds: 3600,
    ...over,
  };
}
function asked(over: Partial<SignInFacts> = {}): SignInCapture {
  const f = facts(over);
  const listing = f.answersWithoutToken ? { tools: [TOOLS[0]!], prompts: [], resources: [], capturedAt: f.capturedAt } : null;
  return { asks: true, copied: copySignIn(f)!, facts: f, anonymousListing: listing };
}

const nameOf = (value: unknown) => getFunctionName(value as never);
const saves = (name: string) => mocks.mutation.mock.calls.filter(([fn]) => nameOf(fn) === name).map(([, args]) => args);
let head: Record<string, unknown>;

async function call(method: string, path: string, body: unknown) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  const response = await app.request(`https://inspector.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  mocks.capture.mockResolvedValue(asked());
  head = {};
  mocks.query.mockImplementation(async (fn) => {
    if (nameOf(fn).startsWith("mockPolicy:")) return POLICY;
    return {
      mockId: MOCK,
      projectId: PROJECT,
      name: "orders (mock)",
      baseServerId: BASE,
      headVersion: 2,
      version: 2,
      contentHash: "hash-2",
      definitionJson: JSON.stringify(head),
      discovery: null,
      loosened: [],
    };
  });
  mocks.mutation.mockImplementation(async (fn) =>
    nameOf(fn) === "mockServers:createMock"
      ? { mockId: MOCK, version: 1, contentHash: "hash-1", created: true, loosened: [] }
      : { version: 3, contentHash: "hash-3", created: true, loosened: [] },
  );
});

describe("create from a server that asks for sign-in", () => {
  const create = (definition: object) => call("POST", MOCKS, { name: "orders (mock)", serverId: BASE, definition });

  it("fills auth from the real server and saves its anonymous lists with the version", async () => {
    const { status } = await create({});
    expect(status).toBe(201);
    const [args] = saves("mockServers:createMock");
    const auth = JSON.parse(args.definitionJson).auth;
    expect(auth).toMatchObject({
      ask: "when-needed",
      tools: { list_products: "public", get_my_orders: ["orders:read"] },
      copiedFrom: { serverId: BASE, sources: { scopes: "protected-resource-metadata" } },
    });
    expect(auth).not.toHaveProperty("anonymousLiveCalls");
    expect(JSON.parse(args.anonymousListingJson)).toEqual({ tools: [TOOLS[0]], prompts: [], resources: [], capturedAt: 1 });
  });

  it("keeps the request's own auth, and still saves the anonymous lists", async () => {
    const own = { ask: "on-connect", scopes: [{ name: "a", description: "A." }] };
    await create({ auth: own });
    const [args] = saves("mockServers:createMock");
    expect(JSON.parse(args.definitionJson).auth).toEqual(own);
    expect(args.anonymousListingJson).toBeDefined();
  });

  it('copies nothing when the request sends "auth": null', async () => {
    await create({ auth: null });
    expect(mocks.capture).not.toHaveBeenCalled();
    const [args] = saves("mockServers:createMock");
    expect(JSON.parse(args.definitionJson)).not.toHaveProperty("auth");
    expect(args).not.toHaveProperty("anonymousListingJson");
  });

  it("sends no anonymous lists for a server that asks on connect", async () => {
    mocks.capture.mockResolvedValue(asked({ answersWithoutToken: false }));
    await create({});
    const [args] = saves("mockServers:createMock");
    expect(JSON.parse(args.definitionJson).auth.ask).toBe("on-connect");
    expect(args).not.toHaveProperty("anonymousListingJson");
  });

  it("says why nothing was copied", async () => {
    mocks.capture.mockResolvedValue({ ...asked(), copied: undefined });
    const { body } = await create({});
    expect(body.warnings).toEqual([expect.objectContaining({ code: "auth_not_copied" })]);
  });
});

describe("refresh of a mock whose sign-in was copied", () => {
  const refresh = (apply: boolean) => call("POST", `${MOCKS}/${MOCK}/refresh`, { expectedVersion: 2, apply });
  const longer = () => asked({ capturedAt: 2, accessTokenSeconds: 7200 });

  it("previews the sign-in entry and saves nothing", async () => {
    head = { auth: copiedSection(copySignIn(facts())!, BASE, 1) };
    mocks.capture.mockResolvedValue(longer());
    const { body } = await refresh(false);
    expect(body.signIn).toEqual({
      read: true,
      realServerAsks: true,
      changes: [{ path: "tokens.accessTokenSeconds", saved: 3600, real: 7200, edited: false }],
      anonymousLists: "saved",
      // Any change to the settings, a token lifetime included, is a sign-in change to a climb.
      warning: expect.stringContaining("a climb on this mock refuses its next rounds"),
    });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("applies an unedited change and refreshes the anonymous lists", async () => {
    head = { auth: copiedSection(copySignIn(facts())!, BASE, 1) };
    mocks.capture.mockResolvedValue(longer());
    expect((await refresh(true)).status).toBe(201);
    const [args] = saves("mockServers:saveMockVersion");
    expect(JSON.parse(args.definitionJson).auth.tokens.accessTokenSeconds).toBe(7200);
    expect(args).not.toHaveProperty("patchJson");
    expect(JSON.parse(args.anonymousListingJson).capturedAt).toBe(2);
  });

  it("keeps an edited value, lists it, and saves the definition unchanged", async () => {
    const auth = copiedSection(copySignIn(facts())!, BASE, 1);
    head = { auth: { ...auth, tokens: { ...auth.tokens, accessTokenSeconds: 600 } } };
    mocks.capture.mockResolvedValue(longer());
    const { body } = await refresh(true);
    expect(body.signIn.changes).toEqual([{ path: "tokens.accessTokenSeconds", saved: 600, real: 7200, edited: true }]);
    const [args] = saves("mockServers:saveMockVersion");
    expect(args).toMatchObject({ patchJson: "{}" });
    expect(args.anonymousListingJson).toBeDefined();
  });

  it("saves the listing and keeps auth when the update does not fit the definition", async () => {
    // A live call the editor allowed stops fitting once the server asks on connect.
    const auth = copiedSection(copySignIn(facts())!, BASE, 1);
    head = { auth: { ...auth, anonymousLiveCalls: ["list_products"] } };
    mocks.capture.mockResolvedValue(
      asked({ capturedAt: 2, answersWithoutToken: false, wwwAuthenticate: 'Bearer scope="orders:read"' }),
    );
    const { status, body } = await refresh(true);
    expect(status).toBe(201);
    expect(body.signIn.notApplied).toMatch(/applying keeps auth as saved and saves only the new listing/);
    expect(body.signIn).not.toHaveProperty("warning");
    const [args] = saves("mockServers:saveMockVersion");
    expect(args).toMatchObject({ patchJson: "{}" });
  });

  it("does not read the sign-in of a mock whose auth was written by hand", async () => {
    head = { auth: { ask: "on-connect", scopes: [{ name: "a", description: "A." }] } };
    const { body } = await refresh(false);
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty("signIn");
  });
});
