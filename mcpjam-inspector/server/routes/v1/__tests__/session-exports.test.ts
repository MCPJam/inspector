/**
 * Session export routes: request and read, each able to wait up to 25 seconds
 * for the export to finish, with the backend's refusals mapped to v1 errors
 * that keep what a caller acts on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { Hono } from "hono";

const queryMock = vi.fn();
const mutationMock = vi.fn();
const delegatedOrganizationMock = vi.fn<() => string | undefined>();

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    mutation(...args: unknown[]) {
      return mutationMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
  getDelegatedOrganizationId: () => delegatedOrganizationMock(),
}));

import sessionExports from "../session-exports.js";
import { v1OnError } from "../envelope.js";
import { isGuestAllowedV1Request } from "../guest-allowed-paths.js";

const PROJECT = "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx";
const EXPORTS = `/api/v1/projects/${PROJECT}/session-exports`;
const EXPORT = `${EXPORTS}/exp1`;

const REQUESTED = {
  exportId: "exp1",
  status: "running",
  reused: false,
  createdAt: 1,
};

const RUNNING = {
  exportId: "exp1",
  status: "running",
  selection: { kind: "swarmRun", swarmRunId: "sr1" },
  sessionCount: null,
  exportedCount: 0,
  skippedCount: 0,
  skipped: [],
  totalBytes: 0,
  error: null,
  createdAt: 1,
  readyAt: null,
  expiresAt: null,
};

const READY = {
  ...RUNNING,
  status: "ready",
  sessionCount: 3,
  exportedCount: 2,
  skippedCount: 1,
  skipped: [{ sessionId: "s3", reason: "transcript_unavailable" }],
  totalBytes: 20,
  parts: [
    {
      index: 0,
      url: "https://deployment.test/web/artifact?t=part0",
      bytes: 20,
      sessionCount: 2,
      expiresAt: 9,
    },
  ],
  readyAt: 5,
  expiresAt: 6,
};

function app() {
  const root = new Hono();
  root.onError(v1OnError);
  root.route("/api/v1", sessionExports);
  return root;
}

/** Answer `request` with REQUESTED, and each `get` with the next row. */
function backendAnswers(...rows: unknown[]) {
  mutationMock.mockImplementation(async (name: unknown) => {
    if (String(name) === "sessionExports:request") return REQUESTED;
    if (String(name) === "sessionExports:get") {
      return rows.length > 1 ? rows.shift() : rows[0];
    }
    throw new Error(`unexpected mutation ${String(name)}`);
  });
}

function refuseWith(data: Record<string, unknown>) {
  mutationMock.mockRejectedValue(new ConvexError(data));
}

function post(body: unknown) {
  return app().request(EXPORTS, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function getCalls() {
  return mutationMock.mock.calls.filter(
    ([name]) => String(name) === "sessionExports:get",
  );
}

beforeEach(() => {
  vi.stubEnv("CONVEX_URL", "https://convex.test");
  vi.clearAllMocks();
  delegatedOrganizationMock.mockReturnValue(undefined);
  queryMock.mockImplementation(async (name: unknown) => {
    if (String(name) === "projects:getProjectCapabilities") {
      return { projectId: PROJECT, organizationId: "org-a" };
    }
    throw new Error(`unexpected query ${String(name)}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST …/session-exports and GET …/session-exports/:exportId", () => {
  it("answers 202 while the export runs, then 200 with its links", async () => {
    backendAnswers(RUNNING);
    const requested = await post({ swarmRunId: "sr1" });
    expect(requested.status).toBe(202);
    expect(await requested.json()).toEqual({ ...RUNNING, reused: false });
    expect(mutationMock).toHaveBeenCalledWith("sessionExports:request", {
      projectId: PROJECT,
      swarmRunId: "sr1",
    });

    backendAnswers(READY);
    const read = await app().request(EXPORT);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(READY);
    expect(mutationMock).toHaveBeenCalledWith("sessionExports:get", {
      projectId: PROJECT,
      exportId: "exp1",
    });
  });

  it("answers 200 for a failed export, with its error", async () => {
    const failed = {
      ...RUNNING,
      status: "failed",
      error: {
        code: "export_too_large",
        message: "Export a smaller selection.",
      },
      expiresAt: 6,
    };
    backendAnswers(failed);
    const res = await app().request(EXPORT);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "failed",
      error: failed.error,
    });
  });

  it("publishes only the fields it names", async () => {
    backendAnswers({
      ...READY,
      requestedBy: "user1",
      skipped: [{ iterationId: "it1", reason: "no_session", internal: true }],
    });
    const body = (await (await app().request(EXPORT)).json()) as Record<
      string,
      unknown
    >;
    expect(body).not.toHaveProperty("requestedBy");
    expect(body.skipped).toEqual([
      { iterationId: "it1", reason: "no_session" },
    ]);
  });

  it("puts the links before the two long lists, for readers that keep only the start", async () => {
    backendAnswers(READY);
    const keys = Object.keys(
      (await (await post({ swarmRunId: "sr1" })).json()) as object,
    );
    expect(keys.slice(0, 3)).toEqual(["exportId", "status", "reused"]);
    expect(keys.indexOf("parts")).toBeLessThan(keys.indexOf("selection"));
    expect(keys.slice(-2)).toEqual(["selection", "skipped"]);
  });

  it("waits on the POST, polling about once a second until the export is ready", async () => {
    vi.useFakeTimers();
    backendAnswers(RUNNING, RUNNING, READY);
    const pending = post({ sessionIds: ["s1", "s2", "s3"], waitSeconds: 25 });
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...READY, reused: false });
    expect(getCalls()).toHaveLength(3);
    expect(mutationMock).toHaveBeenCalledWith("sessionExports:request", {
      projectId: PROJECT,
      sessionIds: ["s1", "s2", "s3"],
    });
  });

  it("stops waiting when waitSeconds pass and answers 202", async () => {
    vi.useFakeTimers();
    backendAnswers(RUNNING);
    const pending = app().request(`${EXPORT}?waitSeconds=3`);
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await pending;

    expect(res.status).toBe(202);
    expect(getCalls()).toHaveLength(4);
  });

  it("reads once when waitSeconds is absent or 0", async () => {
    backendAnswers(RUNNING);
    expect((await app().request(EXPORT)).status).toBe(202);
    expect((await post({ evalRunId: "run1", waitSeconds: 0 })).status).toBe(
      202,
    );
    expect(getCalls()).toHaveLength(2);
  });

  it.each([
    ["no selection", {}],
    ["two selections", { swarmRunId: "sr1", evalRunId: "run1" }],
    ["an empty session list", { sessionIds: [] }],
    [
      "more than 500 sessions",
      { sessionIds: Array.from({ length: 501 }, (_, index) => `s${index}`) },
    ],
    ["waitSeconds over 25", { swarmRunId: "sr1", waitSeconds: 26 }],
    ["a fractional waitSeconds", { swarmRunId: "sr1", waitSeconds: 1.5 }],
    ["an unknown field", { swarmRunId: "sr1", destination: "s3" }],
    ["malformed JSON", "{not json"],
  ])("400s on %s before asking the backend", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(
      "VALIDATION_ERROR",
    );
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("names the rule when the selection is wrong", async () => {
    const res = await post({ swarmRunId: "sr1", sessionIds: ["s1"] });
    expect(((await res.json()) as { message: string }).message).toBe(
      "Name exactly one of swarmRunId, evalRunId or sessionIds.",
    );
  });

  it.each(["26", "abc", "-1", "2.5"])(
    "400s on waitSeconds=%s before asking the backend",
    async (value) => {
      const res = await app().request(`${EXPORT}?waitSeconds=${value}`);
      expect(res.status).toBe(400);
      expect(mutationMock).not.toHaveBeenCalled();
    },
  );
});

describe("refusals", () => {
  it("keeps the listed session ids that were not found", async () => {
    refuseWith({
      code: "NOT_FOUND",
      message: "2 of the listed sessions weren't found in this project.",
      sessionIds: ["s1", "s2"],
    });
    const res = await post({ sessionIds: ["s1", "s2", "s3"] });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "NOT_FOUND",
      message: "2 of the listed sessions weren't found in this project.",
      details: { sessionIds: ["s1", "s2"] },
    });
  });

  it("passes the requester-only 404 through with the backend's words", async () => {
    refuseWith({
      code: "NOT_FOUND",
      message:
        "Export not found. It may have expired; exports are kept for 24 hours. Request a new one.",
    });
    const res = await app().request(EXPORT);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "NOT_FOUND",
      message:
        "Export not found. It may have expired; exports are kept for 24 hours. Request a new one.",
    });
  });

  it("keeps run_not_finished on a conflict", async () => {
    refuseWith({
      code: "CONFLICT",
      message:
        "This swarm run is still running. Request the export once it finishes.",
      reason: "run_not_finished",
    });
    const res = await post({ swarmRunId: "sr1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      code: "CONFLICT",
      message:
        "This swarm run is still running. Request the export once it finishes.",
      details: { reason: "run_not_finished" },
    });
  });

  it("answers 429 with Retry-After when exports are rate limited", async () => {
    refuseWith({
      code: "rate_limited",
      message:
        "3 exports are already building in this project. Wait for one to finish and try again.",
      retryAfterMs: 30_000,
    });
    const res = await post({ swarmRunId: "sr1" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(await res.json()).toMatchObject({
      code: "RATE_LIMITED",
      details: { retryAfterMs: 30_000 },
    });
  });

  it("answers 400 for the backend's own validation", async () => {
    refuseWith({
      code: "VALIDATION",
      message: "Name exactly one of swarmRunId, evalRunId or sessionIds.",
    });
    const res = await post({ swarmRunId: "sr1" });
    expect(res.status).toBe(400);
  });

  it("answers 401 for the sign-in refusal", async () => {
    refuseWith({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to use Session export.",
    });
    const res = await post({ swarmRunId: "sr1" });
    expect(res.status).toBe(401);
  });
});

describe("project preflight", () => {
  it("404s a project the caller cannot see before asking for an export", async () => {
    queryMock.mockResolvedValue(null);
    expect((await post({ swarmRunId: "sr1" })).status).toBe(404);
    expect((await app().request(EXPORT)).status).toBe(404);
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("404s another organization's project for an organization-scoped key", async () => {
    delegatedOrganizationMock.mockReturnValue("org-b");
    const res = await post({ swarmRunId: "sr1" });
    expect(res.status).toBe(404);
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("lets an organization-scoped key reach its own organization's project", async () => {
    delegatedOrganizationMock.mockReturnValue("org-a");
    backendAnswers(RUNNING);
    expect((await post({ swarmRunId: "sr1" })).status).toBe(202);
  });

  it("404s a malformed project id without reading it", async () => {
    const res = await app().request(
      "/api/v1/projects/not-an-id/session-exports/exp1",
    );
    expect(res.status).toBe(404);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", EXPORTS],
    ["GET", EXPORT],
  ])("keeps %s %s guest-closed", (method, path) => {
    expect(isGuestAllowedV1Request(method, path)).toBe(false);
  });
});

describe("exports written to an export destination", () => {
  const MANIFEST = "mcp/mcpjam/p/exp1/manifest.json";
  const IN_BUCKET = {
    ...READY,
    destinationId: "dest1",
    manifestKey: MANIFEST,
    skipped: [{ sessionId: "s3", reason: "private_session" }],
    parts: [
      {
        index: 0,
        objectKey: "mcp/mcpjam/p/exp1/part-00000.jsonl",
        bytes: 20,
        sessionCount: 2,
      },
    ],
  };

  it("passes the destination on and answers with object keys, no links", async () => {
    backendAnswers(IN_BUCKET);
    const res = await post({
      sessionIds: ["s1", "s3"],
      destinationId: "dest1",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      destinationId: "dest1",
      manifestKey: MANIFEST,
      parts: [IN_BUCKET.parts[0]],
      skipped: [{ sessionId: "s3", reason: "private_session" }],
    });
    expect(JSON.stringify(body.parts)).not.toMatch(/url|expiresAt/);
    expect(mutationMock).toHaveBeenCalledWith("sessionExports:request", {
      projectId: PROJECT,
      sessionIds: ["s1", "s3"],
      destinationId: "dest1",
    });
  });

  it("answers a manifest key of null while the export builds", async () => {
    backendAnswers({ ...RUNNING, destinationId: "dest1", manifestKey: null });
    const body = (await (await app().request(EXPORT)).json()) as object;
    expect(body).toMatchObject({ destinationId: "dest1", manifestKey: null });
  });

  it("keeps destination_disabled on a conflict", async () => {
    refuseWith({
      code: "CONFLICT",
      message: "This export destination is disabled. Enable it and try again.",
      reason: "destination_disabled",
    });
    const res = await post({ swarmRunId: "sr1", destinationId: "dest1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      details: { reason: "destination_disabled" },
    });
  });
});
