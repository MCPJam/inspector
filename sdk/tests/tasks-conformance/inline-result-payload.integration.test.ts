/**
 * `tasks-inline-result` grades WHAT the finished task hands back, not only
 * that something came back (catalog T7.F1, T7.F2, T7.F3).
 *
 * 2025-11-25 tasks.mdx:466: for a task in a terminal status, `tasks/result`
 * MUST return "exactly what the underlying request would have returned". The
 * underlying request is a `tools/call`, so that is a `CallToolResult`, whose
 * `content` is required. tasks.mdx:755: the `tasks/result` response MUST
 * include the `io.modelcontextprotocol/related-task` key in `_meta`.
 *
 * 2026-07-28: a completed task MUST carry its result inline on `tasks/get`.
 * The client refuses a completed task without one, so the run reads the raw
 * answer instead of reporting that it could not run.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckResult,
  MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
import {
  LEGACY_TASK_ID,
  LEGACY_TASK_TOOL_NAME,
  RELATED_TASK_META_KEY,
  serveLegacyTasksFixture,
  type LegacyTasksFixtureOptions,
} from "../support/legacy-tasks-fixture.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  TASK_TOOL_NAME,
  serveExtensionTasksFixture,
  taskTool,
} from "../support/extension-tasks-fixture.js";

const closers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

function inline(result: MCPTasksConformanceResult): MCPTasksCheckResult {
  const found = result.checks.find(
    (entry) => entry.id === "tasks-inline-result"
  );
  if (!found) throw new Error("tasks-inline-result was not produced");
  return found;
}

const verdict = (check: MCPTasksCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

async function runLegacy(options: LegacyTasksFixtureOptions = {}) {
  const fixture = await serveLegacyTasksFixture(options);
  closers.push(() => fixture.close());
  return inline(
    await new MCPTasksConformanceTest({
      url: fixture.url,
      mcpProtocolVersion: "2025-11-25",
      timeout: 10_000,
      toolName: LEGACY_TASK_TOOL_NAME,
      pollTimeoutMs: 5_000,
      checkIds: ["tasks-inline-result"],
    } as never).run()
  );
}

describe("2025-11-25: tasks/result must return the tool's result with the related-task key", () => {
  it("passes the tool's result with the related-task key (T7.P1)", async () => {
    expect(verdict(await runLegacy())).toBe("passed");
  });

  it("fails an answer with no result in it (T7.F1)", async () => {
    const check = await runLegacy({
      tasksResultAnswer: {
        _meta: { [RELATED_TASK_META_KEY]: { taskId: LEGACY_TASK_ID } },
      },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "tasks/result must return exactly what the tools/call would have returned"
    );
    expect(check.error?.message).toContain("no content array");
  });

  it("fails a task object where the tool's result belongs (T7.F2)", async () => {
    const check = await runLegacy({
      tasksResultAnswer: {
        taskId: LEGACY_TASK_ID,
        status: "completed",
        createdAt: "2026-07-27T00:00:00Z",
        lastUpdatedAt: "2026-07-27T00:00:01Z",
        ttl: 60_000,
      },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("returned a task object");
  });

  it("fails a result without the related-task key (T7.F3)", async () => {
    const check = await runLegacy({ omitRelatedTaskMeta: true });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      `tasks/result must include _meta["${RELATED_TASK_META_KEY}"] with taskId "${LEGACY_TASK_ID}"`
    );
  });

  it("fails a related-task key naming another task", async () => {
    const check = await runLegacy({
      tasksResultAnswer: {
        content: [{ type: "text", text: "task done" }],
        _meta: { [RELATED_TASK_META_KEY]: { taskId: "some-other-task" } },
      },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain('got "some-other-task"');
  });
});

describe("2026-07-28: a completed task without its result fails (T7.F1)", () => {
  it("fails instead of could not run when the client refused the completed task", async () => {
    const fixture = await serveExtensionTasksFixture({
      tools: {
        [TASK_TOOL_NAME]: taskTool([
          { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
          {
            status: "completed",
            ttlMs: 30_000,
            result: {
              content: [{ type: "text", text: "done" }],
              isError: false,
            },
          },
        ]),
      },
      misbehave: { omitStatusPayload: true },
    });
    closers.push(() => fixture.close());

    const check = inline(
      await new MCPTasksConformanceTest({
        url: fixture.url,
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 10_000,
        toolName: TASK_TOOL_NAME,
        pollTimeoutMs: 5_000,
        checkIds: ["tasks-inline-result"],
      } as never).run()
    );

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "a completed task must carry its result INLINE on tasks/get"
    );
  });
});

describe("the result and error are checked against the schema (Nacho's review on #8485)", () => {
  const related = {
    _meta: { [RELATED_TASK_META_KEY]: { taskId: LEGACY_TASK_ID } },
  };

  it("2025-11-25: fails a content entry that is not a content block", async () => {
    const check = await runLegacy({
      tasksResultAnswer: { content: [{}], ...related },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "tasks/result content[0] is not a valid content block"
    );
  });

  it('2025-11-25: passes a valid result that also carries resultType "task"', async () => {
    // The 2025-11-25 CallToolResult allows extra members, and resultType is
    // the extension's discriminator, not this wire's.
    const check = await runLegacy({
      tasksResultAnswer: { content: [], resultType: "task", ...related },
    });

    expect(verdict(check)).toBe("passed");
  });

  async function runExtension(final: Record<string, unknown>) {
    const fixture = await serveExtensionTasksFixture({
      tools: {
        [TASK_TOOL_NAME]: taskTool([
          { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
          { ttlMs: 30_000, ...final } as never,
        ]),
      },
    });
    closers.push(() => fixture.close());
    return inline(
      await new MCPTasksConformanceTest({
        url: fixture.url,
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 10_000,
        toolName: TASK_TOOL_NAME,
        pollTimeoutMs: 5_000,
        checkIds: ["tasks-inline-result"],
      } as never).run()
    );
  }

  it("2026-07-28: fails a completed task whose result is a string", async () => {
    const check = await runExtension({
      status: "completed",
      result: {},
      extra: { result: "done" },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "a completed task's result must be the tools/call result, a CallToolResult object; got a string"
    );
  });

  it("2026-07-28: fails a completed task whose result has a content entry that is not a content block", async () => {
    const check = await runExtension({
      status: "completed",
      result: { content: [{}] },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "result content[0] is not a valid content block"
    );
  });

  it("2026-07-28: fails a completed tool result with non-object metadata", async () => {
    const check = await runExtension({
      status: "completed",
      result: { content: [], _meta: "invalid" },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("_meta must be an object");
  });

  it("2026-07-28: fails a failed task whose error code is a string", async () => {
    const check = await runExtension({
      status: "failed",
      error: { code: -32603, message: "x" },
      extra: { error: { code: "bad", message: "failure" } },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "a failed task's error must be a JSON-RPC error object with a numeric code and a string message"
    );
  });

  // tasks.md:331: a cancelled task is returned with status "cancelled" and
  // nothing else; the result and error rules are for completed and failed
  // tasks (:330, :332). No payload, nothing to grade (catalog T7.S1).
  it("2026-07-28: is not applicable to a task that ended cancelled", async () => {
    const check = await runExtension({ status: "cancelled" });

    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("cancelled");
  });

  it("2026-07-28: still passes a completed task with a valid result and a failed one with a valid error", async () => {
    expect(
      verdict(
        await runExtension({
          status: "completed",
          result: { content: [{ type: "text", text: "done" }], isError: false },
        })
      )
    ).toBe("passed");
    expect(
      verdict(
        await runExtension({
          status: "failed",
          error: { code: -32603, message: "it broke" },
        })
      )
    ).toBe("passed");
  });
});
