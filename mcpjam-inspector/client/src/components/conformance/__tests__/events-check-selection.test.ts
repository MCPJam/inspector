import { describe, expect, it } from "vitest";
import { EVENTS_CHECK_CATALOG } from "@mcpjam/sdk/browser";
import { eventsCheckSelection } from "../events-check-selection";
import {
  buildEventsModeTargets,
  initialModesFromInput,
} from "../events-conformance-draft";

const all = new Set(EVENTS_CHECK_CATALOG.map(({ id }) => id));

describe("Events picker", () => {
  it("lists all 26 SDK checks and excludes incompatible ones from hosted Beta", () => {
    const selection = eventsCheckSelection(
      "beta",
      true,
      ["webhook", "poll"],
      all,
    );
    expect(selection.catalog).toHaveLength(26);
    expect(all.size).toBe(26);
    expect(selection.checkIds).toContain("events-webhook-message-id");
    expect(selection.checkIds).not.toContain(
      "events-webhook-id-equals-event-id",
    );
    expect(selection.checkIds).not.toContain("events-push-delivery");
    expect(selection.checkIds).not.toContain("events-push-heartbeat");
    expect(selection.checkIds.some((id) => id.startsWith("chatgpt-"))).toBe(
      false,
    );
    expect(selection.triggerModes).toEqual(["webhook", "poll"]);
  });

  it("keeps readiness checks for ChatGPT and respects advertised modes", () => {
    const chat = eventsCheckSelection("chatgpt", true, ["webhook"], all);
    expect(
      chat.checkIds.filter((id) => id.startsWith("chatgpt-")),
    ).toHaveLength(3);
    expect(chat.checkIds).not.toContain("events-webhook-message-id");
    expect(chat.checkIds).not.toContain("events-poll-delivery");
    expect(chat.selectedModes).toEqual(["webhook"]);
    const local = eventsCheckSelection("draft", false, ["push"], all);
    expect(local.checkIds).toContain("events-push-heartbeat");
    expect(local.triggerModes).toEqual(["push"]);
    expect(local.checkIds).not.toContain("events-delivery-signature");
  });

  it("does not validate or send a saved trigger for a static check", () => {
    const selection = eventsCheckSelection(
      "draft",
      false,
      ["poll", "webhook"],
      new Set(["events-poll-null-cursor"]),
    );
    expect(selection.selectedModes).toEqual(["poll"]);
    expect(selection.triggerModes).toEqual([]);
    const modes = initialModesFromInput(false, undefined);
    modes.poll.triggerKind = "url";
    modes.poll.triggerUrl = "not a URL";
    const built = buildEventsModeTargets({
      activeModes: selection.selectedModes,
      triggerModes: selection.triggerModes,
      modes,
    });
    expect(built).toMatchObject({
      ok: true,
      targets: { poll: { eventName: "" } },
    });
    if (built.ok) expect(built.targets.poll).not.toHaveProperty("trigger");
  });
});
