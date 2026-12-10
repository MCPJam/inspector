/**
 * T4 (`tasks-undeclared-creation-refused`) with a tool that never makes a
 * task (catalog T4.W1, new bug 38).
 *
 * "A server MUST NOT return a task to a client that did not declare the
 * extension" (tasks.md:61, :63). An undeclared call that comes back as a
 * plain result passes that rule only if the tool would have made a task: a
 * tool that answers plainly (or with `isError`) even when the extension IS
 * declared never put the rule to the server. T4 now asks that question with a
 * declared call, reusing the run's own creation call when there was one.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  TASK_TOOL_NAME,
  serveExtensionTasksFixture,
  taskTool,
  type ServedExtensionTasksFixture,
} from "../support/extension-tasks-fixture.js";

const T4: MCPTasksCheckId = "tasks-undeclared-creation-refused";
const FAILING_TOOL = "always-fails";
const COMPLETE_WITH_TASK_ID = "complete-with-task-id";

const opened: ServedExtensionTasksFixture[] = [];

afterEach(async () => {
  for (const fixture of opened.splice(0)) {
    await fixture.close().catch(() => {});
  }
});

async function run(
  toolName: string,
  checkIds?: MCPTasksCheckId[]
): Promise<{
  check: MCPTasksCheckResult;
  fixture: ServedExtensionTasksFixture;
}> {
  const fixture = await serveExtensionTasksFixture({
    tools: {
      [TASK_TOOL_NAME]: taskTool([
        { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
        {
          status: "completed",
          ttlMs: 30_000,
          result: { content: [{ type: "text", text: "done" }], isError: false },
        },
      ]),
      [FAILING_TOOL]: {
        mode: "sync",
        result: {
          content: [{ type: "text", text: "This tool always fails." }],
          isError: true,
        },
      },
      // A standard result (resultType "complete") that carries a taskId
      // member: not a task (tasks.md, Polymorphic Results).
      [COMPLETE_WITH_TASK_ID]: {
        mode: "sync",
        result: {
          content: [{ type: "text", text: "plain" }],
          taskId: "not-a-task",
        },
      },
    },
  });
  opened.push(fixture);
  const result = await new MCPTasksConformanceTest({
    url: fixture.url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName,
    pollTimeoutMs: 5_000,
    ...(checkIds ? { checkIds } : {}),
  } as never).run();
  const check = result.checks.find((entry) => entry.id === T4);
  if (!check) throw new Error("T4 was not produced");
  return { check, fixture };
}

describe("T4 with a tool that never makes a task (T4.W1)", () => {
  it.each([
    ["alone", [T4]],
    ["in the full suite", undefined],
  ] as const)("could not run %s", async (_label, checkIds) => {
    const { check } = await run(FAILING_TOOL, checkIds && [...checkIds]);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check.error?.message).toMatch(/never makes a task/);
  });

  it("does not count a declared complete result that carries a taskId as a task", async () => {
    const { check } = await run(COMPLETE_WITH_TASK_ID, [T4]);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check.error?.message).toMatch(/never makes a task/);
  });

  it("still passes a task tool the server keeps from an undeclared client (alone)", async () => {
    const { check, fixture } = await run(TASK_TOOL_NAME, [T4]);
    expect(check.status).toBe("passed");
    // The declared call T4 sent to find out made exactly one task, and T4
    // cancelled it: the probe leaves no task running on the server.
    expect(fixture.tasks()).toHaveLength(1);
    expect(fixture.tasks()[0]?.cancelRequested).toBe(true);
  });

  it("still passes a task tool in the full suite", async () => {
    const { check } = await run(TASK_TOOL_NAME);
    expect(check.status).toBe("passed");
  });
});
