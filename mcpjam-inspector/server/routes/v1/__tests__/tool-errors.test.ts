import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";

/**
 * `GET /projects/:projectId/tool-errors`. Convex is mocked: what is pinned
 * here is which functions the route calls with what, how the schema
 * fragments become JSON, and how answers and refusals become v1 responses.
 */

const { queryMock, actionMock, delegated } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  actionMock: vi.fn(),
  delegated: { organizationId: undefined as string | undefined },
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    action(...args: unknown[]) {
      return actionMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
  getDelegatedOrganizationId: () => delegated.organizationId,
}));

import toolErrors from "../tool-errors.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = `/api/v1/projects/${PROJECT}/tool-errors`;

function get(query: string) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", toolErrors);
  return app.request(`${BASE}${query}`);
}

const PAGE = {
  run: { kind: "swarm", id: "sr_1" },
  groups: [
    {
      client: {
        id: "target_codex",
        name: "Codex",
        model: null,
        harness: "codex",
      },
      server: "srv_records",
      tool: "list_records",
      stoppedAt: "tool",
      cause: "agent_arguments",
      basis: "stored_schema",
      calls: 3,
      sessions: 2,
      recovered: 2,
      arguments: [
        { path: "limit", advertisedJson: '{"type":"integer","maximum":100}' },
        { path: "filter", advertisedTruncated: true },
      ],
      example: {
        sessionId: "s_1",
        toolCallId: "call_1",
        turn: 0,
        arguments: '{"limit":500}',
        error: "limit is too big",
        reachedServer: true,
      },
    },
  ],
  groupsOmitted: 0,
  coverage: {
    sessionsTotal: 3,
    sessionsRead: 3,
    sessionsUnreadable: 0,
    failedCalls: 3,
    unknownToolCalls: 0,
    complete: true,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  delegated.organizationId = undefined;
  vi.stubEnv("CONVEX_URL", "https://test.convex.cloud");
  queryMock.mockResolvedValue({ organizationId: "org_1" });
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /projects/:projectId/tool-errors", () => {
  it("reads one page and returns each schema fragment as JSON", async () => {
    actionMock.mockResolvedValue({ ...PAGE, nextCursor: "c2" });
    const response = await get("?swarmRunId=sr_1&sessionLimit=50&cursor=c1");
    expect(response.status).toBe(200);
    expect(queryMock).toHaveBeenCalledWith("projects:getProjectCapabilities", {
      projectId: PROJECT,
    });
    expect(actionMock).toHaveBeenCalledWith("toolErrors:getToolErrors", {
      projectId: PROJECT,
      swarmRunId: "sr_1",
      cursor: "c1",
      sessionLimit: 50,
    });
    const body = await response.json();
    expect(body.groups[0].arguments).toEqual([
      { path: "limit", advertised: { type: "integer", maximum: 100 } },
      { path: "filter", advertisedTruncated: true },
    ]);
    expect(body.example).toBeUndefined();
    expect(body.groups[0].example.arguments).toBe('{"limit":500}');
    expect(body.nextCursor).toBe("c2");
    expect(body.coverage.complete).toBe(true);
  });

  it("reads an eval run", async () => {
    actionMock.mockResolvedValue({ ...PAGE, run: { kind: "eval", id: "r" } });
    const response = await get("?evalRunId=r");
    expect(response.status).toBe(200);
    expect(actionMock).toHaveBeenCalledWith("toolErrors:getToolErrors", {
      projectId: PROJECT,
      evalRunId: "r",
    });
  });

  it.each([
    "",
    "?swarmRunId=sr_1&evalRunId=r",
    "?swarmRunId=sr_1&sessionLimit=201",
  ])("answers 400 for %j without calling the backend", async (query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown run", async () => {
    actionMock.mockResolvedValue(null);
    const response = await get("?swarmRunId=sr_missing");
    expect(response.status).toBe(404);
    expect((await response.json()).message).toBe("Run not found");
  });

  it("answers 404 for a project outside the key's organization", async () => {
    delegated.organizationId = "org_other";
    const response = await get("?swarmRunId=sr_1");
    expect(response.status).toBe(404);
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("answers 400 with the backend's words for a cursor it did not issue", async () => {
    actionMock.mockRejectedValue(
      new ConvexError({
        code: "INVALID_CURSOR",
        message: "This cursor is not from this eval run's tool errors.",
      }),
    );
    const response = await get("?evalRunId=r&cursor=bad");
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.message).toBe(
      "This cursor is not from this eval run's tool errors.",
    );
    expect(body.details).toEqual({ code: "INVALID_CURSOR" });
  });

  it("answers 400 for an empty cursor instead of restarting at page 1", async () => {
    const response = await get("?swarmRunId=sr_1&cursor=");
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.details).toEqual({ code: "INVALID_CURSOR" });
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("does not answer 404 when the read itself breaks", async () => {
    actionMock.mockRejectedValue(new Error("Server Error"));
    const response = await get("?swarmRunId=sr_1");
    expect(response.status).not.toBe(404);
    expect(response.status).toBeGreaterThanOrEqual(500);
  });
});
