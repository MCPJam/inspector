import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
} from "@mcpjam/sdk";

const {
  runAppsConformanceMock,
  runProtocolConformanceMock,
  runTasksConformanceMock,
  startOAuthConformanceMock,
} = vi.hoisted(() => ({
  runAppsConformanceMock: vi.fn(),
  runProtocolConformanceMock: vi.fn(),
  runTasksConformanceMock: vi.fn(),
  startOAuthConformanceMock: vi.fn(),
}));

vi.mock("../../shared/conformance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/conformance")>()),
  runAppsConformance: runAppsConformanceMock,
  runProtocolConformance: runProtocolConformanceMock,
  runTasksConformance: runTasksConformanceMock,
  startOAuthConformance: startOAuthConformanceMock,
}));

import conformance from "../conformance.js";

function createTestApp() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as any).mcpClientManager = {
      getServerConfig: vi
        .fn()
        .mockReturnValue({ url: new URL("https://example.test/mcp") }),
      getConnectionStatus: vi.fn().mockReturnValue("connected"),
    };
    await next();
  });
  app.route("/api/mcp/conformance", conformance);
  return app;
}

function postProtocol(body: Record<string, unknown>) {
  return createTestApp().request("/api/mcp/conformance/protocol", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverId: "test-server", ...body }),
  });
}

beforeEach(() => {
  runProtocolConformanceMock.mockReset();
  runProtocolConformanceMock.mockResolvedValue({
    result: { passed: true, checks: [] },
  });
});

describe("POST /api/mcp/conformance/protocol probe tools", () => {
  it("preserves special prompt argument keys through the SDK protocol run", async () => {
    const promptArguments = JSON.parse(
      '{"__proto__":"proto-value","$locale":"en-US","año":"hola"}',
    );
    const promptOverrides = {
      "prompt-embedded-resource-uri-valid": {
        promptName: " hello-prompt ",
        arguments: promptArguments,
      },
    };
    const res = await postProtocol({ promptOverrides });

    expect(res.status).toBe(200);
    expect(runProtocolConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ promptOverrides }),
    );
    const forwardedArguments =
      runProtocolConformanceMock.mock.calls[0]?.[0]?.promptOverrides?.[
        "prompt-embedded-resource-uri-valid"
      ]?.arguments;
    expect(forwardedArguments).toEqual(promptArguments);
    if (!forwardedArguments || typeof forwardedArguments !== "object") {
      throw new Error("Expected prompt arguments to be an object");
    }
    expect(Object.keys(forwardedArguments)).toEqual([
      "__proto__",
      "$locale",
      "año",
    ]);
    expect(
      Object.getOwnPropertyDescriptor(forwardedArguments, "__proto__")?.value,
    ).toBe("proto-value");
    expect(Object.getPrototypeOf(forwardedArguments)).toBe(Object.prototype);
  });

  it("forwards the named probe tools to the protocol run", async () => {
    const res = await postProtocol({
      logProbe: {
        toolName: "emit-logs",
        arguments: { count: 2 },
        level: "info",
      },
      loggingCapabilityProbe: { toolName: "capability-logs" },
      streamNotificationsProbe: { toolName: "stream-logs" },
      missingNameHeaderErrorCodeProbe: { toolName: "hello" },
      missingNameHeaderStatusProbe: { toolName: "hello" },
      paramHeaderMismatchRejectedProbe: { toolName: "hello-region" },
      inputRequiredProbe: { toolName: "ask-user" },
      serverRequestsProbe: { toolName: "s501-ask" },
      inputRequestKeysProbe: { toolName: "s500-ask" },
      toolCallProbe: { toolName: "weather" },
    });

    expect(res.status).toBe(200);
    expect(runProtocolConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverUrl: "https://example.test/mcp",
        logProbe: {
          toolName: "emit-logs",
          arguments: { count: 2 },
          level: "info",
        },
        loggingCapabilityProbe: { toolName: "capability-logs" },
        streamNotificationsProbe: { toolName: "stream-logs" },
        missingNameHeaderErrorCodeProbe: { toolName: "hello" },
        missingNameHeaderStatusProbe: { toolName: "hello" },
        paramHeaderMismatchRejectedProbe: { toolName: "hello-region" },
        inputRequiredProbe: { toolName: "ask-user" },
        serverRequestsProbe: { toolName: "s501-ask" },
        inputRequestKeysProbe: { toolName: "s500-ask" },
        toolCallProbe: { toolName: "weather" },
      }),
    );
  });

  it("forwards the log level filtering advice's own tool", async () => {
    const res = await postProtocol({
      logProbe: { toolName: "emit-logs" },
      logLevelFilteringProbe: {
        toolName: "other-logs",
        arguments: { loud: true },
        level: "error",
      },
    });

    expect(res.status).toBe(200);
    expect(runProtocolConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        logProbe: { toolName: "emit-logs" },
        logLevelFilteringProbe: {
          toolName: "other-logs",
          arguments: { loud: true },
          level: "error",
        },
      }),
    );
  });

  it("runs without probes when none are named", async () => {
    await postProtocol({});
    const input = runProtocolConformanceMock.mock.calls[0]![0];
    expect(input.logProbe).toBeUndefined();
    expect(input.loggingCapabilityProbe).toBeUndefined();
    expect(input.streamNotificationsProbe).toBeUndefined();
    expect(input.missingNameHeaderErrorCodeProbe).toBeUndefined();
    expect(input.missingNameHeaderStatusProbe).toBeUndefined();
    expect(input.paramHeaderMismatchRejectedProbe).toBeUndefined();
    expect(input.logLevelFilteringProbe).toBeUndefined();
    expect(input.inputRequiredProbe).toBeUndefined();
    expect(input.toolCallProbe).toBeUndefined();
  });

  it.each([
    ["an empty tool name", { logProbe: { toolName: "  " } }],
    ["an unknown key", { logProbe: { toolName: "emit-logs", tool: "x" } }],
    [
      "an unknown log level",
      { logProbe: { toolName: "emit-logs", level: "loud" } },
    ],
    [
      "an unknown level on the advice's own tool",
      { logLevelFilteringProbe: { toolName: "other-logs", level: "loud" } },
    ],
    [
      "a log level on the input probe",
      { inputRequiredProbe: { toolName: "ask-user", level: "info" } },
    ],
    [
      "arguments that are not an object",
      { inputRequiredProbe: { toolName: "ask-user", arguments: [1, 2] } },
    ],
  ])("rejects a probe with %s before running anything", async (_name, body) => {
    const res = await postProtocol(body);
    expect(res.status).toBe(400);
    expect((await res.json()).success).toBe(false);
    expect(runProtocolConformanceMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/mcp/conformance/protocol advice picks", () => {
  it("forwards the picked advice, an empty list included", async () => {
    await postProtocol({ readinessIds: ["readiness-log-level-filtering"] });
    await postProtocol({ readinessIds: [] });
    await postProtocol({});

    const inputs = runProtocolConformanceMock.mock.calls.map(
      (call) => call[0].readinessIds,
    );
    expect(inputs).toEqual([["readiness-log-level-filtering"], [], undefined]);
  });

  it("rejects an unknown advice id before running anything", async () => {
    const res = await postProtocol({ readinessIds: ["readiness-made-up"] });
    expect(res.status).toBe(400);
    expect(runProtocolConformanceMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/mcp/conformance check picks", () => {
  const SUITES = [
    ["protocol", MCP_CHECK_IDS, runProtocolConformanceMock],
    ["apps", MCP_APPS_CHECK_IDS, runAppsConformanceMock],
    ["tasks", MCP_TASKS_CHECK_IDS, runTasksConformanceMock],
  ] as const;

  function post(suite: string, body: Record<string, unknown>) {
    return createTestApp().request(`/api/mcp/conformance/${suite}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverId: "test-server", ...body }),
    });
  }

  beforeEach(() => {
    for (const run of [runAppsConformanceMock, runTasksConformanceMock]) {
      run.mockReset();
      run.mockResolvedValue({ result: { checks: [] } });
    }
  });

  it.each(SUITES)("%s runs any check the suite has", async (suite, ids, run) => {
    const res = await post(suite, { checkIds: ids });
    expect(res.status).toBe(200);
    expect(run.mock.calls[0]?.[0].checkIds).toEqual(ids);
  });

  it.each(SUITES)(
    "%s refuses a check id the suite does not have",
    async (suite, _ids, run) => {
      const res = await post(suite, { checkIds: ["no-such-check"] });
      expect(res.status).toBe(400);
      expect(run).not.toHaveBeenCalled();
    },
  );
});

describe("POST /api/mcp/conformance tasks and oauth advice picks", () => {
  function post(path: string, body: Record<string, unknown>) {
    return createTestApp().request(`/api/mcp/conformance/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverId: "test-server", ...body }),
    });
  }

  beforeEach(() => {
    runTasksConformanceMock.mockReset();
    runTasksConformanceMock.mockResolvedValue({ result: { checks: [] } });
    startOAuthConformanceMock.mockReset();
    startOAuthConformanceMock.mockResolvedValue({ phase: "complete" });
  });

  it("forwards the picked Tasks advice", async () => {
    await post("tasks", {
      readinessIds: ["tasks-readiness-failed-status-message"],
    });
    expect(runTasksConformanceMock.mock.calls[0]![0].readinessIds).toEqual([
      "tasks-readiness-failed-status-message",
    ]);
  });

  it("forwards the picked OAuth advice, an empty list included", async () => {
    await post("oauth/start", {
      callbackOrigin: "http://localhost:5173",
      readinessIds: [],
    });
    expect(startOAuthConformanceMock.mock.calls[0]![0].readinessIds).toEqual(
      [],
    );
  });

  it("forwards the insufficient-scope tool and scope to the OAuth run", async () => {
    const insufficientScopeProbe = {
      toolName: "cancel_order",
      scope: "orders:write",
      arguments: { order_id: "ord_1" },
    };
    await post("oauth/start", {
      callbackOrigin: "http://localhost:5173",
      insufficientScopeProbe,
    });
    expect(
      startOAuthConformanceMock.mock.calls[0]![0].insufficientScopeProbe,
    ).toEqual(insufficientScopeProbe);
  });

  it("rejects an unknown field on the insufficient-scope probe", async () => {
    const res = await post("oauth/start", {
      callbackOrigin: "http://localhost:5173",
      insufficientScopeProbe: { toolName: "cancel_order", extra: true },
    });
    expect(res.status).toBe(400);
    expect(startOAuthConformanceMock).not.toHaveBeenCalled();
  });

  it.each([
    ["tasks", { readinessIds: ["readiness-log-level-filtering"] }],
    [
      "oauth/start",
      {
        callbackOrigin: "http://localhost:5173",
        readinessIds: ["tasks-readiness-failed-status-message"],
      },
    ],
  ])("rejects another suite's advice id on %s", async (path, body) => {
    const res = await post(path, body);
    expect(res.status).toBe(400);
    expect(runTasksConformanceMock).not.toHaveBeenCalled();
    expect(startOAuthConformanceMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/mcp/conformance/tasks task tool", () => {
  function postTasks(body: Record<string, unknown>) {
    return createTestApp().request("/api/mcp/conformance/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverId: "test-server", ...body }),
    });
  }

  beforeEach(() => {
    runTasksConformanceMock.mockReset();
    runTasksConformanceMock.mockResolvedValue({ result: { checks: [] } });
  });

  it("forwards complete per-check overrides", async () => {
    const checkOverrides = {
      "tasks-inline-result": {
        toolName: "finish",
        toolArguments: { fast: true },
      },
    };
    expect(
      (await postTasks({ toolName: "default", checkOverrides })).status,
    ).toBe(200);
    expect(runTasksConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ checkOverrides }),
    );
  });

  it("forwards a tool for every Tasks check that calls one", async () => {
    const checkOverrides = Object.fromEntries(
      MCP_TASKS_TOOL_CHECK_IDS.map((id) => [id, { toolName: "job" }]),
    );
    expect((await postTasks({ checkOverrides })).status).toBe(200);
    expect(runTasksConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ checkOverrides }),
    );
  });

  it.each([
    { unknown: { toolName: "job" } },
    { "tasks-invalid-task-id-rejected": { toolName: "job" } },
    { "tasks-inline-result": { toolName: "job", toolArguments: [] } },
  ])("rejects malformed task overrides", async (checkOverrides) => {
    expect((await postTasks({ checkOverrides })).status).toBe(400);
    expect(runTasksConformanceMock).not.toHaveBeenCalled();
  });

  it("forwards the tool, its arguments and the input answers", async () => {
    const inputResponses = {
      confirm: { action: "accept", content: { ok: true } },
    };
    const res = await postTasks({
      toolName: "long-job",
      toolArguments: { seconds: 2 },
      inputResponses,
    });

    expect(res.status).toBe(200);
    expect(runTasksConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "long-job",
        toolArguments: { seconds: 2 },
        inputResponses,
      }),
    );
  });

  it.each([
    ["answers that are not an object", { inputResponses: ["yes"] }],
    [
      "answers over the size cap",
      { inputResponses: { confirm: "x".repeat(10_001) } },
    ],
  ])("rejects %s", async (_label, body) => {
    const res = await postTasks({ toolName: "long-job", ...body });
    expect(res.status).toBe(400);
    expect(runTasksConformanceMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/mcp/conformance/apps UI tool", () => {
  const postApps = (body: Record<string, unknown>) =>
    createTestApp().request("/api/mcp/conformance/apps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverId: "test-server", ...body }),
    });

  beforeEach(() => {
    runAppsConformanceMock.mockReset();
    runAppsConformanceMock.mockResolvedValue({
      result: { passed: true, checks: [] },
    });
  });

  it("passes the named UI tool to the run as its tool call", async () => {
    const res = await postApps({
      uiToolResultProbe: { toolName: "show_chart", arguments: { range: "week" } },
    });

    expect(res.status).toBe(200);
    expect(runAppsConformanceMock.mock.calls[0]?.[0]?.fixtures).toEqual({
      toolCalls: [{ toolName: "show_chart", arguments: { range: "week" } }],
    });
  });

  it("names no tool call when no UI tool is named", async () => {
    const res = await postApps({});

    expect(res.status).toBe(200);
    expect(runAppsConformanceMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "fixtures",
    );
  });

  it("rejects a UI tool pick with a blank name", async () => {
    const res = await postApps({ uiToolResultProbe: { toolName: " " } });

    expect(res.status).toBe(400);
    expect(runAppsConformanceMock).not.toHaveBeenCalled();
  });
});
