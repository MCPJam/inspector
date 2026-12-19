/**
 * `tasks-get-status-valid` against the table Lean checked
 * (`sdk/verification/Conformance/TaskLifecycle.lean`), on the tasks extension
 * fixture at 2026-07-28. The table also records, per fixture, whether the
 * observed trace is a valid 2025-11-25 lifecycle; no SDK check grades that
 * yet, which the table names as a gap.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MCPTasksConformanceTest,
  type MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  serveExtensionTasksFixture,
  SYNC_TOOL_NAME,
  TASK_TOOL_NAME,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "tasks-get-status-valid";

const Status = z.enum([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
]);
const Misbehave = z
  .union([
    z.object({ status: z.string() }),
    z.object({ omitTaskFields: z.array(z.literal("status")) }),
    z.object({ statusNumber: z.number() }),
  ])
  .nullable();

const Fixture = z.object({
  id: z.string(),
  phases: z.array(Status).min(1),
  misbehave: Misbehave,
  syncTool: z.boolean(),
  expected: Verdict,
  validLifecycle2025: z.boolean(),
});
type Fixture = z.infer<typeof Fixture>;

const table = loadFixtureTable(
  "task-lifecycle.json",
  z.object({
    ...tableHeader,
    gap: z.string(),
    ruling: z.object({
      id: z.string(),
      decidedOn: z.string(),
      reading: z.string(),
    }),
    fixtures: z.array(Fixture).min(1),
  })
);

/** A verdict as the table spells it: a skipped check reads as its reason. */
const verdict = (check: MCPTasksCheckResult | undefined) =>
  check?.status === "skipped" ? check.skipReason : check?.status;

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function phasesOf(fixture: Fixture): TaskPhase[] {
  return fixture.phases.map((status, index): TaskPhase => {
    const phase: TaskPhase =
      status === "input_required"
        ? { status, awaitInputKeys: ["name"], pollIntervalMs: 5 }
        : status === "working"
          ? { status, ttlMs: 60_000, pollIntervalMs: 5 }
          : {
              status,
              ttlMs: 30_000,
              result: {
                content: [{ type: "text", text: "done" }],
                isError: false,
              },
            };
    const misbehave = fixture.misbehave;
    return misbehave && "statusNumber" in misbehave && index === 0
      ? { ...phase, extra: { status: misbehave.statusNumber } }
      : phase;
  });
}

function optionsOf(fixture: Fixture): ExtensionTasksFixtureOptions {
  const misbehave = fixture.misbehave;
  if (!misbehave || "statusNumber" in misbehave) return {};
  return "status" in misbehave
    ? { misbehave: { status: misbehave.status } }
    : { misbehave: { omitTaskFields: misbehave.omitTaskFields } };
}

describe("tasks-get-status-valid replays the Lean-checked table", () => {
  it("names the transition gap and the ruling that scopes it", () => {
    expect(table.check).toBe(ID);
    expect(table.ruling).toEqual({
      id: "TASK-A1",
      decidedOn: "2026-12-18",
      reading: "2025-11-25-only",
    });
    expect(table.gap).toContain("No check grades status transitions");
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked",
    async (fixture) => {
      const served = await serveExtensionTasksFixture({
        tools: {
          [TASK_TOOL_NAME]: taskTool(phasesOf(fixture)),
          [SYNC_TOOL_NAME]: { mode: "sync" },
        },
        ...optionsOf(fixture),
      });
      closers.push(() => served.close());
      const result = await new MCPTasksConformanceTest({
        url: served.url,
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 10_000,
        toolName: fixture.syncTool ? SYNC_TOOL_NAME : TASK_TOOL_NAME,
        pollTimeoutMs: 5_000,
        checkIds: [ID],
      }).run();
      expect(verdict(result.checks.find((entry) => entry.id === ID))).toBe(
        fixture.expected
      );
    }
  );
});
