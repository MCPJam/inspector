import { describe, it, expect } from "vitest";
import {
  planTasksConformance,
  validateTaskOverrides,
} from "../../src/tasks-conformance/plan.js";
import {
  mergeTasksConformanceResults,
  taskGroupFailure,
} from "../../src/tasks-conformance/report.js";
import { MCP_TASKS_TOOL_CHECK_IDS } from "../../src/tasks-conformance/types.js";

describe("Tasks execution plans", () => {
  it("reports the tool name length limit separately from a missing name", () => {
    const id = "tasks-inline-result";
    expect(
      validateTaskOverrides({ [id]: { toolName: "x".repeat(256) } })
    ).toEqual({
      [id]: { toolName: "x".repeat(256) },
    });
    expect(() =>
      validateTaskOverrides({ [id]: { toolName: "x".repeat(257) } })
    ).toThrow(
      "The tool name for tasks-inline-result must be 256 characters or fewer"
    );
    expect(() => validateTaskOverrides({ [id]: { toolName: " " } })).toThrow(
      "A tool name is required for tasks-inline-result"
    );
  });
  it.each([undefined, {}])(
    "shares the update observation without answers %j",
    (inputResponses) => {
      const groups = planTasksConformance({
        toolName: "job",
        inputResponses,
        checkIds: ["tasks-inline-result", "tasks-update-ack-shape"],
      });
      expect(groups).toHaveLength(1);
      expect(groups[0]?.checkIds).toEqual([
        "tasks-inline-result",
        "tasks-update-ack-shape",
      ]);
      expect(groups[0]).not.toHaveProperty("inputResponses");
    }
  );

  it("preserves the protocol pin across separate requests", () => {
    const groups = planTasksConformance({
      protocolVersion: "2026-07-28",
      toolName: "job",
      checkIds: ["tasks-inline-result", "tasks-cancel-ack-shape"],
    });
    expect(groups).toHaveLength(2);
    expect(
      groups.every((group) => group.protocolVersion === "2026-07-28")
    ).toBe(true);
  });
  it("shares equivalent arguments but replaces, rather than merges, an override", () => {
    const groups = planTasksConformance({
      toolName: "job",
      toolArguments: { a: 1, b: 2 },
      checkIds: [
        "tasks-ttl-shape",
        "tasks-inline-result",
        "tasks-status-payload-shape",
      ],
      checkOverrides: {
        "tasks-inline-result": {
          toolName: "job",
          toolArguments: { b: 2, a: 1 },
        },
        "tasks-status-payload-shape": { toolName: "job" },
      },
    });
    expect(groups).toHaveLength(2);
    expect(groups[0]?.checkIds).toEqual([
      "tasks-ttl-shape",
      "tasks-inline-result",
    ]);
    expect(groups[1]?.toolArguments).toBeUndefined();
  });
  it("isolates each mutating flow and shares the two undeclared capability checks", () => {
    const groups = planTasksConformance({
      toolName: "job",
      inputResponses: { answer: true },
      checkIds: [...MCP_TASKS_TOOL_CHECK_IDS],
    });
    expect(groups).toHaveLength(7);
    expect(
      groups.find((g) =>
        g.checkIds.includes("tasks-undeclared-capability-rejected")
      )?.checkIds
    ).toEqual([
      "tasks-undeclared-capability-rejected",
      "tasks-undeclared-capability-names-requirements",
    ]);
    expect(
      groups.find((g) => g.checkIds.includes("tasks-listen-no-progress-or-log"))
        ?.checkIds
    ).toEqual(["tasks-listen-no-progress-or-log"]);
    expect(
      groups.filter((g) => g.inputResponses).map((g) => g.checkIds)
    ).toEqual([
      [
        "tasks-result-type-discipline",
        "tasks-ttl-shape",
        "tasks-inline-result",
        "tasks-mcp-name-routing",
        "tasks-status-payload-shape",
        "tasks-ttl-integer-shape",
        "tasks-created-task-readable",
        "tasks-get-status-valid",
        "tasks-input-request-key-not-reused",
        "tasks-input-request-key-one-request",
        "tasks-input-request-keys-unique",
        "tasks-input-requests-complete",
      ],
      ["tasks-update-ack-shape"],
      ["tasks-partial-update-keeps-unanswered"],
    ]);
  });
  it("keeps shared, custom, and unanswered polling setups separate for the same tool", () => {
    const groups = planTasksConformance({
      toolName: "job",
      inputResponses: { name: "shared" },
      checkIds: [
        "tasks-inline-result",
        "tasks-ttl-shape",
        "tasks-status-payload-shape",
      ],
      checkOverrides: {
        "tasks-ttl-shape": {
          toolName: "job",
          inputResponses: { name: "custom" },
        },
        "tasks-status-payload-shape": { toolName: "job" },
      },
    });
    expect(groups.map((group) => group.inputResponses)).toEqual([
      { name: "shared" },
      { name: "custom" },
      undefined,
    ]);
    for (const group of groups)
      expect(planTasksConformance(group)).toEqual([group]);
  });
  it("does not send tool inputs for task-free selections or unselected overrides", () => {
    expect(
      planTasksConformance({
        toolName: "job",
        inputResponses: { a: 1 },
        checkOverrides: { "tasks-inline-result": { toolName: "unused" } },
        checkIds: ["tasks-invalid-task-id-rejected"],
      })
    ).toEqual([
      {
        checkIds: ["tasks-invalid-task-id-rejected"],
        readinessIds: undefined,
      },
    ]);
  });
  it.each([
    null,
    [],
    { unknown: { toolName: "job" } },
    { "tasks-invalid-task-id-rejected": { toolName: "job" } },
    { "tasks-inline-result": { toolName: " " } },
    { "tasks-inline-result": { toolName: "job", toolArguments: [] } },
  ])("rejects invalid override settings %j", (value) => {
    expect(() => validateTaskOverrides(value)).toThrow();
  });
});
describe("group report aggregation", () => {
  it("takes the target and discovery from an observed group regardless of failure order", () => {
    const synthetic = taskGroupFailure(
      ["tasks-inline-result"],
      "Missing tool or timed-out request",
      "alpha"
    );
    const observed = taskGroupFailure(
      ["tasks-ttl-shape"],
      "",
      "https://example.test/mcp"
    );
    observed.discovery = {
      ...observed.discovery,
      protocolVersion: "2026-07-28",
      wire: "extension",
    };
    observed.checks = observed.checks.map((check) => ({
      ...check,
      status: "passed",
      skipReason: undefined,
      error: undefined,
    }));
    for (const results of [
      [synthetic, observed],
      [observed, synthetic],
    ]) {
      const result = mergeTasksConformanceResults(results, [
        "tasks-inline-result",
        "tasks-ttl-shape",
      ]);
      expect(result.target).toBe("https://example.test/mcp");
      expect(result.discovery.protocolVersion).toBe("2026-07-28");
      expect(result.checks.map((check) => check.status)).toEqual([
        "skipped",
        "passed",
      ]);
      expect(result.outcome).toBe("incomplete");
    }
  });
  it("keeps the target fallback when no group reached a server", () => {
    const first = taskGroupFailure(
      ["tasks-inline-result"],
      "Missing tool",
      "alpha"
    );
    const second = taskGroupFailure(["tasks-ttl-shape"], "Timed out", "beta");
    expect(mergeTasksConformanceResults([first, second]).target).toBe("alpha");
    expect(mergeTasksConformanceResults([]).target).toBe("");
  });
  it("preserves completed results when another group times out and grades each check once", () => {
    const first = taskGroupFailure(
      ["tasks-ttl-shape", "tasks-invalid-task-id-rejected"],
      "unused",
      "test"
    );
    first.checks = first.checks.map((check) => ({
      ...check,
      status: "passed",
      skipReason: undefined,
      error: undefined,
    }));
    const second = taskGroupFailure(
      ["tasks-inline-result", "tasks-invalid-task-id-rejected"],
      "Request timed out",
      "test"
    );
    const result = mergeTasksConformanceResults(
      [first, second],
      [
        "tasks-ttl-shape",
        "tasks-inline-result",
        "tasks-invalid-task-id-rejected",
      ]
    );
    expect(result.outcome).toBe("incomplete");
    expect(result.checks).toHaveLength(3);
    expect(result.checks[0]?.status).toBe("passed");
    expect(result.checks[1]?.error?.message).toBe("Request timed out");
    expect(result.checks[2]?.skipReason).toBe("could-not-run");
  });
  it("omits singular discovery labels for multiple tools and tasks", () => {
    const first = taskGroupFailure(["tasks-ttl-shape"], "unavailable", "test");
    const second = taskGroupFailure(
      ["tasks-inline-result"],
      "unavailable",
      "test"
    );
    first.discovery = {
      ...first.discovery,
      probedTool: "one",
      createdTaskId: "1",
    };
    second.discovery = {
      ...second.discovery,
      probedTool: "two",
      createdTaskId: "2",
    };
    expect(
      mergeTasksConformanceResults([first, second]).discovery
    ).not.toHaveProperty("probedTool");
    expect(
      mergeTasksConformanceResults([first, second]).discovery
    ).not.toHaveProperty("createdTaskId");
  });
  it("gives the partial-update check its own task, with its answers", () => {
    const id = "tasks-partial-update-keeps-unanswered";
    const inputResponses = { name: { action: "accept" } };
    const groups = planTasksConformance({
      toolName: "job",
      inputResponses,
      checkIds: ["tasks-update-ack-shape", id, "tasks-inline-result"],
    });
    const own = groups.find((group) => group.checkIds.includes(id));
    expect(own?.checkIds).toEqual([id]);
    expect(own?.inputResponses).toEqual(inputResponses);
    expect(
      validateTaskOverrides({ [id]: { toolName: "job", inputResponses } })
    ).toEqual({ [id]: { toolName: "job", inputResponses } });
  });
  it("puts the partial-update check on the shared task when it has no answers", () => {
    // With no answers it can only skip, so a task of its own would call the
    // tool again for nothing.
    const id = "tasks-partial-update-keeps-unanswered";
    const groups = planTasksConformance({
      toolName: "job",
      checkIds: ["tasks-ttl-shape", "tasks-update-ack-shape", id],
    });
    expect(groups.map((group) => group.checkIds)).toEqual([
      ["tasks-ttl-shape", "tasks-update-ack-shape", id],
    ]);
  });
  it("gives the listen check its own task", () => {
    const id = "tasks-listen-no-progress-or-log";
    const groups = planTasksConformance({
      toolName: "job",
      checkIds: ["tasks-ttl-shape", id, "tasks-inline-result"],
    });
    expect(groups.map((group) => group.checkIds)).toEqual([
      ["tasks-ttl-shape", "tasks-inline-result"],
      [id],
    ]);
  });
});
