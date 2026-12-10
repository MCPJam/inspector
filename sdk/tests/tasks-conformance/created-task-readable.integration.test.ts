/**
 * `tasks-created-task-readable` (S242), end to end against the tasks
 * extension fixture. tasks.md:300: a server must not return a task before a
 * `tasks/get` for it would resolve.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckResult,
  MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
import { readCreatedTask } from "../../src/tasks-conformance/created-task-readable.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  SYNC_TOOL_NAME,
  TASK_TOOL_NAME,
  serveExtensionTasksFixture,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";
import {
  LEGACY_TASK_TOOL_NAME,
  serveLegacyTasksFixture,
} from "../support/legacy-tasks-fixture.js";

const closers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

/** Works for one poll, then completes. Never asks for input. */
function quickPhases(): TaskPhase[] {
  return [
    { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
    {
      status: "completed",
      ttlMs: 30_000,
      result: { content: [{ type: "text", text: "done" }], isError: false },
    },
  ];
}

async function serve(
  phases: TaskPhase[] = quickPhases(),
  options: ExtensionTasksFixtureOptions = {}
): Promise<string> {
  const fixture = await serveExtensionTasksFixture({
    tools: {
      [TASK_TOOL_NAME]: taskTool(phases),
      [SYNC_TOOL_NAME]: { mode: "sync" },
    },
    ...options,
  });
  closers.push(() => fixture.close());
  return fixture.url;
}

/** A server that answers every request with 401, like a login wall. */
async function serveLoginWall(): Promise<string> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(401, { "www-authenticate": 'Bearer realm="test"' });
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

async function runSuite(
  url: string,
  overrides: Record<string, unknown> = {}
): Promise<MCPTasksConformanceResult> {
  return await new MCPTasksConformanceTest({
    url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 5_000,
    checkIds: [ID],
    __newChecks: true,
    ...overrides,
  } as never).run();
}

async function run(
  url: string,
  overrides: Record<string, unknown> = {}
): Promise<MCPTasksCheckResult> {
  const result = await runSuite(url, overrides);
  const found = result.checks.find((entry) => entry.id === ID);
  if (!found) throw new Error(`${ID} was not produced`);
  return found;
}

/** Pass, Fail, Skip (not-applicable) or Warning (could-not-run). */
const grade = (check: MCPTasksCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

const ID = "tasks-created-task-readable";

describe("Created Task Is Readable Right Away", () => {
  it("passes when a tasks/get sent right after the creation gets the task (P1)", async () => {
    const check = await run(await serve());
    expect([grade(check), check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails when that tasks/get is answered with -32602 (F1)", async () => {
    const url = await serve(quickPhases(), {
      misbehave: { firstGetErrorCode: -32602 },
    });
    const check = await run(url);
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("-32602");
    expect(check.error?.message).toContain("ext-task-1");
  });

  it("skips when the tool answers with a plain result and makes no task (S1)", async () => {
    const check = await run(await serve(), { toolName: SYNC_TOOL_NAME });
    expect(grade(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("plain result");
  });

  it("warns, and does not skip, when the tool call itself fails", async () => {
    // A CreateTaskResult with no `resultType` cannot be decoded, so the call
    // throws. A call that threw is not a plain result.
    const url = await serve(quickPhases(), {
      misbehave: { omitCreateResultType: true },
    });
    const check = await run(url);
    expect(grade(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("failed");
    expect(check.error?.message).not.toContain("plain result");
  });

  it("warns when that tasks/get is refused with another error code", async () => {
    const url = await serve(quickPhases(), {
      misbehave: { firstGetErrorCode: -32603 },
    });
    const check = await run(url);
    expect(grade(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("-32603");
  });

  it("passes a task the client cannot decode, because the id still resolved", async () => {
    const url = await serve(quickPhases(), { misbehave: { status: "paused" } });
    expect(grade(await run(url))).toBe("passed");
  });

  it("reads the task before the checks that poll it", async () => {
    const url = await serve(quickPhases(), {
      misbehave: { firstGetErrorCode: -32602 },
    });
    const result = await runSuite(url, {
      checkIds: ["tasks-status-payload-shape", ID],
    });
    const grades = Object.fromEntries(
      result.checks.map((entry) => [entry.id, grade(entry)])
    );
    expect(grades).toEqual({
      [ID]: "failed",
      "tasks-status-payload-shape": "passed",
    });
  });

  it("still fails when the run has its own RPC logger, as CLI --rpc does", async () => {
    const url = await serve(quickPhases(), {
      misbehave: { firstGetErrorCode: -32602 },
    });
    const frames: unknown[] = [];
    const check = await run(url, {
      rpcLogger: (event: { message: unknown }) => {
        frames.push(event.message);
      },
    });
    expect(grade(check)).toBe("failed");
    // The run's own logger still gets each frame, once.
    const reads = frames.filter(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        (message as { method?: unknown }).method === "tasks/get"
    );
    expect(reads).toHaveLength(1);
  });

  it("passes with the run's own RPC logger, and so does tasks-status-payload-shape", async () => {
    const result = await runSuite(await serve(), {
      checkIds: ["tasks-status-payload-shape", ID],
      rpcLogger: () => {},
    });
    expect(
      Object.fromEntries(result.checks.map((entry) => [entry.id, grade(entry)]))
    ).toEqual({ [ID]: "passed", "tasks-status-payload-shape": "passed" });
  });

  it("skips on the 2025-11-25 tasks wire", async () => {
    const fixture = await serveLegacyTasksFixture({ pollInterval: 5 });
    closers.push(() => fixture.close());
    const check = await run(fixture.url, {
      mcpProtocolVersion: "2025-11-25",
      toolName: LEGACY_TASK_TOOL_NAME,
    });
    expect(grade(check)).toBe("not-applicable");
  });

  it("warns when a login wall answers 401 (W1)", async () => {
    const check = await run(await serveLoginWall());
    expect(grade(check)).toBe("could-not-run");
    expect(check.error?.message).toMatch(/sign|log|auth/i);
  });

  it("skips behind a login wall when the run is pinned to a 2025 version", async () => {
    const check = await run(await serveLoginWall(), {
      mcpProtocolVersion: "2025-06-18",
    });
    expect(grade(check)).toBe("not-applicable");
  });

  it("is left out and refused by id unless the flag is on", async () => {
    const url = await serve();
    const result = await runSuite(url, {
      checkIds: undefined,
      __newChecks: undefined,
    });
    expect(result.checks.some((entry) => entry.id === ID)).toBe(false);
    expect(
      () =>
        new MCPTasksConformanceTest({
          url,
          checkIds: [ID],
        } as never)
    ).toThrow(`Unknown MCP Tasks conformance check id: ${ID}`);
  });
});

describe("readCreatedTask", () => {
  it("takes the reply that came after the request, not another frame with its id", async () => {
    // Ids are unique only per sender (2026-07-28 basic/index.mdx:48), so a
    // frame from before the request, or the server's own request, can carry
    // the same id. Neither is the reply.
    const sent: unknown[] = [];
    const received: unknown[] = [{ jsonrpc: "2.0", id: 2, result: {} }];
    const manager = {
      getTaskExt: async () => {
        sent.push({
          jsonrpc: "2.0",
          id: 2,
          method: "tasks/get",
          params: { taskId: "task-1" },
        });
        received.push({ jsonrpc: "2.0", id: 2, method: "ping" });
        received.push({
          jsonrpc: "2.0",
          id: 2,
          error: { code: -32602, message: "Unknown task" },
        });
        throw new Error("Unknown task");
      },
    };
    const read = await readCreatedTask(
      manager as never,
      "server",
      "task-1",
      sent,
      received
    );
    expect(read).toMatchObject({
      outcome: "refused",
      code: -32602,
      message: "Unknown task",
    });
  });
});
