import { createRef } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ServerWithName } from "@/hooks/use-app-state";
import type { EventsConformanceModeInput } from "@/shared/conformance-events-input";
import {
  EventsConformanceSection,
  type EventsFormHandle,
  type EventsFormResult,
} from "../EventsConformanceSection";
import { savedEventsRequest } from "../events-request";

const { hosted, listTools, listEvents, savedPosts } = vi.hoisted(() => ({
  hosted: vi.fn(),
  listTools: vi.fn(),
  listEvents: vi.fn(),
  savedPosts: vi.fn(),
}));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: hosted }));
vi.mock("@mcpjam/sdk/browser", async (importOriginal) => {
  const { eventsRuleCatalog } = await import("@/test/mocks/events-rule-checks");
  return {
    ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
    EVENTS_RULE_CHECK_CATALOG: eventsRuleCatalog.map((check) =>
      check.id === "events-3" ? { ...check, takesReplayLimit: true } : check,
    ),
  };
});
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useQuery: savedPosts,
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
}));
vi.mock("@/lib/apis/mcp-tools-api", () => ({ listTools }));
vi.mock("@/lib/apis/mcp-events-api", () => ({
  loadEventsCatalog: async () => ({
    events: listEvents(),
    support: { declared: true, handshakeObserved: true, listChanged: false },
  }),
}));

const id = "events-3";
const title = "Polls for an event";
const noEvent = "Choose the event your trigger makes.";
const noLimit = "Enter a whole number from 1 to 1000.";
const noTool = "Choose a tool that makes this event.";
const noUrl = "Enter a URL that makes this event.";
const publish = { kind: "tool" as const, toolName: "publish" };

const formRef = createRef<EventsFormHandle>();

/** Open the check's card, with these inputs saved for it, not ticked yet. */
async function open(saved: Partial<EventsConformanceModeInput> = {}) {
  const view = render(
    <EventsConformanceSection
      formRef={formRef}
      server={{ name: "Shop" } as ServerWithName}
      persist={{ projectId: "project", serverId: "server" }}
      savedInput={{ checkInputs: { [id]: { ...saved, enabled: false } } }}
    />,
  );
  fireEvent.click(screen.getByText("Events"));
  fireEvent.click(screen.getByText(title));
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "Event" }),
    ).not.toHaveTextContent("Loading"),
  );
  return view;
}
const box = () => screen.getByLabelText(`Run ${title}`);
const tick = () => fireEvent.click(box());
const redTexts = () =>
  screen.queryAllByRole("alert").map((text) => text.textContent);
const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });
const limit = () => screen.getByLabelText("Replay limit");
/** What Run takes from the form. */
async function collect() {
  let collected: EventsFormResult | undefined;
  await act(async () => {
    collected = await formRef.current!.collect([]);
  });
  return collected;
}
async function sent() {
  const events = (await collect())?.events;
  if (!events || !("checkIds" in events)) throw new Error("No Events run");
  expect(events.checkIds).toEqual([id]);
  return events.checkInputs!;
}

beforeEach(() => {
  hosted.mockReturnValue(false);
  listTools.mockResolvedValue({ tools: [] });
  listEvents.mockReturnValue([
    { name: "order", delivery: ["poll"], inputSchema: { type: "object" } },
  ]);
  savedPosts.mockReset();
});

it("says at each box what is missing, until it is filled in", async () => {
  await open();
  // Nothing is asked for while the check will not run.
  expect(redTexts()).toEqual([]);
  expect(screen.getByText("Needs input")).toBeVisible();
  expect(screen.queryByText(/check needs input/)).toBeNull();

  tick();
  expect(redTexts()).toEqual([noEvent, noLimit, noTool]);
  expect(screen.getByText(/check needs input/)).toBeVisible();
  expect(box()).not.toBeChecked();
  expect(screen.getByText("0/5 checks selected")).toBeVisible();

  const event = screen.getByRole("combobox", { name: "Event" });
  expect(event).toHaveTextContent("Choose an event");
  expect(event).toHaveAccessibleDescription(noEvent);
  fireEvent.click(event);
  expect(screen.queryByText("Automatic")).toBeNull();
  fireEvent.click(screen.getByText("order"));
  expect(redTexts()).toEqual([noLimit, noTool]);
  expect(screen.queryByText("Subscription arguments")).toBeNull();

  type(limit(), "2");
  expect(redTexts()).toEqual([noTool]);
  // No tool yet, so no arguments to ask for.
  expect(screen.queryByText("Tool arguments")).toBeNull();
  type(screen.getByPlaceholderText(/Tool name/), "publish");
  expect(redTexts()).toEqual([]);
  expect(screen.getByText("Tool arguments")).toBeVisible();
  expect(screen.queryByText(/needs input/i)).toBeNull();
  expect(box()).toBeChecked();
  expect(screen.getByText("1/5 checks selected")).toBeVisible();
  expect(await sent()).toEqual({
    [id]: {
      eventName: "order",
      trigger: publish,
      waitForEventMs: 5000,
      replayLimit: 2,
    },
  });
});

it("makes the events itself, also when a wait was saved", async () => {
  listTools.mockResolvedValue({
    tools: [{ name: "publish", inputSchema: { type: "object" } }],
  });
  await open({ trigger: { kind: "wait" }, waitForEventMs: 60000 });
  expect(await screen.findByText("Choose a tool")).toBeVisible();
  fireEvent.click(screen.getByText("Timing"));
  expect(screen.getByLabelText("Polling wait for event (ms)")).toHaveValue(
    5000,
  );
  expect(screen.queryByText("Trigger delay")).toBeNull();

  fireEvent.keyDown(screen.getByRole("combobox", { name: "Polling trigger" }), {
    key: "Enter",
  });
  const kinds = screen.getAllByRole("option").map((kind) => kind.textContent);
  expect(kinds).toEqual(["Call MCP tool", "POST URL"]);
  fireEvent.click(screen.getByRole("option", { name: "POST URL" }));
  expect(redTexts()).toEqual([noEvent, noLimit, noUrl]);
});

it.each([
  [
    "event",
    { replayLimit: 100, trigger: publish },
    { eventName: "", replayLimit: 100 },
  ],
  ["limit", { eventName: "order", trigger: publish }, { eventName: "order" }],
  [
    "tool",
    { eventName: "order", replayLimit: 100 },
    { eventName: "order", replayLimit: 100 },
  ],
])("still runs without the %s, and fires nothing", async (_, saved, target) => {
  await open(saved);
  tick();
  expect(redTexts()).toHaveLength(1);
  expect(await sent()).toEqual({ [id]: target });
});

it.each([
  ["no events", []],
  ["an event it cannot use", [{ name: "order", delivery: [] }]],
])("asks for nothing on a server with %s", async (_, events) => {
  listEvents.mockReturnValue(events);
  await open({ eventName: "order", replayLimit: 2 });
  tick();
  expect(redTexts()).toEqual([]);
  expect(box()).toBeChecked();
  // The result says why the check does not apply.
  expect(await sent()).toEqual({});
});

it("saves the limit, and stops a run on one that is out of range", async () => {
  const view = await open({ eventName: "order", trigger: publish });
  type(limit(), "1001");
  expect(redTexts()).toEqual([noLimit]);
  expect(await collect()).toBeUndefined();
  expect(
    screen.getByText(/must be a whole number from 1 to 1000/),
  ).toBeVisible();

  type(limit(), "1000");
  expect((await sent())[id]?.replayLimit).toBe(1000);
  const saved = (await collect())?.input?.checkInputs?.[id];
  expect(saved?.replayLimit).toBe(1000);
  view.unmount();
  await open(saved);
  expect(limit()).toHaveValue(1000);
});

it("drops a saved delay, which the card has no box for", async () => {
  const trigger = { ...publish, delayMs: 500 };
  await open({ eventName: "order", replayLimit: 2, trigger });
  tick();
  expect((await sent())[id]?.trigger).toEqual(publish);
});

it.each([
  ["a tool, without its delay", { ...publish, delayMs: 500 }, publish],
  ["no wait, which makes no events", { kind: "wait" as const }, undefined],
])("sends %s, when the saved picks run again", (_, trigger, sentTrigger) => {
  const input = { enabled: true, eventName: "order", replayLimit: 2, trigger };
  const again = savedEventsRequest({
    projectId: "project",
    serverName: "Shop",
    input: { checkInputs: { [id]: input } },
    pushAndShoulds: false,
  });
  expect(again?.checkInputs?.[id]).toMatchObject({
    eventName: "order",
    replayLimit: 2,
  });
  expect(again?.checkInputs?.[id]?.trigger).toEqual(sentTrigger);
});

it("does not ask for a saved URL while it is still loading", async () => {
  hosted.mockReturnValue(true);
  const saved = { eventName: "order", replayLimit: 2 };
  const view = await open({ ...saved, trigger: { kind: "url" } });
  tick();
  expect(screen.queryByText(/needs input/i)).toBeNull();
  view.unmount();

  savedPosts.mockReturnValue([]);
  await open({ ...saved, trigger: { kind: "url" } });
  tick();
  expect(redTexts()).toEqual([noUrl]);
});

it("is the card of events-5 in the real catalog", async () => {
  const { EVENTS_RULE_CHECK_CATALOG: catalog } = await vi.importActual<
    typeof import("@mcpjam/sdk/browser")
  >("@mcpjam/sdk/browser");
  const ids = catalog.filter((c) => c.takesReplayLimit).map((c) => c.id);
  expect(ids).toEqual(["events-5"]);
});
