import "../../../test/support/legacy-api-key-backend.js";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
  guest: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth = remote.auth;
    query = remote.query;
    mutation = remote.mutation;
  },
}));
vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: remote.guest,
}));

import v1 from "../index.js";

const defaults = {
  projectId: null,
  hostIds: [],
  sessionsPerGoal: null,
  judgeModel: null,
};
const app = new Hono().route("/api/v1", v1);
function request(body?: unknown, token = "reviewer") {
  return app.request("/api/v1/report-preferences", {
    method: body === undefined ? "GET" : "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("report preference routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CONVEX_URL", "https://convex.example.com");
    remote.guest.mockResolvedValue({ valid: false });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads only the signed-in reviewer's effective preferences", async () => {
    remote.query.mockResolvedValue(defaults);
    const res = await request();
    expect(await res.json()).toEqual(defaults);
    const [ref, args] = remote.query.mock.calls[0];
    expect(getFunctionName(ref)).toBe("reportPreferences:get");
    expect(args).toEqual({});
    expect(remote.auth).toHaveBeenCalledWith("reviewer");
  });

  it("preserves absent fields and forwards explicit clearing", async () => {
    const patch = { hostIds: [], sessionsPerGoal: 2, judgeModel: null };
    remote.mutation.mockResolvedValue({ ...defaults, sessionsPerGoal: 2 });
    const res = await request(patch);
    expect(await res.json()).toEqual({ ...defaults, sessionsPerGoal: 2 });
    const [ref, args] = remote.mutation.mock.calls[0];
    expect(getFunctionName(ref)).toBe("reportPreferences:update");
    expect(args).toEqual({ patch });
    expect(remote.auth).toHaveBeenCalledWith("reviewer");
  });

  it.each([
    { testAccount: true },
    { userId: "different-reviewer" },
    { grantRunConsent: true },
    { callbackUrl: "https://receiver.test" },
    { sessionsPerGoal: 0 },
    { sessionsPerGoal: 6 },
    { projectId: "invalid" },
    { hostIds: ["invalid"] },
  ])("rejects unknown or invalid fields before any mutation", async (body) => {
    expect((await request(body)).status).toBe(400);
    expect(remote.mutation).not.toHaveBeenCalled();
  });

  it("rejects a project the caller cannot see", async () => {
    remote.mutation.mockRejectedValue(
      new ConvexError({ code: "NOT_FOUND", message: "Project unavailable." }),
    );
    expect((await request({ projectId: "other".padEnd(32, "0") })).status).toBe(
      404,
    );
  });

  it("rejects guest reads and writes before accessing Convex", async () => {
    remote.guest.mockResolvedValue({ valid: true, guestId: "guest" });
    expect((await request(undefined, "guest-token")).status).toBe(401);
    expect((await request({ sessionsPerGoal: 1 }, "guest-token")).status).toBe(
      401,
    );
    expect(remote.query).not.toHaveBeenCalled();
    expect(remote.mutation).not.toHaveBeenCalled();
  });
});
