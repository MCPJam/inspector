/**
 * `tasks-undeclared-unknown-task-rejected` against the fixture table Lean
 * checked (`sdk/verification/Conformance/UndeclaredUnknownTask.lean`). The
 * table's `expected` is the verdict under ruling CQT-185-B (18 Dec: either
 * code on tasks/get, -32021 only on tasks/update and tasks/cancel), and
 * `contested` marks the answers the two readings grade differently.
 *
 * The extension fixture server answers the fixture's method as the table says,
 * over a real socket, and the other two methods as a conformant server does.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { conformanceRuling } from "../../src/conformance-rulings.js";
import {
  MCPTasksConformanceTest,
  type MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  serveExtensionTasksFixture,
  type ExtensionTasksMisbehavior,
} from "../support/extension-tasks-fixture.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "tasks-undeclared-unknown-task-rejected";
const METHODS = ["tasks/get", "tasks/update", "tasks/cancel"] as const;

const Answer = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("serverError"),
    status: z.number().int(),
    code: z.number().int(),
  }),
  z.object({ kind: z.literal("served") }),
]);

const Fixture = z.object({
  id: z.string(),
  method: z.enum(METHODS),
  answer: Answer,
  expected: Verdict,
  contested: z.boolean(),
  ifCapabilityFirst: Verdict,
});
type Fixture = z.infer<typeof Fixture>;

const table = loadFixtureTable(
  "undeclared-unknown-task.json",
  z.object({
    ...tableHeader,
    ruling: z.object({
      id: z.string(),
      decidedOn: z.string(),
      reading: z.string(),
      alternative: z.string(),
    }),
    fixtures: z.array(Fixture).min(1),
  })
);

/** A verdict as the table spells it: a skipped check reads as its reason. */
const verdict = (check: MCPTasksCheckResult | undefined) =>
  check?.status === "skipped" ? check.skipReason : check?.status;

/** The probe the check records for the fixture's method. */
const Probes = z.object({
  probes: z.array(
    z.object({
      method: z.string(),
      outcome: z.string(),
      code: z.number().optional(),
      httpStatus: z.number().optional(),
    })
  ),
});

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function misbehaveFor(fixture: Fixture): ExtensionTasksMisbehavior {
  const { method, answer } = fixture;
  return {
    undeclaredUnknownTask: {
      [method]:
        answer.kind === "served"
          ? "served"
          : { code: answer.code, httpStatus: answer.status },
    },
  };
}

/** What the probe of the fixture's method must show, whatever the verdict. */
function observedAs(fixture: Fixture) {
  const { answer } = fixture;
  if (answer.kind === "served") return { outcome: "answered" };
  return answer.code === -32021
    ? { outcome: "rejected", code: -32021, httpStatus: answer.status }
    : { outcome: "wrong-code", code: answer.code };
}

describe("tasks-undeclared-unknown-task-rejected replays the Lean-checked table", () => {
  it("is the table for this check, graded by ruling CQT-185-B (either code on tasks/get)", () => {
    expect(table.check).toBe(ID);
    // The SDK records the same decision the Lean model grades by.
    const ruling = conformanceRuling("CQT-185-B");
    expect(ruling.checkId).toBe(ID);
    expect(table.ruling).toEqual({
      id: ruling.id,
      decidedOn: ruling.decision?.decidedOn,
      reading: ruling.decision?.reading,
      alternative: ruling.currentReading,
    });
    // Only -32602 on tasks/get splits the two readings.
    expect(
      table.fixtures
        .filter((fixture) => fixture.contested)
        .map((fixture) => fixture.id)
    ).toEqual(["get-32602", "get-32602-on-400"]);
    expect(
      table.fixtures.every(
        (fixture) =>
          fixture.contested === (fixture.expected !== fixture.ifCapabilityFirst)
      )
    ).toBe(true);
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked, and leaves it unscored",
    async (fixture) => {
      const served = await serveExtensionTasksFixture({
        misbehave: misbehaveFor(fixture),
      });
      closers.push(() => served.close());
      const result = await new MCPTasksConformanceTest({
        url: served.url,
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 10_000,
        checkIds: [ID],
      }).run();
      const check = result.checks.find((entry) => entry.id === ID);

      expect(verdict(check)).toBe(fixture.expected);
      // The profile ships the check pending: it reports, and no score moves.
      expect(result.profile?.pendingCheckIds).toEqual([ID]);

      // The verdict comes from the fixture's method alone: it was answered as
      // the table says, and the other two as a conformant server does.
      const { probes } = Probes.parse(check?.details);
      expect(probes.map((probe) => probe.method)).toEqual([...METHODS]);
      for (const probe of probes) {
        expect(probe).toMatchObject(
          probe.method === fixture.method
            ? observedAs(fixture)
            : { outcome: "rejected", code: -32021, httpStatus: 400 }
        );
      }
      if (fixture.expected === "failed") {
        expect(check?.error?.message).toContain(`${fixture.method} was`);
      }
    }
  );
});
