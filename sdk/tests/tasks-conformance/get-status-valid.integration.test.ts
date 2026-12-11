/**
 * `tasks-get-status-valid` (S249), end to end against the tasks extension
 * fixture. tasks.md:326-332: every `tasks/get` answer is a task with its
 * current status, one of the five values.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckResult,
  MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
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

async function serveFixture(
  phases: TaskPhase[] = quickPhases(),
  options: ExtensionTasksFixtureOptions = {}
) {
  const fixture = await serveExtensionTasksFixture({
    tools: {
      [TASK_TOOL_NAME]: taskTool(phases),
      [SYNC_TOOL_NAME]: { mode: "sync" },
    },
    ...options,
  });
  closers.push(() => fixture.close());
  return fixture;
}

async function serve(
  phases: TaskPhase[] = quickPhases(),
  options: ExtensionTasksFixtureOptions = {}
): Promise<string> {
  return (await serveFixture(phases, options)).url;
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

const ID = "tasks-get-status-valid";

describe("Task Read Includes A Valid Status", () => {
  it("passes when every tasks/get answer has one of the five statuses (P1)", async () => {
    const check = await run(await serve());
    expect([grade(check), check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({
      observedStatuses: ["working", "completed"],
    });
  });

  it("fails a status outside the five (F1)", async () => {
    const url = await serve(quickPhases(), { misbehave: { status: "paused" } });
    const check = await run(url);
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain('status "paused"');
  });

  it("fails a tasks/get answer with no status (F2)", async () => {
    const url = await serve(quickPhases(), {
      misbehave: { omitTaskFields: ["status"] },
    });
    const check = await run(url);
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("has no status");
  });

  it("fails a status that is not a string", async () => {
    const phases = quickPhases();
    phases[0] = { ...phases[0]!, extra: { status: 42 } };
    const check = await run(await serve(phases));
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("status 42");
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

  it("reads a task that waits for input without answering it", async () => {
    const phases: TaskPhase[] = [
      { status: "input_required", awaitInputKeys: ["name"], pollIntervalMs: 5 },
      ...quickPhases(),
    ];
    const check = await run(await serve(phases));
    expect(grade(check)).toBe("passed");
    expect(check.details).toMatchObject({
      observedStatuses: ["input_required"],
    });
  });

  it("fails together with tasks-status-payload-shape, which reads the same answers", async () => {
    const url = await serve(quickPhases(), { misbehave: { status: "paused" } });
    const result = await runSuite(url, {
      checkIds: ["tasks-status-payload-shape", ID],
    });
    expect(
      Object.fromEntries(result.checks.map((entry) => [entry.id, grade(entry)]))
    ).toEqual({ [ID]: "failed", "tasks-status-payload-shape": "failed" });
  });

  it("reads the task to its end after tasks-created-task-readable read it once", async () => {
    // Works for one read, then ends with a status outside the five.
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, extra: { status: "done" } };
    const result = await runSuite(await serve(phases), {
      checkIds: ["tasks-created-task-readable", ID],
    });
    const check = result.checks.find((entry) => entry.id === ID);
    expect(check && grade(check)).toBe("failed");
    expect(check?.details).toMatchObject({
      observedStatuses: ["working", "done"],
    });
  });

  it("does not read the task again when the group's own poll got no answer", async () => {
    const fixture = await serveFixture(quickPhases(), {
      misbehave: { firstGetErrorCode: -32603 },
    });
    const result = await runSuite(fixture.url, {
      checkIds: ["tasks-status-payload-shape", ID],
    });
    const check = result.checks.find((entry) => entry.id === ID);
    expect(check && grade(check)).toBe("could-not-run");
    expect(check?.error?.message).toContain("Unknown task");
    expect(
      fixture.received.filter((entry) => entry.method === "tasks/get")
    ).toHaveLength(1);
  });

  it("polls the task once for every check that reads it", async () => {
    const fixture = await serveFixture(quickPhases(), {
      misbehave: { firstGetErrorCode: -32603 },
    });
    const result = await runSuite(fixture.url, {
      checkIds: [
        ID,
        "tasks-input-requests-complete",
        "tasks-input-request-key-one-request",
      ],
    });
    expect(
      Object.fromEntries(result.checks.map((entry) => [entry.id, grade(entry)]))
    ).toEqual({
      [ID]: "could-not-run",
      "tasks-input-requests-complete": "could-not-run",
      "tasks-input-request-key-one-request": "could-not-run",
    });
    expect(
      fixture.received.filter((entry) => entry.method === "tasks/get")
    ).toHaveLength(1);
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
