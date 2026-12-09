/**
 * Expire for agents: the caller's own sign-in to a mock. Convex is mocked at
 * `convex/browser`, so this proves the gateway: the project check, the
 * mutation it calls, and how each backend refusal is answered. Whose sign-in
 * it is, and what Expire does to it, are the backend's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { readFileSync } from "node:fs";

const mocks = vi.hoisted(() => ({ guest: vi.fn(), query: vi.fn(), mutation: vi.fn() }));

vi.mock("../../../services/guest-token.js", () => ({ validateGuestTokenDetailedAsync: mocks.guest }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { setAuth: vi.fn(), query: mocks.query, mutation: mocks.mutation };
  }),
}));

import v1Routes from "../index.js";

const fixture = JSON.parse(
  readFileSync(new URL("../../../../../sdk/tests/fixtures/mock-surfaces.json", import.meta.url), "utf8"),
) as Record<string, any>;
const { project: PROJECT, mock: MOCK } = fixture.ids as Record<string, string>;
const EXPIRE = `/api/v1/projects/${PROJECT}/mock-servers/${MOCK}/sign-ins/mine/expire`;
const nameOf = (value: Parameters<typeof getFunctionName>[0]) => getFunctionName(value);

function post(path: string) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(`https://inspector.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
    body: "{}",
  });
}

function mockIn(projectId: string) {
  mocks.query.mockImplementation(async () => ({
    mockId: MOCK,
    projectId,
    name: "markets (mock)",
    baseServerId: null,
    headVersion: 2,
    version: 2,
    contentHash: "h",
    definitionJson: "{}",
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  mocks.guest.mockResolvedValue({ valid: false });
  mockIn(PROJECT);
  mocks.mutation.mockImplementation(async () => ({ expired: true, signInId: "signin-1" }));
});

describe("expiring the caller's own sign-in to a mock", () => {
  it("calls the backend's Expire with the mock and answers what the SDK reads", async () => {
    const response = await post(EXPIRE);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture.signInExpired);
    expect(mocks.mutation.mock.calls.map(([fn, args]) => [nameOf(fn), args])).toEqual([
      ["mockSignIn:expireMockSignIn", { mockId: MOCK }],
    ]);
  });

  it("does not expire anything on a mock the path's project does not hold", async () => {
    mockIn("other");
    expect((await post(EXPIRE)).status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  // A generic FORBIDDEN is the neutral 404 every v1 write gives: it says nothing of whose sign-in it is.
  it.each([
    ["MOCK_SIGN_IN_NOT_FOUND", 404],
    ["MOCK_SERVERS_FLAG_OFF", 403],
    ["FORBIDDEN", 404],
  ])("answers the backend's %s as %i", async (code, status) => {
    mocks.mutation.mockImplementation(async () => {
      throw new ConvexError({ code, message: "refused" });
    });
    expect((await post(EXPIRE)).status).toBe(status);
  });
});
