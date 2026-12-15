/**
 * The save rule for `auth.anonymousLiveCalls` (I9): a save that adds a tool
 * is refused with the backend's reason when the backend does not allow live
 * calls for anonymous callers, before anything is stored.
 *
 * Convex is mocked at `convex/browser`, as in `mock-servers.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";

const mocks = vi.hoisted(() => ({ guest: vi.fn(), query: vi.fn(), mutation: vi.fn() }));

vi.mock("../../../services/mock/address.js", () => ({
  mockServerAddress: (mockId: string) => `https://inspector.test/api/web/mock-mcp/${mockId}`,
}));
vi.mock("../../../services/guest-token.js", () => ({ validateGuestTokenDetailedAsync: mocks.guest }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { setAuth: vi.fn(), query: mocks.query, mutation: mocks.mutation };
  }),
}));

import v1Routes from "../index.js";

const PROJECT = "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = "srvxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const MOCK = "mockxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const MOCKS = `/api/v1/projects/${PROJECT}/mock-servers`;
const CHECK = "mockSignIn:anonymousLiveCallCheck";
const SAVE = "mockServers:saveMockVersion";

const auth = (anonymousLiveCalls: string[]) => ({
  ask: "when-needed",
  scopes: [{ name: "search", description: "Search the catalog" }],
  baseScopes: ["search"],
  tools: { search: "public", lookup: "public" },
  anonymousLiveCalls,
});
const definition = (live: string[]) => ({
  auth: auth(live),
  tools: { search: { description: "Find things." }, lookup: { description: "Look one up." } },
});

type Handler = (args: Record<string, any>) => unknown;
let queries: Record<string, Handler>;
let head: object;

const nameOf = (value: unknown) => getFunctionName(value as never);
const called = (mock: typeof mocks.query, name: string) =>
  mock.mock.calls.filter(([fn]) => nameOf(fn) === name).map(([, args]) => args);

function request(method: string, path: string, body: unknown) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(`https://inspector.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
    body: JSON.stringify(body),
  });
}
const json = async (response: Response) => (await response.json()) as Record<string, any>;

const SAVED_TOKEN = {
  allowed: false,
  reason: "saved-credentials",
  message: "Markets has a saved bearer token or headers, and an anonymous call must not send them. Remove them from Markets, or save answers for these tools instead.",
};
const BLOCKED = {
  allowed: false,
  reason: "forwarding-blocked",
  message: "This workspace blocks mocks from calling real servers. Ask a workspace admin to allow it, or save answers for these tools instead.",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex-http.example.com");
  mocks.guest.mockResolvedValue({ valid: false });
  head = definition([]);
  const policy = { forwarding: "allow", scope: "workspace", updatedAt: 9 };
  queries = {
    "mockServers:getMock": () => ({
      mockId: MOCK,
      projectId: PROJECT,
      name: "markets (mock)",
      baseServerId: BASE,
      headVersion: 2,
      version: 2,
      contentHash: "hash-2",
      definitionJson: JSON.stringify(head),
      loosened: [],
    }),
    "mockPolicy:getForMock": () => policy,
    "mockPolicy:getForProject": () => policy,
    [CHECK]: () => ({ allowed: true }),
  };
  mocks.query.mockImplementation(async (fn, args) => {
    const handler = queries[nameOf(fn)];
    if (!handler) throw new Error(`unexpected query ${nameOf(fn)}`);
    return handler(args);
  });
  mocks.mutation.mockImplementation(async (fn) => {
    if (nameOf(fn) === SAVE) return { version: 3, contentHash: "hash-3", created: true, loosened: [] };
    if (nameOf(fn) === "mockServers:createMock") return { mockId: MOCK, version: 1, contentHash: "hash-1", created: true };
    throw new Error(`unexpected mutation ${nameOf(fn)}`);
  });
});

const addSearch = () => request("POST", `${MOCKS}/${MOCK}/versions`, { definition: definition(["search"]), expectedVersion: 2 });

describe("a save that turns on live calls for anonymous callers", () => {
  it("is refused with the backend's reason for a real server with a saved bearer token", async () => {
    queries[CHECK] = () => SAVED_TOKEN;
    const response = await addSearch();
    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.message).toBe(SAVED_TOKEN.message);
    expect(body.details).toMatchObject({ code: "MOCK_LIVE_CALLS_REFUSED", reason: "saved-credentials", path: "auth.anonymousLiveCalls" });
    expect(called(mocks.query, CHECK)).toEqual([{ mockId: MOCK }]);
    expect(called(mocks.mutation, SAVE)).toEqual([]);
  });

  it("is refused when the workspace's policy is block", async () => {
    queries[CHECK] = () => BLOCKED;
    const response = await addSearch();
    expect(response.status).toBe(400);
    expect((await json(response)).details.reason).toBe("forwarding-blocked");
    expect(called(mocks.mutation, SAVE)).toEqual([]);
  });

  it("is saved when the backend allows it", async () => {
    const response = await addSearch();
    expect(response.status).toBe(201);
    expect(called(mocks.mutation, SAVE)).toHaveLength(1);
  });

  it("is refused through a one-path patch too", async () => {
    queries[CHECK] = () => SAVED_TOKEN;
    const response = await request("PATCH", `${MOCKS}/${MOCK}`, {
      expectedVersion: 2,
      path: ["auth", "anonymousLiveCalls"],
      value: ["search"],
    });
    expect(response.status).toBe(400);
    expect((await json(response)).details.code).toBe("MOCK_LIVE_CALLS_REFUSED");
    expect(called(mocks.mutation, SAVE)).toEqual([]);
  });

  it("does not ask again about a tool already listed", async () => {
    head = definition(["search"]);
    queries[CHECK] = () => SAVED_TOKEN;
    const next = { ...definition(["search"]), instructions: "Be brief." };
    const response = await request("POST", `${MOCKS}/${MOCK}/versions`, { definition: next, expectedVersion: 2 });
    expect(response.status).toBe(201);
    expect(called(mocks.query, CHECK)).toEqual([]);
  });

  it("is refused at create, before anything is stored", async () => {
    const response = await request("POST", MOCKS, { name: "markets (mock)", definition: definition(["search"]) });
    expect(response.status).toBe(400);
    expect((await json(response)).details).toMatchObject({ code: "MOCK_LIVE_CALLS_REFUSED", reason: "mock-not-created" });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});
