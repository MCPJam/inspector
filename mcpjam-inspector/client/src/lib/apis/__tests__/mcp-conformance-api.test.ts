import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock config for local mode
vi.mock("@/lib/config", () => ({
  HOSTED_MODE: false,
}));

// mcp-conformance-api's `localPost` uses `authFetch` under the hood, not
// `global.fetch`. Route the mock through the same `fetchMock` so tests can
// configure responses in one place via `fetchMock.mockResolvedValue(...)`.
vi.mock("@/lib/session-token", () => ({
  authFetch: (path: string, init?: RequestInit) =>
    (global.fetch as unknown as (...args: unknown[]) => Promise<Response>)(
      path,
      init,
    ),
}));

// Mock web context
vi.mock("@/lib/apis/web/context", () => ({
  buildServerRequest: vi.fn(() => ({
    projectId: "ws-1",
    serverId: "srv-1",
  })),
}));

vi.mock("@/lib/apis/web/base", () => ({
  webPost: vi.fn(),
}));

// Track fetch calls
const fetchMock = vi.fn();
global.fetch = fetchMock;

import {
  runProtocolConformance,
  runEventsConformanceApi,
  runAppsConformance,
  runTasksConformance,
  startOAuthConformance,
  submitOAuthConformanceCode,
  completeOAuthConformance,
} from "../mcp-conformance-api";

beforeEach(() => {
  fetchMock.mockReset();
});

describe("runProtocolConformance (local)", () => {
  it("calls local protocol endpoint with serverId", async () => {
    const mockResult = {
      success: true,
      result: {
        passed: true,
        serverUrl: "http://localhost:3000",
        checks: [],
        summary: "0/0 checks passed",
        durationMs: 100,
        categorySummary: {},
      },
    };

    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResult),
    });

    const result = await runProtocolConformance("my-server");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp/conformance/protocol",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ serverId: "my-server" }),
      }),
    );

    expect(result.success).toBe(true);
  });

  it("forwards the selected prompt override in the protocol request", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true, result: {} }),
    });
    const options = {
      protocolVersion: "2025-11-25" as const,
      promptOverrides: {
        "prompt-embedded-resource-uri-valid": {
          promptName: " hello-prompt ",
          arguments: { name: "Ada" },
        },
      },
    };

    await runProtocolConformance("my-server", options);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp/conformance/protocol",
      expect.objectContaining({
        body: JSON.stringify({
          serverId: "my-server",
          protocolVersion: "2025-11-25",
          promptOverrides: {
            "prompt-embedded-resource-uri-valid": {
              promptName: " hello-prompt ",
              arguments: { name: "Ada" },
            },
          },
        }),
      }),
    );
  });

  it("throws on error response", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: "Server not connected" }),
    });

    await expect(runProtocolConformance("bad-server")).rejects.toThrow(
      "Server not connected",
    );
  });
});

describe("runAppsConformance (local)", () => {
  it("calls local apps endpoint with serverId", async () => {
    const mockResult = {
      success: true,
      result: {
        passed: false,
        target: "http://localhost:3000",
        checks: [],
        summary: "0/0",
        durationMs: 50,
        categorySummary: {},
        discovery: {
          toolCount: 0,
          uiToolCount: 0,
          listedResourceCount: 0,
          listedUiResourceCount: 0,
          checkedUiResourceCount: 0,
        },
      },
    };

    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResult),
    });

    const result = await runAppsConformance("my-server");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp/conformance/apps",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ serverId: "my-server" }),
      }),
    );

    expect(result.success).toBe(true);
  });
});

it("sends the Apps UI tool to the local apps endpoint", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ success: true, result: {} }),
  });
  const uiToolResultProbe = { toolName: "show_chart", arguments: { range: "week" } };

  await runAppsConformance("my-server", { uiToolResultProbe });

  expect(fetchMock).toHaveBeenCalledWith(
    "/api/mcp/conformance/apps",
    expect.objectContaining({
      body: JSON.stringify({ serverId: "my-server", uiToolResultProbe }),
    }),
  );
});

describe("startOAuthConformance (local)", () => {
  it("sends oauth start with profile and options", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          phase: "authorization_needed",
          sessionId: "session-1",
          authorizationUrl: "https://auth.example.com/authorize",
          completedSteps: [],
        }),
    });

    const result = await startOAuthConformance({
      serverNameOrId: "oauth-server",
      oauthProfile: {
        serverUrl: "https://oauth-server.com",
        protocolVersion: "2025-11-25",
      },
      callbackOrigin: "http://localhost:5173",
    });

    expect(result.phase).toBe("authorization_needed");
    expect(result.sessionId).toBe("session-1");

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.serverId).toBe("oauth-server");
    expect(sentBody.callbackOrigin).toBe("http://localhost:5173");
  });
});

describe("submitOAuthConformanceCode (local)", () => {
  it("submits code to authorize endpoint", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });

    await submitOAuthConformanceCode({
      sessionId: "session-1",
      code: "auth-code-123",
      state: "state-abc",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp/conformance/oauth/authorize",
      expect.objectContaining({ method: "POST" }),
    );

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.sessionId).toBe("session-1");
    expect(sentBody.code).toBe("auth-code-123");
    expect(sentBody.state).toBe("state-abc");
  });
});

describe("completeOAuthConformance (local)", () => {
  it("polls complete endpoint", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          phase: "pending",
          completedSteps: [{ step: "metadata_discovery", status: "passed" }],
        }),
    });

    const result = await completeOAuthConformance("session-1");

    expect(result.phase).toBe("pending");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp/conformance/oauth/complete",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

for (const [suite, run] of [
  ["apps", runAppsConformance],
  ["tasks", runTasksConformance],
] as const) {
  it(`sends ${suite}'s resolved protocol to the local route`, async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, result: {} }),
    });
    await run("target", { protocolVersion: "2025-06-18" });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/mcp/conformance/${suite}`,
      expect.objectContaining({
        body: JSON.stringify({
          serverId: "target",
          protocolVersion: "2025-06-18",
        }),
      }),
    );
  });
}

it("defaults the selected limit while preserving remaining budget and cancellation in local mode", async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
  const controller = new AbortController();
  await runProtocolConformance("my-server", { remainingRunTimeoutMs: 1200, signal: controller.signal });
  expect(fetchMock).toHaveBeenCalledWith("/api/mcp/conformance/protocol", expect.objectContaining({
    signal: controller.signal,
    body: JSON.stringify({ serverId: "my-server", runTimeoutSeconds: 300, remainingRunTimeoutMs: 1200 }),
  }));
});

it("sends the remaining Events budget and reads completed checks before the result", async () => {
  const onCheckStart = vi.fn();
  const onCheckComplete = vi.fn();
  const onTriggerUpdate = vi.fn();
  const partial = { checks: [{ id: "events-3", status: "passed" }] };
  const result = { ...partial, outcome: "incomplete", timedOut: true };
  const first = { groupId: "events-3_1", status: "started" };
  const completed = { ...first, status: "completed" };
  const second = { groupId: "events-3_2", status: "started" };
  const frames = [
    { started: "events-3" }, { triggers: [first] },
    { triggers: [completed] }, { triggers: [second] }, { partial }, { result },
  ].map((data) => `data: ${JSON.stringify(data)}\n\n`);
  fetchMock.mockResolvedValue(new Response(frames.join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  }));
  const response = await runEventsConformanceApi("srv", {
    runTimeoutSeconds: 7, remainingRunTimeoutMs: 3_500, onCheckStart, onCheckComplete, onTriggerUpdate,
  });
  const [path, init] = fetchMock.mock.calls[0];
  expect(path).toBe("/api/mcp/conformance/events");
  expect(init.headers.Accept).toBe("text/event-stream");
  expect(JSON.parse(init.body)).toEqual({
    serverId: "srv", runTimeoutSeconds: 7, remainingRunTimeoutMs: 3_500,
  });
  expect(onCheckStart).toHaveBeenCalledWith("events-3");
  expect(onTriggerUpdate).toHaveBeenLastCalledWith([completed, second]);
  expect(onCheckComplete).toHaveBeenCalledWith(partial);
  expect(response).toEqual({ success: true, result });
});

it("warns before retrying a dropped Events stream without repeating triggers", async () => {
  fetchMock.mockResolvedValue(new Response("data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  }));

  await expect(
    runEventsConformanceApi("srv", { onCheckStart: vi.fn() }),
  ).rejects.toThrow("Review the triggers before running it again.");
  expect(fetchMock).toHaveBeenCalledOnce();
});
