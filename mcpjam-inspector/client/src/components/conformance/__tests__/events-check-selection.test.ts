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
]);

describe("Events picker", () => {
  it("lists only the rule checks, and keeps push-only ones local", () => {
    const hosted = eventsCheckSelection(true, ["webhook", "poll"], all);
    expect(hosted.catalog.map(({ id }) => id)).toEqual([...all]);
    expect(hosted.disabled).toEqual(new Map([["events-1", "Local only"]]));
    expect(hosted.checkIds).toEqual([
      "events-2",
      "events-3",
      "events-4",
      "events-5",
      "events-6",
    ]);
  });

  it("passes on the description of a check that has one", () => {
    const { catalog } = eventsCheckSelection(false, ["poll"], all);
    const descriptionOf = (id: string) =>
      catalog.find((entry) => entry.id === id)?.description;
    expect(descriptionOf("events-3")).toBe(
      "The event must happen during the check.",
    );
    expect(descriptionOf("events-2")).toBeUndefined();
  });

  it("offers a check when the server has any of its delivery modes", () => {
    const { disabled, checkIds } = eventsCheckSelection(false, ["poll"], all);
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
