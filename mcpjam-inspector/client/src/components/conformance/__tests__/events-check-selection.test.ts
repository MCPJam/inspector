import { describe, expect, it, vi } from "vitest";
import type { EventsRuleCheckId } from "@mcpjam/sdk/browser";
import {
  eventsCheckSelection,
  eventsTriggerActions,
} from "../events-check-selection";

vi.mock("@mcpjam/sdk/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
  EVENTS_RULE_CHECK_CATALOG: (await import("@/test/mocks/events-rule-checks"))
    .eventsRuleCatalog,
}));

const all = new Set<EventsRuleCheckId>([
  "events-1",
  "events-2",
  "events-3",
  "events-4",
  "events-5",
  "events-6",
  "events-7",
]);

describe("Events picker", () => {
  it("lists only the rule checks, and keeps push-only ones local", () => {
    const hosted = eventsCheckSelection(true, ["webhook", "poll"], all, true);
    expect(hosted.catalog.map(({ id }) => id)).toEqual([...all]);
    expect(hosted.disabled).toEqual(new Map([["events-1", "Local only"]]));
    expect(hosted.checkIds).toEqual([
      "events-2",
      "events-3",
      "events-4",
      "events-5",
      "events-6",
      "events-7",
    ]);
  });

  it("leaves the push-only and SHOULD checks out until their flag is on", () => {
    const modes = ["webhook", "poll", "push"] as const;
    for (const hosted of [true, false]) {
      const off = eventsCheckSelection(hosted, modes, all, false);
      const ids = ["events-2", "events-3", "events-4", "events-5", "events-6"];
      expect(off.catalog.map(({ id }) => id)).toEqual(ids);
      // A picked one does not run either.
      expect(off.checkIds).toEqual(ids);
      expect(off.disabled.size).toBe(0);
    }
    // A check with another mode keeps push among its modes.
    expect(
      eventsCheckSelection(false, modes, all, false).catalog[0],
    ).toMatchObject({ id: "events-2", note: "Polling, Push, Webhook" });

    const on = eventsCheckSelection(false, modes, all, true);
    expect(on.catalog[0]).toMatchObject({ id: "events-1", note: "Push" });
    expect(on.checkIds).toEqual([...all]);
  });

  it("passes on the description of a check that has one", () => {
    const { catalog } = eventsCheckSelection(false, ["poll"], all, true);
    const descriptionOf = (id: string) =>
      catalog.find((entry) => entry.id === id)?.description;
    expect(descriptionOf("events-3")).toBe(
      "The event must happen during the check.",
    );
    expect(descriptionOf("events-2")).toBeUndefined();
  });

  it("offers a check when the server has any of its delivery modes", () => {
    const { disabled, checkIds } = eventsCheckSelection(
      false,
      ["poll"],
      all,
      true,
    );
    expect(checkIds).toEqual(["events-2", "events-3"]);
    expect(disabled.get("events-1")).toBe("Push unavailable");
    expect(disabled.get("events-4")).toBe("Webhook unavailable");
  });

  it("previews a trigger only for a picked check that fires one", () => {
    const target = {
      eventName: "order",
      trigger: { kind: "tool" as const, toolName: "create" },
    };
    const inputs = {
      "events-3": target,
      "events-4": target,
      "events-5": target,
    };
    expect(
      eventsTriggerActions(["events-3", "events-5"], inputs).map(
        ({ groupId, sendsRequest }) => [groupId, sendsRequest],
      ),
    ).toEqual([["events-3", true]]);
    expect(eventsTriggerActions(["events-3"], {})).toEqual([]);
  });
});
