/**
 * `tasks-undeclared-unknown-task-rejected` (ruling CQT-185-B) against the
 * extension fixture over a real socket: what the run sends, that a failure
 * leaves the score where it was, and that the 2025-11-25 wire has nothing to
 * ask. The answers the check grades are replayed from the Lean-checked table
 * in `tests/verification/undeclared-unknown-task.test.ts`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { scoreFromTasksResult } from "../../src/conformance-score.js";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckResult,
  MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  TASK_TOOL_NAME,
  declaresTasksExtension,
  serveExtensionTasksFixture,
  type ExtensionTasksFixtureOptions,
  type ServedExtensionTasksFixture,
} from "../support/extension-tasks-fixture.js";
import {
  serveLegacyTasksFixture,
  type ServedLegacyTasksFixture,
} from "../support/legacy-tasks-fixture.js";

const ID = "tasks-undeclared-unknown-task-rejected";
const UNKNOWN_ID = /^mcpjam-conformance-unknown-task-\d+$/;

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function serve(
  options: ExtensionTasksFixtureOptions = {}
): Promise<ServedExtensionTasksFixture> {
  const fixture = await serveExtensionTasksFixture(options);
  closers.push(() => fixture.close());
  return fixture;
}

const run = (
  fixture: ServedExtensionTasksFixture,
  extra: Record<string, unknown> = {}
): Promise<MCPTasksConformanceResult> =>
  new MCPTasksConformanceTest({
    url: fixture.url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    ...extra,
  } as never).run();

function check(result: MCPTasksConformanceResult): MCPTasksCheckResult {
  const found = result.checks.find((entry) => entry.id === ID);
  if (!found) throw new Error(`no result for ${ID}`);
  return found;
}

describe("tasks-undeclared-unknown-task-rejected against the extension fixture", () => {
  it("sends the three undeclared requests for one unknown id, and nothing else", async () => {
    const fixture = await serve();
    const result = await run(fixture, { checkIds: [ID] });

    expect(check(result).status).toBe("passed");
    const task = fixture.received.filter(
      (request) =>
        request.method.startsWith("tasks/") ||
        request.method === "subscriptions/listen" ||
        request.method === "tools/call"
    );
    expect(task.map((request) => request.method)).toEqual([
      "tasks/get",
      "tasks/update",
      "tasks/cancel",
    ]);
    const ids = new Set(task.map((request) => request.params?.taskId));
    expect(ids.size).toBe(1);
    expect(String([...ids][0])).toMatch(UNKNOWN_ID);
    // Without the extension declaration, so the server owes -32021.
    expect(task.some((request) => declaresTasksExtension(request.params))).toBe(
      false
    );
    // An empty answer set: even a server that wrongly accepted it has nothing to apply.
    expect(task[1]?.params?.inputResponses).toEqual({});
    // No task was made, and none of the server's own was touched.
    expect(fixture.tasks()).toEqual([]);
  });

  it("does not need a tool, and runs without a task of its own", async () => {
    const fixture = await serve();
    const result = await run(fixture, { checkIds: [ID] });

    expect(check(result)).toMatchObject({ status: "passed" });
    expect(result.discovery.createdTaskId).toBeUndefined();
  });

  it("reports a failure without moving the score: the profile ships the check pending", async () => {
    // A server that refuses an undeclared tasks/update for an unknown task
    // with -32602, which the ruling does not allow there.
    const conformant = await serve({ taskListenStream: {} });
    const misbehaving = await serve({
      taskListenStream: {},
      misbehave: {
        undeclaredUnknownTask: { "tasks/update": { code: -32602 } },
      },
    });
    const options = { toolName: TASK_TOOL_NAME, pollTimeoutMs: 5_000 };
    const before = await run(conformant, options);
    const after = await run(misbehaving, options);

    expect(check(before).status).toBe("passed");
    expect(check(after).status).toBe("failed");
    expect(check(after).error?.message).toContain(
      "tasks/update was rejected with -32602"
    );
    // Every scored check graded the two servers alike.
    expect(after.passed).toBe(true);
    expect(after.outcome).toBe(before.outcome);
    expect(after.profile?.pendingCheckIds).toEqual([ID]);
    const unmoved = scoreFromTasksResult(after);
    expect(unmoved.score).toBe(scoreFromTasksResult(before).score);
    expect(unmoved).toMatchObject({ failed: 0 });
  });

  it("is not applicable on the 2025-11-25 wire", async () => {
    const legacy: ServedLegacyTasksFixture = await serveLegacyTasksFixture({});
    closers.push(() => legacy.close());
    const result = await new MCPTasksConformanceTest({
      url: legacy.url,
      mcpProtocolVersion: "2025-11-25",
      timeout: 5_000,
      checkIds: [ID],
    } as never).run();

    expect(check(result)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: { message: "check applies to the extension wire only" },
    });
    expect(
      legacy.received.filter((request) => request.method.startsWith("tasks/"))
    ).toEqual([]);
  });
});
