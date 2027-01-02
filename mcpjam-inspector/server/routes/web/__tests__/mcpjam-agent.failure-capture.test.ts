/**
 * Ask MCPJam's route-level failures reach Sentry, classified: the turn's own
 * throws, and our docs server failing its preflight. The protocol docs server
 * is a third party's, and its preflight degrading the turn is not ours.
 */
import { enableMockTelemetry } from "../../../test/support/mock-telemetry.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const { streamWebChatTurnMock, listToolsMock } = vi.hoisted(() => ({
  streamWebChatTurnMock: vi.fn(),
  listToolsMock: vi.fn(async (_serverId?: unknown) => ({ tools: [] })),
}));

vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock("@mcpjam/sdk", async () => {
  const actual =
    await vi.importActual<typeof import("@mcpjam/sdk")>("@mcpjam/sdk");
  return {
    ...actual,
    isMCPAuthError: vi.fn().mockReturnValue(false),
    MCPClientManager: vi.fn().mockImplementation(function () {
      return {
        disconnectAllServers: vi.fn(),
        listTools: listToolsMock,
      };
    }),
  };
});

vi.mock("../../../utils/web-chat-turn.js", () => ({
  streamWebChatTurn: streamWebChatTurnMock,
}));

vi.mock("../apps.js", () => ({ default: new Hono() }));

import * as Sentry from "@sentry/node";
import { createWebTestApp, postJson } from "./helpers/test-app.js";
import { WebRouteError, ErrorCode } from "../errors.js";
import { MCPJAM_AGENT_FAILURE_CAPTURE } from "../../../utils/agent-failure-capture.js";

enableMockTelemetry();

const captureException = vi.mocked(Sentry.captureException);

const BODY = {
  messages: [{ role: "user", content: "hi" }],
  model: { id: "openai/gpt-5.6-luna", provider: "openai", name: "Luna" },
  chatSessionId: "agent-session-1",
  projectId: "project-1",
};

async function post() {
  const { app, token } = createWebTestApp();
  return postJson(app, "/api/web/mcpjam-agent", BODY, token);
}

function context(index = 0) {
  return captureException.mock.calls[index]?.[1] as {
    tags: Record<string, string>;
    fingerprint?: string[];
    level?: string;
  };
}

describe("mcpjam-agent route failure capture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listToolsMock.mockImplementation(async () => ({ tools: [] }));
    streamWebChatTurnMock.mockResolvedValue(
      new Response("ok", { status: 200 }),
    );
  });

  it("gives every turn the agent's capture rule", async () => {
    await post();
    const args = streamWebChatTurnMock.mock.calls[0]![0];
    expect(args.runtime.failureCapture).toBe(MCPJAM_AGENT_FAILURE_CAPTURE);
  });

  it("captures our docs server failing preflight: warning, incident", async () => {
    listToolsMock.mockImplementation(async (serverId?: unknown) => {
      if (serverId === "mcpjam-docs") throw new Error("docs unreachable");
      return { tools: [] };
    });

    const response = await post();

    expect(response.status).toBe(200);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(context().level).toBe("warning");
    expect(context().tags).toMatchObject({
      surface: "mcpjam_agent",
      page_class: "incident",
    });
    expect(context().fingerprint).toContain("server:mcpjam-docs");
  });

  it("does not capture the protocol docs server failing preflight", async () => {
    listToolsMock.mockImplementation(async (serverId?: unknown) => {
      if (serverId === "mcp-spec") throw new Error("upstream unreachable");
      return { tools: [] };
    });
    await post();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("captures a turn that throws before streaming, whatever its origin", async () => {
    streamWebChatTurnMock.mockRejectedValue(
      new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "Server missing CONVEX_HTTP_URL configuration",
      ),
    );

    const response = await post();

    expect(response.status).toBe(500);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(context().tags).toMatchObject({
      surface: "mcpjam_agent",
      page_class: "incident",
    });
  });

  // HONO-8W: a turn sent with a project from an org the caller is not in. The
  // backend refuses the org model config; that is access control working.
  it("answers a project the caller cannot access 403 FORBIDDEN, as routine", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example/");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json(
        {
          ok: false,
          code: "project_access_refused",
          error: "Not a member of this project",
        },
        { status: 403 },
      ),
    );
    try {
      const response = await post();
      const body = (await response.json()) as {
        code?: string;
        details?: Record<string, unknown>;
      };

      expect(response.status).toBe(403);
      expect(body.code).toBe("FORBIDDEN");
      expect(body.details).toEqual({ code: "project_access_refused" });
      expect(streamWebChatTurnMock).not.toHaveBeenCalled();
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(context().tags.page_class).toBe("routine");
      expect(context().level).toBe("warning");
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  // A code-less 403 can be a failed membership read on the backend: ours.
  it("pages on a code-less 403 from the org model config", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example/");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json(
        { ok: false, error: "Not a member of this project" },
        { status: 403 },
      ),
    );
    try {
      const response = await post();

      expect(streamWebChatTurnMock).not.toHaveBeenCalled();
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(context().tags.page_class).toBe("incident");
      expect(response.status).toBe(500);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("does not capture a turn whose caller left: the user pressing Stop", async () => {
    const caller = new AbortController();
    streamWebChatTurnMock.mockImplementation(async () => {
      // `@hono/node-server` aborts the request's signal with this string.
      caller.abort("Client connection prematurely closed.");
      throw new WebRouteError(500, ErrorCode.INTERNAL_ERROR, "aborted");
    });
    const { app, token } = createWebTestApp();

    await app.request("/api/web/mcpjam-agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(BODY),
      signal: caller.signal,
    });

    expect(captureException).not.toHaveBeenCalled();
  });

  it("captures a deliberate 4xx the origin policy would decline, as routine", async () => {
    streamWebChatTurnMock.mockRejectedValue(
      new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "bad history"),
    );

    const response = await post();

    expect(response.status).toBe(400);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(context().tags.page_class).toBe("routine");
    expect(context().level).toBe("warning");
  });
});
