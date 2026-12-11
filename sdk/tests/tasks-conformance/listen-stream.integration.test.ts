/**
 * `tasks-listen-no-progress-or-log` (S551), run end to end against the
 * extension fixture over a real socket. One test per rubric row, plus the
 * cases where no task stream opens and the `conformance-new-checks` gate.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import {
  listenRefusalCode,
  sseMessages,
} from "../../src/tasks-conformance/listen-stream-check.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  EXTENSION_PROTOCOL_VERSION,
  SYNC_TOOL_NAME,
  TASKS_EXTENSION_ID,
  TASK_TOOL_NAME,
  serveExtensionTasksFixture,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type ServedExtensionTasksFixture,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";

const ID = "tasks-listen-no-progress-or-log" as MCPTasksCheckId;
const LOG = {
  method: "notifications/message",
  params: { level: "info", data: "A log on the listen stream." },
};
const PROGRESS = {
  method: "notifications/progress",
  params: { progressToken: "listen", progress: 1 },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

const COMPLETED: TaskPhase = {
  status: "completed",
  result: { content: [{ type: "text", text: "done" }], isError: false },
};

/** Works for a few polls, then completes. */
function phases(): TaskPhase[] {
  return [
    { status: "working", ttlMs: 60_000, pollIntervalMs: 5, polls: 3 },
    COMPLETED,
  ];
}

type ListenStream = NonNullable<
  ExtensionTasksFixtureOptions["taskListenStream"]
>;

async function serve(
  taskListenStream: ListenStream | undefined,
  options: ExtensionTasksFixtureOptions = {}
): Promise<ServedExtensionTasksFixture> {
  const fixture = await serveExtensionTasksFixture({
    tools: { [TASK_TOOL_NAME]: taskTool(phases()) },
    ...(taskListenStream ? { taskListenStream } : {}),
    ...options,
  });
  closers.push(fixture.close);
  return fixture;
}

async function grade(
  url: string,
  overrides: Record<string, unknown> = {}
): Promise<MCPTasksCheckResult> {
  const result = await new MCPTasksConformanceTest({
    url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 3_000,
    checkIds: [ID],
    __newChecks: true,
    ...overrides,
  } as never).run();
  const found = result.checks.find((entry) => entry.id === ID);
  if (!found) throw new Error("the check produced no result");
  return found;
}

const listens = (fixture: ServedExtensionTasksFixture) =>
  fixture.received.filter(
    (request) => request.method === "subscriptions/listen"
  );

describe("tasks-listen-no-progress-or-log", () => {
  it("P1: passes a stream with the acknowledgment (with taskIds) and no progress or log", async () => {
    const fixture = await serve({});
    const entry = await grade(fixture.url);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
    expect(entry.details).toMatchObject({
      taskId: "ext-task-1",
      acknowledgedTaskIds: ["ext-task-1"],
      notifications: ["notifications/subscriptions/acknowledged"],
      closedBy: "server",
    });
    // One listen, for the task this run made, carrying the tasks declaration.
    const [listen, ...others] = listens(fixture);
    expect(others).toEqual([]);
    expect(listen?.params?.notifications).toEqual({ taskIds: ["ext-task-1"] });
    const meta = listen?.params?._meta as Record<string, unknown>;
    expect(
      (meta[CLIENT_CAPABILITIES_META_KEY] as { extensions: object }).extensions
    ).toHaveProperty([TASKS_EXTENSION_ID]);
  });

  it("passes a stream that carries the task's own status notifications", async () => {
    const fixture = await serve({
      notifications: [
        {
          method: "notifications/tasks",
          params: { taskId: "ext-task-1", status: "working" },
        },
      ],
    });
    const entry = await grade(fixture.url);
    expect(entry.status).toBe("passed");
    expect(entry.details?.notifications).toContain("notifications/tasks");
  });

  it("F1: fails a stream that carries notifications/message", async () => {
    const entry = await grade((await serve({ notifications: [LOG] })).url);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "The subscriptions/listen stream opened for task ext-task-1 carried 1 notifications/message."
    );
    expect(entry.details).toMatchObject({
      forbidden: [{ method: "notifications/message", count: 1 }],
    });
  });

  it("F2: fails a stream that carries notifications/progress", async () => {
    const entry = await grade((await serve({ notifications: [PROGRESS] })).url);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("carried 1 notifications/progress.");
  });

  it("names both when the stream carries both", async () => {
    const fixture = await serve({ notifications: [LOG, PROGRESS, LOG] });
    const entry = await grade(fixture.url);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "carried 1 notifications/progress and 2 notifications/message."
    );
  });

  it("fails on a stream the server keeps open, once the task ends", async () => {
    const fixture = await serve({ notifications: [LOG], keepOpen: true });
    const entry = await grade(fixture.url);
    expect(entry.status).toBe("failed");
  });

  it("passes a quiet stream the server keeps open, and closes it", async () => {
    const fixture = await serve({ keepOpen: true });
    const entry = await grade(fixture.url);
    expect(entry.status).toBe("passed");
    expect(entry.details).toMatchObject({ closedBy: "check" });
  });

  it("fails a log sent just after the acknowledgment when the task is already done", async () => {
    // The first read shows the task done, so the watch ends at once. The log
    // comes 50ms after the acknowledgment, as Hello MCP's does.
    for (const keepOpen of [true, false]) {
      const fixture = await serve(
        { notifications: [LOG], notificationsAfterMs: 50, keepOpen },
        { tools: { [TASK_TOOL_NAME]: taskTool([COMPLETED]) } }
      );
      const entry = await grade(fixture.url);
      expect(entry.status, `keepOpen: ${keepOpen}`).toBe("failed");
    }
  });

  it("reads the stream the client opens again after a 401 on the listen", async () => {
    const fixture = await serve({
      notifications: [LOG],
      keepOpen: true,
      unauthorizedFirst: true,
    });
    const entry = await grade(fixture.url, {
      authProvider: {
        token: async () => "token",
        // Nothing to refresh: the second try is let in.
        onUnauthorized: async () => {},
      },
    });
    expect(listens(fixture)).toHaveLength(2);
    expect(entry.status).toBe("failed");
    expect(entry.details?.notifications).toEqual([
      "notifications/subscriptions/acknowledged",
      "notifications/message",
    ]);
  });

  it("S1: skips a server that does not declare the tasks extension", async () => {
    const fixture = await serve({}, { advertiseTasksExtension: false });
    const entry = await grade(fixture.url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain(
      "does not declare the tasks extension"
    );
    expect(listens(fixture)).toEqual([]);
  });

  it("skips when the acknowledgment leaves the task id out", async () => {
    const fixture = await serve({ acknowledgeWithoutTaskIds: true });
    const entry = await grade(fixture.url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain(
      "acknowledged the stream without task ext-task-1"
    );
  });

  it("still fails a log on a stream acknowledged without the task id", async () => {
    const fixture = await serve({
      acknowledgeWithoutTaskIds: true,
      notifications: [LOG],
    });
    expect((await grade(fixture.url)).status).toBe("failed");
  });

  it("reports a tool that makes no task as setup to fix", async () => {
    const fixture = await serveExtensionTasksFixture({ taskListenStream: {} });
    closers.push(fixture.close);
    const entry = await grade(fixture.url, { toolName: SYNC_TOOL_NAME });
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "tasksProbe" });
  });

  async function loginWall(): Promise<string> {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { "www-authenticate": 'Bearer realm="test"' }).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    closers.push(
      () => new Promise<void>((resolve) => server.close(() => resolve()))
    );
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  it("W1: a 401 is a login to fix, so the check could not run", async () => {
    const entry = await grade(await loginWall());
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "login" });
  });

  it("is not applicable behind a login wall when the run is pinned to a 2025 version", async () => {
    for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const result = await new MCPTasksConformanceTest({
        url: await loginWall(),
        mcpProtocolVersion: version,
        timeout: 5_000,
        toolName: TASK_TOOL_NAME,
        checkIds: [ID, "tasks-ttl-shape"],
        __newChecks: true,
      } as never).run();
      // The older checks keep the suite's login verdict.
      expect(
        Object.fromEntries(
          result.checks.map((entry) => [
            entry.id,
            [entry.status, entry.skipReason],
          ])
        ),
        version
      ).toEqual({
        [ID]: ["skipped", "not-applicable"],
        "tasks-ttl-shape": ["skipped", "could-not-run"],
      });
      expect(
        result.checks.find((entry) => entry.id === ID)?.error?.message
      ).toBe("check applies to the extension wire only");
    }
  });

  it("is not a skip when a pinned 2025 run cannot connect at all", async () => {
    // Only a refusal of credentials says the server is there; a refused
    // connection keeps the suite's own verdict.
    const server = http.createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const result = await new MCPTasksConformanceTest({
      url: `http://127.0.0.1:${port}/mcp`,
      mcpProtocolVersion: "2025-11-25",
      timeout: 5_000,
      toolName: TASK_TOOL_NAME,
      checkIds: [ID],
      __newChecks: true,
    } as never).run();
    expect(result.checks.map((entry) => entry.status)).toEqual(["failed"]);
  });
});

describe("sseMessages", () => {
  it("reads the JSON-RPC messages of an SSE body and drops a cut-off tail", () => {
    const body =
      'event: message\ndata: {"jsonrpc":"2.0","method":"a"}\n\n' +
      ': comment\n\ndata: {"jsonrpc":"2.0","method":"b"}\r\n\r\n' +
      'data: {"jsonrpc":"2.0","method":"cut"';
    expect(sseMessages(body).map((message) => message.method)).toEqual([
      "a",
      "b",
    ]);
    expect(sseMessages('{"jsonrpc":"2.0","error":{"code":-32601}}')).toEqual(
      []
    );
  });
});

describe("listenRefusalCode", () => {
  it("reads the code off the decoded error, else off a JSON error body", () => {
    const body =
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"x"}}';
    expect(listenRefusalCode({ code: -32603 }, body)).toBe(-32603);
    expect(listenRefusalCode(new Error("HTTP 404"), body)).toBe(-32601);
    expect(listenRefusalCode(new Error("HTTP 404"), "")).toBeUndefined();
    expect(listenRefusalCode(new Error("x"), "data: {}\n\n")).toBeUndefined();
  });
});

describe("tasks-listen-no-progress-or-log behind conformance-new-checks", () => {
  it("is left out of a default run and refused by id without the flag", async () => {
    const fixture = await serve({ notifications: [LOG] });
    const config = {
      url: fixture.url,
      mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
      timeout: 10_000,
      toolName: TASK_TOOL_NAME,
      pollTimeoutMs: 2_000,
    };
    const byDefault = await new MCPTasksConformanceTest(config as never).run();
    expect(byDefault.checks.map((entry) => entry.id)).not.toContain(ID);
    expect(
      () => new MCPTasksConformanceTest({ ...config, checkIds: [ID] } as never)
    ).toThrow(`Unknown MCP Tasks conformance check id: ${ID}`);
  });
});
