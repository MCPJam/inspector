import { expect, it, vi } from "vitest";
import {
  MCPTasksConformanceTest,
  combineTaskSteps,
  unfinishedTaskChecks,
  type MCPTasksCheckId,
} from "../../src/tasks-conformance/index.js";
import { scoreFromTasksResult } from "../../src/conformance-score.js";
import {
  serveExtensionTasksFixture,
  taskTool,
  TASK_TOOL_NAME,
} from "../support/extension-tasks-fixture.js";
import {
  serveLegacyTasksFixture,
  LEGACY_TASK_TOOL_NAME,
} from "../support/legacy-tasks-fixture.js";

const checkIds: MCPTasksCheckId[] = [
  "tasks-ttl-shape",
  "tasks-inline-result",
  "tasks-status-payload-shape",
];
it.each([true, false])(
  "resumes a 31 second task on a new connection (legacy %s)",
  async (legacy) => {
    const phases = [
      {
        status: "working" as const,
        polls: 1,
        ttlMs: 180000,
        pollIntervalMs: 31000,
      },
      {
        status: "completed" as const,
        ttlMs: 180000,
        result: { content: [{ type: "text", text: "done" }] },
      },
    ];
    const fixture = legacy
      ? await serveLegacyTasksFixture({ phases, pollInterval: 31000 })
      : await serveExtensionTasksFixture({
          tools: { [TASK_TOOL_NAME]: taskTool(phases) },
        });
    try {
      const test = () =>
        new MCPTasksConformanceTest({
          url: fixture.url,
          mcpProtocolVersion: legacy ? "2025-11-25" : "2026-07-28",
          toolName: legacy ? LEGACY_TASK_TOOL_NAME : TASK_TOOL_NAME,
          checkIds,
          pollTimeoutMs: 45000,
        });
      const start = Date.now();
      const first = await test().runStep();
      expect(first.nextPoll?.nextPollAt).toBeGreaterThanOrEqual(start + 31000);
      const lost = unfinishedTaskChecks(
        [],
        checkIds,
        "server",
        "Lost connection",
        1
      );
      const recovered = combineTaskSteps(first, lost, checkIds);
      const passed = first.checks.filter((check) => check.status === "passed");
      expect(passed.length).toBeGreaterThan(0);
      expect(recovered.checks).toEqual(expect.arrayContaining(passed));
      const expired = unfinishedTaskChecks(
        [first],
        checkIds,
        "server",
        "Timed out",
        10000
      );
      expect(scoreFromTasksResult(expired)).toMatchObject(
        legacy
          ? { passed: 1, couldNotRun: 1, notApplicable: 1 }
          : { passed: 2, couldNotRun: 1, score: 66.6, outcome: "incomplete" }
      );
      vi.spyOn(Date, "now").mockReturnValue(first.nextPoll!.nextPollAt);
      const final = await test().runStep(
        JSON.parse(JSON.stringify(first.nextPoll))
      );
      expect(combineTaskSteps(first, final, checkIds).passed).toBe(true);
      expect(
        fixture.received.filter((r) => r.method === "tools/call")
      ).toHaveLength(1);
      expect(
        fixture.received.filter((r) => r.method === "tasks/get")
      ).toHaveLength(2);
      expect(
        fixture.received.filter((r) => r.method === "tasks/result")
      ).toHaveLength(legacy ? 1 : 0);
    } finally {
      vi.restoreAllMocks();
      await fixture.close();
    }
  }
);

it("grades a rejected raw terminal response on reconnect", async () => {
  const fixture = await serveExtensionTasksFixture({
    tools: {
      [TASK_TOOL_NAME]: taskTool([
        { status: "working", polls: 1, pollIntervalMs: 1 },
        { status: "completed" },
      ]),
    },
    misbehave: { omitStatusPayload: true },
  });
  try {
    const test = new MCPTasksConformanceTest({
      url: fixture.url,
      mcpProtocolVersion: "2026-07-28",
      toolName: TASK_TOOL_NAME,
      checkIds,
    });
    const first = await test.runStep();
    const next = await test.runStep(first.nextPoll);
    expect(
      next.checks.find((c) => c.id === "tasks-inline-result")?.status
    ).toBe("failed");
  } finally {
    await fixture.close();
  }
});
