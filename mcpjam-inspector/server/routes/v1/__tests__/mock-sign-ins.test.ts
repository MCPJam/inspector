/**
 * Sign-ins to a mock for agents: list, end, and expire by id or the caller's
 * own. Convex is mocked at `convex/browser`, so this proves the gateway: the
 * project check, the sign-in check against the caller's own list, the
 * functions it calls, and how each backend refusal is answered. Whose
 * sign-ins a caller sees and may end are the backend's.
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
const SIGN_INS = `/api/v1/projects/${PROJECT}/mock-servers/${MOCK}/sign-ins`;
const nameOf = (value: Parameters<typeof getFunctionName>[0]) => getFunctionName(value);
const listed = { canEndOthers: fixture.signIns.canEndOthers, signIns: fixture.signIns.signIns };

function send(path: string, method = "POST") {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(`https://inspector.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
}

/** The backend's answers: the mock's row in `projectId`, and the caller's list of its sign-ins. */
function backend(projectId: string, list: unknown = listed) {
  mocks.query.mockImplementation(async (fn: Parameters<typeof getFunctionName>[0]) => {
    if (nameOf(fn) === "mockSignIn:listMockSignIns") {
      if (list instanceof Error) throw list;
      return list;
    }
    return {
      mockId: MOCK,
      projectId,
      name: "markets (mock)",
      baseServerId: null,
      headVersion: 2,
      version: 2,
      contentHash: "h",
      definitionJson: "{}",
    };
  });
}

const mutations = () => mocks.mutation.mock.calls.map(([fn, args]) => [nameOf(fn), args]);
const refused = (code: string) => new ConvexError({ code, message: "refused" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  mocks.guest.mockResolvedValue({ valid: false });
  backend(PROJECT);
  mocks.mutation.mockImplementation(async (fn: Parameters<typeof getFunctionName>[0], args: { signInId?: string }) =>
    nameOf(fn) === "mockSignIn:endMockSignIn"
      ? { ended: true, signInId: args.signInId }
      : { expired: true, signInId: args.signInId ?? "signin-1" },
  );
});

describe("listing a mock's sign-ins", () => {
  it("answers the backend's list for the mock, as the SDK reads it", async () => {
    const response = await send(SIGN_INS, "GET");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture.signIns);
    expect(mocks.query.mock.calls.map(([fn, args]) => [nameOf(fn), args])).toContainEqual([
      "mockSignIn:listMockSignIns",
      { mockId: MOCK },
    ]);
  });

  it("does not list a mock the path's project does not hold", async () => {
    backend("other");
    expect((await send(SIGN_INS, "GET")).status).toBe(404);
    expect(mocks.query.mock.calls.map(([fn]) => nameOf(fn))).not.toContain("mockSignIn:listMockSignIns");
  });

  it.each([
    ["MOCK_SERVERS_FLAG_OFF", 403],
    ["MOCK_NOT_FOUND", 404],
  ])("answers the backend's %s as %i", async (code, status) => {
    backend(PROJECT, refused(code));
    expect((await send(SIGN_INS, "GET")).status).toBe(status);
  });
});

describe("ending a sign-in", () => {
  it("ends a sign-in the caller's list shows, and answers what the SDK reads", async () => {
    const response = await send(`${SIGN_INS}/signin-2/end`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture.signInEnded);
    expect(mutations()).toEqual([["mockSignIn:endMockSignIn", { signInId: "signin-2" }]]);
  });

  // An id on another mock, or one the caller cannot see, never reaches the backend's End.
  it("answers 404 MOCK_SIGN_IN_NOT_FOUND for a sign-in the caller's list of this mock does not show", async () => {
    const response = await send(`${SIGN_INS}/signin-elsewhere/end`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ details: { code: "MOCK_SIGN_IN_NOT_FOUND" } });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("does not end anything on a mock the path's project does not hold", async () => {
    backend("other");
    expect((await send(`${SIGN_INS}/signin-2/end`)).status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  // A generic FORBIDDEN is the neutral 404 every v1 write gives.
  it.each([
    ["MOCK_SIGN_IN_NOT_FOUND", 404],
    ["MOCK_SERVERS_FLAG_OFF", 403],
    ["FORBIDDEN", 404],
  ])("answers the backend's %s as %i", async (code, status) => {
    mocks.mutation.mockRejectedValue(refused(code));
    expect((await send(`${SIGN_INS}/signin-2/end`)).status).toBe(status);
  });
});

describe("expiring a sign-in's access token", () => {
  it("expires the caller's own run sign-in by the mock for `mine`", async () => {
    const response = await send(`${SIGN_INS}/mine/expire`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture.signInExpired);
    expect(mutations()).toEqual([["mockSignIn:expireMockSignIn", { mockId: MOCK }]]);
  });

  it("expires a sign-in by id once the caller's list shows it", async () => {
    const response = await send(`${SIGN_INS}/signin-1/expire`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture.signInExpired);
    expect(mutations()).toEqual([["mockSignIn:expireMockSignIn", { signInId: "signin-1" }]]);
  });

  it("refuses an id the caller's list of this mock does not show", async () => {
    expect((await send(`${SIGN_INS}/signin-elsewhere/expire`)).status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("does not expire anything on a mock the path's project does not hold", async () => {
    backend("other");
    expect((await send(`${SIGN_INS}/mine/expire`)).status).toBe(404);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it.each([
    ["MOCK_SIGN_IN_NOT_FOUND", 404],
    ["MOCK_SERVERS_FLAG_OFF", 403],
    ["FORBIDDEN", 404],
  ])("answers the backend's %s as %i", async (code, status) => {
    mocks.mutation.mockRejectedValue(refused(code));
    expect((await send(`${SIGN_INS}/mine/expire`)).status).toBe(status);
  });
});
