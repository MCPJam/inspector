/**
 * `tasks-ttl-integer-shape` (T13) on the 2025-11-25 wire.
 *
 * schema/2025-11-25/schema.json types `Task.ttl` as `["integer", "null"]` and
 * `Task.pollInterval` as `"integer"`. The schema is generated with
 * `--defaultNumberType integer`, and a field that may be fractional says so
 * with `@TJS-type number`; these two do not. So a fractional value, or a
 * number sent as a string, is out of schema on this wire too, and the check
 * grades it instead of skipping it as "extension only".
 *
 * Driven end to end against the raw 2025-11-25 fixture: the creation result
 * (`CreateTaskResult.task`) and every `tasks/get` answer are a `Task`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type { MCPTasksCheckResult } from "../../src/tasks-conformance/index.js";
import {
  LEGACY_TASK_TOOL_NAME,
  serveLegacyTasksFixture,
  type LegacyTasksFixtureOptions,
} from "../support/legacy-tasks-fixture.js";

const ID = "tasks-ttl-integer-shape";
const closers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

async function run(
  options: LegacyTasksFixtureOptions = {},
  toolName: string | undefined = LEGACY_TASK_TOOL_NAME
): Promise<MCPTasksCheckResult> {
  const fixture = await serveLegacyTasksFixture({
    pollInterval: 5,
    ...options,
  });
  closers.push(() => fixture.close());
  const result = await new MCPTasksConformanceTest({
    url: fixture.url,
    mcpProtocolVersion: "2025-11-25",
    timeout: 10_000,
    ...(toolName ? { toolName } : {}),
    pollTimeoutMs: 5_000,
    checkIds: [ID],
  } as never).run();
  const found = result.checks.find((entry) => entry.id === ID);
  if (!found) throw new Error(`${ID} was not produced`);
  return found;
}

const verdict = (check: MCPTasksCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

describe("TTL And Poll Interval Are Integers on 2025-11-25", () => {
  it("passes integer ttl and pollInterval (T13.P1)", async () => {
    const check = await run();
    expect([verdict(check), check.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
  });

  it("passes a null ttl, which means unlimited", async () => {
    const check = await run({
      taskFields: { creation: { ttl: null }, get: { ttl: null } },
    });
    expect(verdict(check)).toBe("passed");
  });

  it("fails a fractional ttl (T13.F1)", async () => {
    const check = await run({ taskFields: { get: { ttl: 60_000.5 } } });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "ttl is 60000.5, which is not an integer"
    );
  });

  it("fails a fractional pollInterval (T13.F1)", async () => {
    const check = await run({ taskFields: { get: { pollInterval: 1_000.5 } } });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "pollInterval is 1000.5, which is not an integer"
    );
  });

  it("fails a ttl sent as a string (T13.F2)", async () => {
    const check = await run({ taskFields: { get: { ttl: "60000" } } });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      'ttl is "60000", a string, which is not an integer'
    );
  });

  it("fails a fractional ttl on the creation result even when every read is clean", async () => {
    const check = await run({ taskFields: { creation: { ttl: 60_000.5 } } });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "tools/call: ttl is 60000.5, which is not an integer"
    );
  });

  // The creation's `Task` is graded as it is, extra fields and all: the
  // shape guard that tells a flat extension task from a tool result does not
  // apply to `CreateTaskResult.task`, which is a `Task` by position.
  it("fails a fractional creation ttl when the creation task also carries content", async () => {
    const check = await run({
      taskFields: { creation: { ttl: 60_000.5, content: [] } },
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "tools/call: ttl is 60000.5, which is not an integer"
    );
  });

  it("fails a null pollInterval, which the schema does not allow", async () => {
    const check = await run({ taskFields: { get: { pollInterval: null } } });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "pollInterval is null, which is not an integer"
    );
  });

  it("could not run when no task was made (T13.W1)", async () => {
    // The only tool does not run as a task, so there is nothing to read.
    const check = await run({ toolTaskSupport: null }, undefined);
    expect(verdict(check)).toBe("could-not-run");
  });
});
