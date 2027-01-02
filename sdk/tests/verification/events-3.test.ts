/** events-3 against `sdk/verification/Conformance/Events3.lean`. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  events3,
  kindOf,
  startOf,
} from "../../src/events-conformance/rules/events-3.js";
import {
  leanCursorLegs,
  LeanMode,
  replayRuleTable,
} from "./events-rule-table.js";
import { loadFixtureTable } from "./lean-table.js";

const Start = z.enum(["now", "replayed", "refused", "unclear", "no-replay"]);

replayRuleTable(events3, leanCursorLegs(Start));

const { starts } = loadFixtureTable(
  "events-3.json",
  z.object({
    starts: z.array(
      z.strictObject({
        id: z.string(),
        mode: LeanMode,
        events: z.array(z.enum(["known", "older", "fresh"])),
        expected: Start,
      })
    ),
  })
);

describe("where a call started", () => {
  it.each(starts)("$id", ({ mode, events, expected }) => {
    expect(startOf(mode, events)).toBe(expected);
  });

  it("tells an event seen before, an older one and a fresh one apart", () => {
    const before = [
      { id: "a", at: 100 },
      { id: "b", at: 200 },
    ];
    expect(kindOf({ id: "a", at: 100 }, before)).toBe("known");
    expect(kindOf({ id: "c", at: 199 }, before)).toBe("older");
    expect(kindOf({ id: "c", at: 201 }, before)).toBe("fresh");
    // With no usable timestamp, an unknown event is never called fresh.
    expect(kindOf({ id: "c", at: Number.NaN }, before)).toBe("older");
  });
});
