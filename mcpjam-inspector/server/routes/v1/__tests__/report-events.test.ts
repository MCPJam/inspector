import "../../../test/support/legacy-api-key-backend.js";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({
  query: vi.fn(),
  action: vi.fn(),
  mutation: vi.fn(),
  guest: vi.fn(),
  organization: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = remote.query;
    action = remote.action;
    mutation = remote.mutation;
  },
}));
vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: remote.guest,
}));
vi.mock("../../../utils/v1-convex-token.js", async (original) => ({
  ...(await original<object>()),
  getDelegatedOrganizationId: remote.organization,
}));

import v1 from "../index.js";

const projectId = "project".padEnd(32, "0");
const reportId = "report".padEnd(32, "0");
const path = `/api/v1/projects/${projectId}/reports/${reportId}/event-subscriptions`;
const statusPath = "/api/v1/report-event-status";
const name = "report.review_required";
const callback = { mode: "webhook", url: "https://receiver.example/events" };
const delivery = {
  ...callback,
  secret: `whsec_${Buffer.alloc(32, 1).toString("base64")}`,
};
const receipt = {
  resultType: "complete",
  id: "subscription",
  refreshBefore: "2026-12-10T20:00:00Z",
  cursor: "1",
  truncated: false,
};
const app = new Hono().route("/api/v1", v1);
function request(path: string, body?: unknown, token = "reviewer") {
  return app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("report webhook routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CONVEX_URL", "https://convex.example.com");
    remote.guest.mockResolvedValue({ valid: false });
    remote.query.mockImplementation((ref) =>
      getFunctionName(ref) === "reports:get"
        ? { projectId, reportId }
        : {
            organizations: [
              { organizationId: "org-a", enabled: ["evaluation-reports"] },
            ],
          },
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("discovers the deployment status only for a principal with reports access", async () => {
    remote.action.mockResolvedValue({ webhook: true });
    const res = await request(statusPath);
    expect(await res.json()).toEqual({ webhook: true });
    const [ref, args] = remote.action.mock.calls[0];
    expect(getFunctionName(ref)).toBe("reportEventPublisherNode:status");
    expect(args).toEqual({});
    remote.action.mockClear();
    remote.organization.mockReturnValue("org-without-beta");
    expect(await (await request(statusPath)).json()).toEqual({
      webhook: false,
    });
    expect(remote.action).not.toHaveBeenCalled();
  });

  it("forwards subscribe and refresh to the same authenticated webhook action", async () => {
    remote.action.mockResolvedValue(receipt);
    const body = { name, delivery, ttlMs: null, cursor: "0", maxAgeMs: 10_000 };
    for (let i = 0; i < 2; i++) {
      const res = await request(path, body);
      expect(await res.json()).toEqual(receipt);
      const [ref, args] = remote.action.mock.calls[i];
      expect(getFunctionName(ref)).toBe("reportEventPublisherNode:subscribe");
      expect(args).toEqual({ ...body, projectId, reportId });
    }
  });

  it.each([
    ["http_4xx", "http_4xx"],
    ["sensitive receiver response", "challenge_failed"],
  ])(
    "returns only the protocol category for an unreachable callback",
    async (upstream, expected) => {
      remote.action.mockRejectedValue(
        new ConvexError({
          code: "CALLBACK_ENDPOINT_ERROR",
          reason: upstream,
          message: "sensitive receiver response",
        }),
      );
      const res = await request(path, { name, delivery });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.details).toEqual({
        code: "CALLBACK_ENDPOINT_ERROR",
        reason: expected,
      });
      expect(JSON.stringify(body)).not.toContain("sensitive receiver response");
      expect(JSON.stringify(body)).not.toContain(delivery.secret);
    },
  );

  it("removes only the principal's named webhook tuple", async () => {
    remote.mutation.mockResolvedValue({ resultType: "complete" });
    const body = { name, delivery: callback };
    const res = await request(`${path}/unsubscribe`, body);
    expect(await res.json()).toEqual({ resultType: "complete" });
    const [ref, args] = remote.mutation.mock.calls[0];
    expect(getFunctionName(ref)).toBe("reportEventPublisher:unsubscribe");
    expect(args).toEqual({ ...body, projectId, reportId });
  });

  it.each<[string, unknown]>([
    [path, { name: "report.progress", delivery }],
    [path, { name, delivery: { ...delivery, secret: "not-a-signing-secret" } }],
    [
      path,
      {
        name,
        delivery: { ...delivery, url: "http://receiver.example/events" },
      },
    ],
    [path, { name, delivery, projectId }],
    [`${path}/unsubscribe`, { name, delivery }],
    [`${path}/unsubscribe`, { name, delivery: callback, id: "untrusted" }],
  ])(
    "rejects invalid subscription fields without a publisher call",
    async (url, body) => {
      const res = await request(url, body);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain(delivery.secret);
      expect(remote.action).not.toHaveBeenCalled();
      expect(remote.mutation).not.toHaveBeenCalled();
    },
  );

  it("hides reports addressed through the wrong project", async () => {
    remote.query.mockResolvedValue({ projectId: "another".padEnd(32, "0") });
    expect((await request(path, { name, delivery })).status).toBe(404);
    expect(
      (await request(`${path}/unsubscribe`, { name, delivery: callback }))
        .status,
    ).toBe(404);
    expect(remote.action).not.toHaveBeenCalled();
    expect(remote.mutation).not.toHaveBeenCalled();
  });

  it("refuses guests before reading deployment or report data", async () => {
    remote.guest.mockResolvedValue({ valid: true, guestId: "guest" });
    expect((await request(statusPath, undefined, "guest")).status).toBe(401);
    expect((await request(path, { name, delivery }, "guest")).status).toBe(401);
    expect(remote.query).not.toHaveBeenCalled();
    expect(remote.action).not.toHaveBeenCalled();
  });
});
