/**
 * `tasks-input-requests-complete` (S272), end to end against the tasks
 * extension fixture. tasks.md:329: an `input_required` task's `inputRequests`
 * must contain every request the task is waiting on.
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
  DEFAULT_INPUT_REQUESTS,
  SYNC_TOOL_NAME,
  TASK_TOOL_NAME,
  defaultTaskPhases,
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

const ID = "tasks-input-requests-complete";

/** Waits for an answer to `name`, showing `inputRequests` on every read. */
const waits = (inputRequests: Record<string, unknown>): TaskPhase[] => [
  {
    status: "input_required",
    inputRequests,
    awaitInputKeys: ["name"],
    pollIntervalMs: 5,
  },
  ...quickPhases(),
];

describe("Input Requests Listed While Waiting For Input", () => {
  it("passes when the waiting task lists its request (P1)", async () => {
    const check = await run(await serve(defaultTaskPhases()));
    expect([grade(check), check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({ requestKeys: ["name"] });
  });

  it("fails when the waiting task has no inputRequests (F1)", async () => {
    const url = await serve(defaultTaskPhases(), {
      misbehave: { omitStatusPayload: true },
    });
    const check = await run(url);
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("has no inputRequests");
  });

  it("fails when the waiting task's inputRequests is empty (F2)", async () => {
    const check = await run(await serve(waits({})));
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("inputRequests is empty");
  });

  it("fails when inputRequests is not an object", async () => {
    const phases = waits(DEFAULT_INPUT_REQUESTS);
    phases[0] = { ...phases[0]!, extra: { inputRequests: ["name"] } };
    const check = await run(await serve(phases));
    expect(grade(check)).toBe("failed");
    expect(check.error?.message).toContain("not an object");
  });

  it("skips when the task never asks for input (S1)", async () => {
    const check = await run(await serve());
    expect(grade(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("without asking for input");
  });

  it("skips when the tool answers with a plain result and makes no task", async () => {
    const check = await run(await serve(), { toolName: SYNC_TOOL_NAME });
    expect(grade(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("plain result");
  });

  it("warns when the task neither asks for input nor finishes in time", async () => {
    const phases: TaskPhase[] = [
      { status: "working", ttlMs: 60_000, pollIntervalMs: 5, polls: 1_000_000 },
    ];
    const check = await run(await serve(phases), { pollTimeoutMs: 300 });
    expect(grade(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("did not ask for input or finish");
  });

  it("warns with the poll's error when a read fails before the task asks for input", async () => {
    const phases: TaskPhase[] = [
      { status: "working", ttlMs: 60_000, pollIntervalMs: 5, polls: 2 },
      // A status the client refuses, so the poll stops with an error here.
      { status: "working", pollIntervalMs: 5, extra: { status: "bogus" } },
      ...quickPhases(),
    ];
    const check = await run(await serve(phases));
    expect(grade(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "polling task ext-task-1 failed before it asked for input or finished"
    );
    expect(check.error?.message).not.toContain("within");
  });

  it("warns with the real error when the tool call fails", async () => {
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

  it("fails together with tasks-status-payload-shape, which reads the same answers", async () => {
    const result = await runSuite(await serve(waits({})), {
      checkIds: ["tasks-status-payload-shape", ID],
    });
    expect(
      Object.fromEntries(result.checks.map((entry) => [entry.id, grade(entry)]))
    ).toEqual({ [ID]: "failed", "tasks-status-payload-shape": "failed" });
  });

  it("grades only the answers before the run's own answer is delivered", async () => {
    // After the answer this server still says input_required, with nothing
    // left to ask: allowed for a moment, the update is eventually consistent.
    const phases: TaskPhase[] = [
      {
        status: "input_required",
        inputRequests: DEFAULT_INPUT_REQUESTS,
        awaitInputKeys: ["name"],
        pollIntervalMs: 5,
      },
      {
        status: "input_required",
        pollIntervalMs: 5,
        polls: 2,
        extra: { inputRequests: {} },
      },
      ...quickPhases(),
    ];
    const fixture = await serveExtensionTasksFixture({
      tools: { [TASK_TOOL_NAME]: taskTool(phases) },
    });
    closers.push(() => fixture.close());
    // The check must see the task the run answers. `tasks-inline-result`
    // uses input, so it shares this check's task and the run answers it.
    // `tasks-update-ack-shape` with answers gets a task of its own.
    const result = await runSuite(fixture.url, {
      checkIds: ["tasks-inline-result", ID],
      inputResponses: { name: { action: "accept", content: { name: "Ada" } } },
    });
    expect(
      Object.fromEntries(result.checks.map((entry) => [entry.id, grade(entry)]))
    ).toEqual({ [ID]: "passed", "tasks-inline-result": "passed" });
    expect(fixture.tasks().map((task) => task.answeredKeys)).toEqual([
      ["name"],
    ]);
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
