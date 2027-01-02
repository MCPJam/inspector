import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockMcpClientManager,
  createTestApp,
  postJson,
  expectJson,
  sampleData,
  type MockMCPClientManager,
} from "./helpers/index.js";
import type { Hono } from "hono";
import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { parseChallengeHeader } from "@mcpjam/sdk";
import { recordConnectionEffectiveAuth } from "../../../utils/connection-effective-auth.js";

const mockBroadcastElicitation = vi.hoisted(() => vi.fn());
vi.mock("../elicitation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../elicitation.js")>()),
  broadcastElicitation: mockBroadcastElicitation,
}));

describe("POST /api/mcp/tools/list", () => {
  let manager: MockMCPClientManager;
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createMockMcpClientManager({
      listTools: vi.fn().mockResolvedValue({
        tools: [sampleData.tools.echo, sampleData.tools.readFile],
      }),
      listServers: vi.fn().mockReturnValue(["test-server"]),
    });
    app = createTestApp(manager, "tools");
  });

  describe("validation", () => {
    it("returns 400 when serverId is missing", async () => {
      const res = await postJson(app, "/api/mcp/tools/list", {});
      const { status, data } = await expectJson(res);

      expect(status).toBe(400);
      expect(data.error).toBe("serverId is required");
    });
  });

  describe("success cases", () => {
    it("returns tools list for connected server", async () => {
      const res = await postJson(app, "/api/mcp/tools/list", {
        serverId: "test-server",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(200);
      expect(data.tools).toHaveLength(2);
      expect(data.tools[0].name).toBe("echo");
      expect(data.tools[1].name).toBe("read_file");
    });

    it("returns toolsMetadata from the manager", async () => {
      manager.getAllToolsMetadata.mockReturnValue({
        echo: { executionCount: 5 },
      });

      const res = await postJson(app, "/api/mcp/tools/list", {
        serverId: "test-server",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(200);
      expect(data.toolsMetadata).toEqual({ echo: { executionCount: 5 } });
    });

    it("normalizes serverId case-insensitively", async () => {
      manager.listServers.mockReturnValue(["Test-Server"]);

      const res = await postJson(app, "/api/mcp/tools/list", {
        serverId: "test-server",
      });

      expect(res.status).toBe(200);
      expect(manager.listTools).toHaveBeenCalledWith(
        "Test-Server",
        undefined,
        undefined,
      );
    });
  });

  describe("error handling", () => {
    it("returns 500 when listTools fails", async () => {
      manager.listTools.mockRejectedValue(new Error("Server disconnected"));

      const res = await postJson(app, "/api/mcp/tools/list", {
        serverId: "test-server",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(500);
      expect(data.error).toBe("Server disconnected");
    });
  });
});

describe("POST /api/mcp/tools/execute", () => {
  let manager: MockMCPClientManager;
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createMockMcpClientManager({
      executeTool: vi.fn().mockResolvedValue({
        content: [{ type: "text", text: "Tool executed successfully" }],
      }),
      getClient: vi.fn().mockReturnValue({}),
      listServers: vi.fn().mockReturnValue(["test-server"]),
    });
    app = createTestApp(manager, "tools");
  });

  describe("validation", () => {
    it("returns 400 when serverId is missing", async () => {
      const res = await postJson(app, "/api/mcp/tools/execute", {
        toolName: "echo",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(400);
      expect(data.error).toBe("serverId is required");
    });

    it("returns 400 when toolName is missing", async () => {
      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(400);
      expect(data.error).toBe("toolName is required");
    });

    it("returns 400 when server is not connected", async () => {
      manager.getManagedClient.mockReturnValue(undefined);

      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "disconnected-server",
        toolName: "echo",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(400);
      expect(data.error).toBe("Server 'disconnected-server' is not connected");
    });
  });

  describe("success cases", () => {
    it("executes tool and returns completed result", async () => {
      manager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "Hello, World!" }],
      });

      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "echo",
        parameters: { message: "Hello, World!" },
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(200);
      expect(data.status).toBe("completed");
      expect(data.result.content[0].text).toBe("Hello, World!");
      expect(typeof data.durationMs).toBe("number");
      expect(data.durationMs).toBeGreaterThanOrEqual(0);

      expect(manager.executeTool).toHaveBeenCalledWith(
        "test-server",
        "echo",
        { message: "Hello, World!" },
        undefined,
        undefined,
      );
    });

    it("executes tool with default empty parameters", async () => {
      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "no-args-tool",
      });

      expect(res.status).toBe(200);
      expect(manager.executeTool).toHaveBeenCalledWith(
        "test-server",
        "no-args-tool",
        {},
        undefined,
        undefined,
      );
    });

    it("passes taskOptions when provided", async () => {
      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "long-running",
        parameters: {},
        taskOptions: { ttl: 30000 },
      });

      expect(res.status).toBe(200);
      expect(manager.executeTool).toHaveBeenCalledWith(
        "test-server",
        "long-running",
        {},
        undefined,
        { ttl: 30000 },
      );
    });

    it("sets and clears elicitation handler", async () => {
      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "echo",
        parameters: {},
      });

      expect(res.status).toBe(200);
      expect(manager.setElicitationHandler).toHaveBeenCalledWith(
        "test-server",
        expect.any(Function),
      );
      expect(manager.clearElicitationHandler).toHaveBeenCalledWith(
        "test-server",
      );
    });

    it("rejects an elicitation response after the request signal aborts", async () => {
      type Result = { content: { type: "text"; text: string }[] };
      let finishExecution!: (result: Result) => void;
      manager.executeTool.mockImplementation(
        () => new Promise<Result>((resolve) => (finishExecution = resolve)),
      );
      const controller = new AbortController();
      const executeResponse = postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "book_table",
      });

      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalled();
      });
      const handler = manager.setElicitationHandler.mock.calls[0][1];
      const pendingAnswer = handler(
        { message: "Choose a date" },
        controller.signal,
      );
      const executeResult = await executeResponse;
      const { data } = await expectJson(executeResult);

      expect(executeResult.status).toBe(202);
      expect(data.status).toBe("elicitation_required");
      controller.abort();

      await expect(pendingAnswer).rejects.toThrow("Elicitation request ended");
      const statusResponse = await app.request(
        `/api/mcp/tools/execution/${data.executionId}/elicitation/${data.requestId}/status`,
      );
      expect(await statusResponse.json()).toEqual({ pending: false });

      const lateResponse = await postJson(app, "/api/mcp/tools/respond", {
        executionId: data.executionId,
        requestId: data.requestId,
        response: { action: "accept", content: { date: "2027-01-15" } },
      });
      expect(lateResponse.status).toBe(410);
      expect(manager.clearElicitationHandler).not.toHaveBeenCalled();
      finishExecution({ content: [{ type: "text", text: "Execution ended" }] });
      await vi.waitFor(() => {
        expect(manager.clearElicitationHandler).toHaveBeenCalledWith(
          "test-server",
        );
      });
    });

    it("expires a pending form when its tool execution finishes", async () => {
      type Result = { content: { type: "text"; text: string }[] };
      let finishExecution!: (result: Result) => void;
      manager.executeTool.mockImplementation(
        () => new Promise<Result>((resolve) => (finishExecution = resolve)),
      );
      const executeResponsePromise = postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "book_table",
      });
      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalled();
      });
      const handler = manager.setElicitationHandler.mock.calls[0][1];
      const pendingAnswer = handler({ message: "Choose a date" });
      const executeResponse = await executeResponsePromise;
      const { data } = await expectJson(executeResponse);
      expect(executeResponse.status).toBe(202);

      finishExecution({ content: [{ type: "text", text: "Execution ended" }] });
      await expect(pendingAnswer).rejects.toThrow("Execution finished");

      expect(mockBroadcastElicitation).toHaveBeenCalledWith({
        type: "elicitation_expired",
        executionId: data.executionId,
        requestId: data.requestId,
      });

      const statusResponse = await app.request(
        `/api/mcp/tools/execution/${data.executionId}/elicitation/${data.requestId}/status`,
      );
      expect(await statusResponse.json()).toEqual({ pending: false });
      expect(manager.clearElicitationHandler).toHaveBeenCalledTimes(1);
    });

    it.each(["completed", "failed"] as const)(
      "retains a direct %s outcome for reconnect after the /respond reply is lost",
      async (outcome) => {
        type Result = { content: { type: "text"; text: string }[] };
        let failExecution!: (error: Error) => void;
        let finishExecution!: (result: Result) => void;
        manager.executeTool.mockImplementation(
          () =>
            new Promise<Result>((resolve, reject) => {
              finishExecution = resolve;
              failExecution = reject;
            }),
        );
        const ownerSession = "tab-response-error";
        const executeResponsePromise = app.request("/api/mcp/tools/execute", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-MCP-Tools-Session": ownerSession,
          },
          body: JSON.stringify({
            serverId: "test-server",
            toolName: "book_table",
          }),
        });
        await vi.waitFor(() =>
          expect(manager.setElicitationHandler).toHaveBeenCalled(),
        );
        const handler = manager.setElicitationHandler.mock.calls[0][1];
        const pendingAnswer = handler({ message: "Choose a date" });
        const executeResponse = await executeResponsePromise;
        const { data } = await expectJson(executeResponse);
        expect(executeResponse.status).toBe(202);

        const responsePromise = postJson(app, "/api/mcp/tools/respond", {
          executionId: data.executionId,
          requestId: data.requestId,
          response: { action: "accept", content: { date: "2027-01-15" } },
        });
        await expect(pendingAnswer).resolves.toMatchObject({ action: "accept" });
        if (outcome === "completed") {
          finishExecution({ content: [{ type: "text", text: "Booked" }] });
        } else {
          failExecution(new Error("tool failed after response"));
        }
        const directReply = await responsePromise;
        expect(directReply.status).toBe(outcome === "completed" ? 200 : 500);
        if (outcome === "failed") {
          expect(
            directReply.headers.get("x-mcp-tools-terminal-failure"),
          ).toBe("true");
        }

        expect(mockBroadcastElicitation).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: "tool_execution_finished",
            executionId: data.executionId,
          }),
        );
        const resultPath =
          "/api/mcp/tools/execution/" + data.executionId + "/result";
        const lostGet = await app.request(resultPath, {
          headers: { "X-MCP-Tools-Session": ownerSession },
        });
        expect(lostGet.status).toBe(200);
        const recoverable = await app.request(resultPath, {
          headers: { "X-MCP-Tools-Session": ownerSession },
        });
        expect(recoverable.status).toBe(200);
        const body = await recoverable.json();
        expect(body).toMatchObject(
          outcome === "completed"
            ? {
                status: "completed",
                result: { content: [{ text: "Booked" }] },
              }
            : { status: "failed", error: "tool failed after response" },
        );
        const repeated = await app.request(resultPath, {
          headers: { "X-MCP-Tools-Session": ownerSession },
        });
        expect(repeated.status).toBe(200);
        expect(await repeated.json()).toEqual(body);
        const otherOwner = await app.request(resultPath, {
          headers: { "X-MCP-Tools-Session": "another-tab" },
        });
        expect(otherOwner.status).toBe(404);
      },
    );

    it("returns a late terminal result only to its originating tool session", async () => {
      type Result = { content: { type: "text"; text: string }[] };
      let finishExecution!: (result: Result) => void;
      manager.executeTool.mockImplementation(
        () => new Promise<Result>((resolve) => (finishExecution = resolve)),
      );
      const ownerSession = "tab-owner-a";
      const executeResponsePromise = app.request("/api/mcp/tools/execute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-MCP-Tools-Session": ownerSession,
        },
        body: JSON.stringify({
          serverId: "test-server",
          toolName: "book_table",
        }),
      });
      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalled();
      });
      const handler = manager.setElicitationHandler.mock.calls[0][1];
      const pendingAnswer = handler({ message: "Choose a date" });
      const executeResponse = await executeResponsePromise;
      const { data } = await expectJson(executeResponse);
      expect(executeResponse.status).toBe(202);

      finishExecution({ content: [{ type: "text", text: "Table booked" }] });
      await expect(pendingAnswer).rejects.toThrow("Execution finished");
      await vi.waitFor(() => {
        expect(manager.clearElicitationHandler).toHaveBeenCalledWith(
          "test-server",
        );
      });

      const resultPath = `/api/mcp/tools/execution/${data.executionId}/result`;
      const ownerResponse = await app.request(resultPath, {
        headers: { "X-MCP-Tools-Session": ownerSession },
      });
      expect(ownerResponse.status).toBe(200);
      expect(await ownerResponse.json()).toMatchObject({
        status: "completed",
        result: { content: [{ text: "Table booked" }] },
      });

      const otherTabResponse = await app.request(resultPath, {
        headers: { "X-MCP-Tools-Session": "tab-owner-b" },
      });
      expect(otherTabResponse.status).toBe(404);
      expect(
        mockBroadcastElicitation.mock.calls.every(
          ([event]) => !("result" in (event as Record<string, unknown>)),
        ),
      ).toBe(true);
      expect(mockBroadcastElicitation).toHaveBeenCalledWith({
        type: "tool_execution_finished",
        executionId: data.executionId,
      });
    });

    it("returns a late terminal rejection only to its originating tool session", async () => {
      let failExecution!: (error: Error) => void;
      manager.executeTool.mockImplementation(
        () =>
          new Promise((_, reject) => {
            failExecution = reject;
          }),
      );
      const ownerSession = "tab-error-owner";
      const challengeHeader =
        'Bearer error="invalid_token", scope="orders:read"';
      recordConnectionEffectiveAuth(manager, "test-server", "discover");
      const executeResponsePromise = app.request("/api/mcp/tools/execute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-MCP-Tools-Session": ownerSession,
        },
        body: JSON.stringify({
          serverId: "test-server",
          toolName: "book_table",
        }),
      });
      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalled();
      });
      const handler = manager.setElicitationHandler.mock.calls[0][1];
      const pendingAnswer = handler({ message: "Choose a date" });
      const executeResponse = await executeResponsePromise;
      const { data } = await expectJson(executeResponse);
      expect(executeResponse.status).toBe(202);

      failExecution(
        new SdkHttpError(
          SdkErrorCode.ClientHttpAuthentication,
          "Tool failed after the form expired",
          {
            status: 401,
            authChallenge: parseChallengeHeader(challengeHeader),
          },
        ),
      );
      await expect(pendingAnswer).rejects.toThrow("Execution finished");
      await vi.waitFor(() => {
        expect(mockBroadcastElicitation).toHaveBeenCalledWith({
          type: "tool_execution_finished",
          executionId: data.executionId,
        });
      });

      const resultPath = `/api/mcp/tools/execution/${data.executionId}/result`;
      const ownerResponse = await app.request(resultPath, {
        headers: { "X-MCP-Tools-Session": ownerSession },
      });
      expect(ownerResponse.status).toBe(200);
      expect(await ownerResponse.json()).toMatchObject({
        status: "failed",
        error: "Tool failed after the form expired",
        authChallenge: {
          source: "http_401",
          requiredScope: "orders:read",
          effectiveAuth: "discover",
        },
      });

      const otherTabResponse = await app.request(resultPath, {
        headers: { "X-MCP-Tools-Session": "tab-error-other" },
      });
      expect(otherTabResponse.status).toBe(404);
      expect(
        mockBroadcastElicitation.mock.calls.every(
          ([event]) => !("error" in (event as Record<string, unknown>)),
        ),
      ).toBe(true);
    });

    it("keeps a newer execution's elicitation handler after an older request aborts", async () => {
      type Result = { content: { type: "text"; text: string }[] };
      let finishFirst!: (result: Result) => void;
      let finishSecond!: (result: Result) => void;
      manager.executeTool
        .mockImplementationOnce(
          () => new Promise<Result>((resolve) => (finishFirst = resolve)),
        )
        .mockImplementationOnce(
          () => new Promise<Result>((resolve) => (finishSecond = resolve)),
        );

      const firstExecution = postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "book_table",
      });
      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalledTimes(1);
      });
      const firstHandler = manager.setElicitationHandler.mock.calls[0][1];
      const firstController = new AbortController();
      const firstAnswer = firstHandler(
        { message: "First request" },
        firstController.signal,
      );
      const firstResponse = await firstExecution;
      await expectJson(firstResponse);

      const secondExecution = app.request("/api/mcp/tools/execute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-MCP-Tools-Session": "tab-owner-b",
        },
        body: JSON.stringify({ serverId: "test-server", toolName: "book_table" }),
      });
      await vi.waitFor(() => {
        expect(manager.setElicitationHandler).toHaveBeenCalledTimes(2);
      });
      const secondHandler = manager.setElicitationHandler.mock.calls[1][1];
      const secondAnswer = secondHandler({ message: "Second request" });
      const secondResponse = await secondExecution;
      const { data: secondData } = await expectJson(secondResponse);

      firstController.abort();
      await expect(firstAnswer).rejects.toThrow("Elicitation request ended");
      expect(manager.clearElicitationHandler).not.toHaveBeenCalled();
      const statusResponse = await app.request(
        `/api/mcp/tools/execution/${secondData.executionId}/elicitation/${secondData.requestId}/status`,
        { headers: { "X-MCP-Tools-Session": "tab-owner-b" } },
      );
      expect(await statusResponse.json()).toEqual({ pending: true });
      const foreignStatusResponse = await app.request(
        `/api/mcp/tools/execution/${secondData.executionId}/elicitation/${secondData.requestId}/status`,
        { headers: { "X-MCP-Tools-Session": "tab-owner-a" } },
      );
      expect(await foreignStatusResponse.json()).toEqual({ pending: false });

      const responsePromise = postJson(app, "/api/mcp/tools/respond", {
        executionId: secondData.executionId,
        requestId: secondData.requestId,
        response: { action: "accept", content: { date: "2027-01-15" } },
      });
      await expect(secondAnswer).resolves.toEqual({
        action: "accept",
        content: { date: "2027-01-15" },
      });
      finishFirst({ content: [{ type: "text", text: "First complete" }] });
      finishSecond({ content: [{ type: "text", text: "Second complete" }] });
      const finalResponse = await responsePromise;
      expect(finalResponse.status).toBe(200);
      expect(manager.clearElicitationHandler).toHaveBeenCalledTimes(1);
    });
  });

  describe("MCP Tasks support", () => {
    it("returns task_created when server returns task result", async () => {
      manager.executeTool.mockResolvedValue({
        task: {
          taskId: "task-123",
          status: "running",
          createdAt: "2024-01-01T00:00:00Z",
        },
      });

      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "background-task",
        parameters: {},
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(200);
      expect(data.status).toBe("task_created");
      expect(data.task.taskId).toBe("task-123");
      expect(data.task.status).toBe("running");
      expect(typeof data.durationMs).toBe("number");
      expect(data.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("returns task_created when task is in _meta", async () => {
      manager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "Acknowledged" }],
        _meta: {
          "modelcontextprotocol.io/task": {
            taskId: "meta-task-456",
            status: "pending",
          },
        },
      });

      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "async-task",
        parameters: {},
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(200);
      expect(data.status).toBe("task_created");
      expect(data.task.taskId).toBe("meta-task-456");
      expect(typeof data.durationMs).toBe("number");
      expect(data.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe("error handling", () => {
    it("returns 500 when tool execution fails", async () => {
      manager.executeTool.mockRejectedValue(new Error("Tool execution failed"));

      const res = await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "failing-tool",
        parameters: {},
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(500);
      expect(data.error).toBe("Tool execution failed");
    });

    it("clears elicitation handler on error", async () => {
      manager.executeTool.mockRejectedValue(new Error("Failed"));

      await postJson(app, "/api/mcp/tools/execute", {
        serverId: "test-server",
        toolName: "failing-tool",
        parameters: {},
      });

      expect(manager.clearElicitationHandler).toHaveBeenCalled();
    });
  });
});

describe("POST /api/mcp/tools/respond", () => {
  let manager: MockMCPClientManager;
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createMockMcpClientManager();
    app = createTestApp(manager, "tools");
  });

  describe("validation", () => {
    it("returns 400 when executionId is missing", async () => {
      const res = await postJson(app, "/api/mcp/tools/respond", {
        requestId: "req-123",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(400);
      expect(data.error).toBe("executionId is required");
    });

    it("returns 404 when executionId is not found", async () => {
      const res = await postJson(app, "/api/mcp/tools/respond", {
        executionId: "nonexistent-exec",
        requestId: "req-123",
      });
      const { status, data } = await expectJson(res);

      expect(status).toBe(404);
      expect(data.error).toBe("No active execution for executionId");
    });
  });
});

describe("POST /api/mcp/tools (deprecated)", () => {
  let manager: MockMCPClientManager;
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createMockMcpClientManager();
    app = createTestApp(manager, "tools");
  });

  it("returns 410 Gone for deprecated endpoint", async () => {
    const res = await postJson(app, "/api/mcp/tools", {});
    const { status, data } = await expectJson(res);

    expect(status).toBe(410);
    expect(data.error).toContain("Endpoint migrated");
    expect(data.error).toContain("/list, /execute, or /respond");
  });
});
