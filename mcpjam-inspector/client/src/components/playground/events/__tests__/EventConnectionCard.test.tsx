import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { withDevtools } from "@/test/devtools";
import { EventConnectionCard } from "../EventConnectionCard";
import type { PlaygroundEventBinding } from "../PlaygroundEventsProvider";
import { eventTime } from "../recent-events";

const sentAt = new Date(2026, 10, 25, 14, 59, 8).getTime();
const skippedAt = new Date(2026, 10, 25, 15, 2, 41).getTime();

const binding = (
  fields: Partial<PlaygroundEventBinding> = {},
): PlaygroundEventBinding => ({
  id: "binding",
  subscriptionId: "row",
  logicalId: "logical",
  serverName: "Flights",
  eventName: "flight.status_changed",
  instructions: "Rebook if delayed",
  enabled: true,
  afterSeq: 0,
  agentScope: "chat:client",
  ownerScope: "project:host:true",
  event: { name: "flight.status_changed", delivery: ["poll"] },
  title: "Rebook MJ204 if cancelled or delayed 3h+",
  ...fields,
});

// The Playground's own handle, which alone carries the test trigger.
const PLAYGROUND = withDevtools(
  createPlaygroundTools("playground", PLAYGROUND_TOOL_VIEWS),
);

function renderCard(
  fields?: Partial<PlaygroundEventBinding>,
  { playground = true, connected = true } = {},
) {
  const actions = {
    onTrigger: vi.fn(),
    onEdit: vi.fn(),
    onTogglePause: vi.fn(),
  };
  render(
    <EventConnectionCard
      binding={binding(fields)}
      status="Listening"
      connected={connected}
      hosted={false}
      {...actions}
    />,
    playground ? { wrapper: PLAYGROUND } : undefined,
  );
  return actions;
}

describe("EventConnectionCard", () => {
  it("stays closed until opened, with the last event in the summary", () => {
    renderCard({
      recentEvents: [
        {
          key: "a",
          receivedAt: sentAt,
          origin: "poll",
          outcome: { status: "sent", message: "Event sent to agent" },
        },
      ],
    });
    expect(
      screen.getByText(
        `Flights · Listening · Last event ${eventTime(sentAt, { seconds: false })}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trigger event" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Recent events" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("opens to recent events and the connection's actions", () => {
    const actions = renderCard({
      recentEvents: [
        {
          key: "b",
          receivedAt: skippedAt,
          origin: "poll",
          outcome: { status: "skipped", message: "Agent busy" },
        },
        {
          key: "a",
          receivedAt: sentAt,
          origin: "simulation",
          outcome: { status: "sent", message: "Event sent to agent" },
        },
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: /flight\.status_changed/ }),
    );
    const rows = within(
      screen.getByRole("list", { name: "Recent events" }),
    ).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      `${eventTime(skippedAt)}Skipped`,
      `${eventTime(sentAt)}Test · Sent to agent`,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Trigger event" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit instructions" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(actions.onTrigger).toHaveBeenCalledOnce();
    expect(actions.onEdit).toHaveBeenCalledOnce();
    expect(actions.onTogglePause).toHaveBeenCalledOnce();
  });

  it("shows why the latest event was not sent while closed", () => {
    renderCard({
      recentEvents: [
        {
          key: "b",
          receivedAt: skippedAt,
          origin: "poll",
          outcome: { status: "skipped", message: "Agent busy" },
        },
      ],
    });
    expect(screen.getByRole("status")).toHaveTextContent("Agent busy");
  });

  it("draws the test trigger only from the Playground's devtools, as a client draws none", () => {
    const actions = renderCard(undefined, { playground: false });
    fireEvent.click(
      screen.getByRole("button", { name: /flight\.status_changed/ }),
    );
    expect(screen.queryByRole("button", { name: "Trigger event" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit instructions" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(actions.onEdit).toHaveBeenCalledOnce();
    expect(actions.onTogglePause).toHaveBeenCalledOnce();
    expect(actions.onTrigger).not.toHaveBeenCalled();
  });

  it("keeps the trigger off while the server is disconnected", () => {
    renderCard(undefined, { connected: false });
    fireEvent.click(
      screen.getByRole("button", { name: /flight\.status_changed/ }),
    );
    expect(
      screen.getByRole("button", { name: "Trigger event" }),
    ).toBeDisabled();
  });

  it("shows a notice about the connection while closed", () => {
    renderCard({
      enabled: false,
      notice: "Page restored. Resume to listen for new events.",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Page restored.");
  });
});
