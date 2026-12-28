import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { copyToClipboard } from "@/lib/clipboard";
import type {
  EventsFeedEntryView,
  EventsSubscriptionView,
} from "@/shared/events-api";
import { EventOccurrenceDetails } from "../EventsFeedPanel";
import { EventsActivity } from "../EventsActivity";
import type { EventsFeedStatus } from "../use-events-feed";

vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));

const subscription: EventsSubscriptionView = {
  id: "row",
  logicalId: "selected",
  serverId: "github",
  eventName: "issue.updated",
  arguments: { repo: "inspector" },
  mode: "webhook",
  desiredState: "active",
  observedState: "active",
  generation: 1,
  consecutiveFailures: 0,
  locality: "hosted",
};

function entry(
  seq: number,
  overrides: Partial<EventsFeedEntryView> = {},
): EventsFeedEntryView {
  return {
    seq,
    logicalSubscriptionId: "selected",
    kind: "event",
    origin: "webhook",
    namespace: "live",
    name: "issue.updated",
    receivedAt: 1000 * seq,
    eventId: "evt-" + seq,
    data: { issue: seq },
    ...overrides,
  };
}

function activity(
  entries: EventsFeedEntryView[],
  selected = subscription,
  status: EventsFeedStatus = "live",
  hasGap = false,
) {
  return (
    <EventsActivity
      activeTab="subscriptions"
      hosted
      subscription={selected}
      notice={null}
      registryError={null}
      subscriptionsUnavailable={false}
      subscriptionsLoading={false}
      busySubscriptionId={null}
      slotStates={{}}
      onSubscriptionAction={vi.fn()}
      entries={entries}
      gaps={hasGap ? [{ fromSeq: 1, toSeq: 2, at: 100 }] : []}
      feedStatus={status}
      feedError={null}
      labelForEntry={() => undefined}
      rejections={[]}
    />
  );
}

it("lets you collapse nested occurrence data and treats markup as text", () => {
  const title = "<img src=x onerror=alert(1)>";
  const occurrence = entry(1, { data: { issue: { title } } });
  render(
    <ul>
      <EventOccurrenceDetails entry={occurrence} />
    </ul>,
  );

  const payload = screen.getByTestId("event-data");
  expect(payload).toHaveTextContent(title);
  expect(payload.querySelector("img")).toBeNull();
  const toggle = () =>
    within(payload).getByRole("button", { name: "Toggle root.issue" });
  fireEvent.click(toggle());
  expect(payload).not.toHaveTextContent(title);
  fireEvent.click(toggle());
  expect(payload).toHaveTextContent(title);
});

describe("selected subscription", () => {
  it("follows journal order, scopes by logical ID and keeps copy attached to the expanded arrival", () => {
    vi.mocked(copyToClipboard).mockResolvedValue(true);
    const entries = [
      entry(1),
      entry(2, { timestamp: "1990-01-01" }),
      entry(3, { logicalSubscriptionId: "row" }),
      entry(4, { kind: "terminated" }),
    ];
    Object.freeze(entries);
    const { rerender } = render(activity(entries));
    const timeline = screen.getByRole("list", { name: "Recent events" });
    const rows = within(timeline).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("evt-2");
    const older = within(rows[1]);
    expect(older.queryByText("Copy payload")).toBeNull();
    fireEvent.click(older.getByRole("button"));
    rerender(activity([...entries, entry(5)]));
    fireEvent.click(older.getByText("Copy payload"));
    expect(copyToClipboard).toHaveBeenLastCalledWith(
      JSON.stringify({ issue: 1 }, null, 2),
    );
    expect(within(timeline).getAllByRole("listitem")[0]).toHaveTextContent(
      "evt-5",
    );
    rerender(
      activity(entries, { ...subscription, id: "row", logicalId: undefined }),
    );
    expect(screen.queryByText("evt-1")).toBeNull();
    fireEvent.click(screen.getByText("Copy payload"));
    expect(copyToClipboard).toHaveBeenLastCalledWith(
      JSON.stringify({ issue: 3 }, null, 2),
    );
  });

  it("labels test and quarantined deliveries and reports clipboard denial", async () => {
    const data = {
      text: "<img src=x>",
      issue: { nested: { labels: ["one", "two"] } },
    };
    vi.mocked(copyToClipboard).mockResolvedValue(false);
    render(
      activity([
        entry(1, {
          kind: "quarantined",
          data,
          namespace: "test",
          idConflict: true,
        }),
      ]),
    );
    for (const label of ["Test", "Subscription mismatch", "Quarantined"])
      expect(screen.getByText(label)).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByText("Copy payload"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't copy the payload",
    );
    const fallback = screen.getByRole("textbox", { name: "Payload JSON" });
    expect(fallback).toHaveAttribute("readonly");
    expect(fallback).toHaveValue(JSON.stringify(data, null, 2));
    vi.mocked(copyToClipboard).mockResolvedValue(true);
    fireEvent.click(screen.getByText("Copy payload"));
    await waitFor(() => expect(fallback).not.toBeInTheDocument());
  });

  it("preserves the selected JSON when arrivals interrupt copying and manual recovery", async () => {
    vi.mocked(copyToClipboard).mockResolvedValueOnce(false);
    const first = entry(1);
    const { rerender } = render(activity([first]));
    fireEvent.click(screen.getByText("Copy payload"));
    rerender(activity([first, entry(2)]));
    const fallback = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Payload JSON",
    });
    fallback.focus();
    fallback.select();
    rerender(activity([first, entry(2), entry(3)]));
    expect(fallback).toHaveFocus();
    expect(
      fallback.value.slice(fallback.selectionStart, fallback.selectionEnd),
    ).toBe(JSON.stringify(first.data, null, 2));
    expect(screen.getAllByText("Copy payload")).toHaveLength(2);
  });

  it.each([
    ["connecting", "Loading events"],
    ["live", "No events"],
    ["error", "Disconnected"],
    ["reconnecting", "Reconnecting"],
  ] as const)("handles an empty %s feed", (status, text) => {
    render(activity([], subscription, status));
    expect(screen.getByText(new RegExp(text))).toBeVisible();
    expect(screen.queryByText("Copy payload")).toBeNull();
  });

  it("warns only for the selected journal's gap without project gaps", () => {
    const gap = entry(1, { kind: "gap" });
    const { rerender } = render(activity([gap]));
    expect(screen.getByText(/Some entries are no longer/)).toBeVisible();
    rerender(activity([{ ...gap, logicalSubscriptionId: "other" }]));
    expect(screen.queryByText(/Some entries are no longer/)).toBeNull();
  });

  it("shows gaps and never offers to copy an absent payload", () => {
    render(
      activity([entry(2, { data: undefined })], subscription, "live", true),
    );
    expect(screen.getByText(/Some entries are no longer/)).toBeVisible();
    expect(screen.getByText("No payload received.")).toBeVisible();
    expect(screen.queryByText("Copy payload")).toBeNull();
  });

  it("keeps received events on pause and exposes management through Details", () => {
    render(
      activity([entry(1)], {
        ...subscription,
        desiredState: "paused",
        observedState: "paused",
      }),
    );
    expect(screen.getByText("Resume")).toBeVisible();
    expect(screen.getByText("Copy payload")).toBeVisible();
    expect(screen.queryByText("Unsubscribe")).toBeNull();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByText("Unsubscribe")).toBeVisible();
  });
});
