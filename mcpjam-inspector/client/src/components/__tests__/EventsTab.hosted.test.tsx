/**
 * The Events tab in HOSTED mode: the registry is Convex (called from the
 * client), and the feed is the public inbox read with a short-lived viewer
 * token (contract C7). Hosted feed messages are one FeedEntry each (with
 * `dispatchState`), plus named events (`gap`, `dispatch`, `expired`, …).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import type { EventsAccess } from "@/shared/events-api";
import { getFunctionName, type FunctionReference } from "convex/server";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));

const mockLoadEventsCatalog = vi.fn();
const mockFetchViewerToken = vi.fn();
const mockFetchSlotState = vi.fn();
const mutations = new Map<unknown, ReturnType<typeof vi.fn>>();
const queryNames = new Set<string>();
let access: EventsAccess | Error | null;
let hostedRows: unknown[] | Error | undefined = [];

vi.mock("@/hooks/use-actor-key", () => ({ useActorKey: () => "actor-a" }));

vi.mock("@/lib/apis/mcp-events-api", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadEventsCatalog: (...args: unknown[]) => mockLoadEventsCatalog(...args),
  fetchEventsViewerToken: (...args: unknown[]) => mockFetchViewerToken(...args),
  fetchEventsSlotState: (...args: unknown[]) => mockFetchSlotState(...args),
  fetchHostedEventsFeed: vi.fn(),
  resolveHostedEventsServerId: () => "srv_convex_1",
  buildHostedEventDescriptor: async (descriptor: { delivery: string[] }) => ({
    hash: "descriptor-hash",
    delivery: descriptor.delivery,
  }),
}));

const client = (
  hostId: string,
  name: string,
  hostStyle: string,
  eventDeliveryModes: Array<"poll" | "push" | "webhook">,
) => ({
  hostId,
  name,
  hostStyle,
  eventDeliveryModes,
  hostConfigId: `cfg_${hostId}`,
  modelId: "openai/gpt-5",
  serverCount: 1,
  createdAt: 0,
  updatedAt: 0,
});
const CLIENTS = [
  client("host_chatgpt", "ChatGPT", "chatgpt", ["webhook"]),
  client("host_claude", "Claude", "claude", []),
];

vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({ hosts: CLIENTS, isLoading: false }),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (_ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    if (hostedRows instanceof Error) throw hostedRows;
    return hostedRows;
  },
  useQueries: (queries: { result?: { query: FunctionReference<"query"> } }) => {
    if (!queries.result) return {};
    const name = getFunctionName(queries.result.query);
    queryNames.add(name);
    if (name === "eventSubscriptions:access") return { result: access };
    if (name === "eventSubscriptions:list") return { result: hostedRows };
    return {};
  },
  useMutation: (ref: unknown) => {
    if (!mutations.has(ref))
      mutations.set(ref, vi.fn().mockResolvedValue(hostedRow));
    return mutations.get(ref);
  },
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("../ui/three-panel-layout", () => ({
  ThreePanelLayout: ({
    sidebar,
    content,
  }: {
    sidebar: React.ReactNode;
    content: React.ReactNode;
  }) => (
    <div>
      <div>{sidebar}</div>
      <div>{content}</div>
    </div>
  ),
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: (props: { value: unknown }) => (
    <div data-testid="json-editor">{JSON.stringify(props.value)}</div>
  ),
  ScrollableJsonView: (props: { value: unknown }) => (
    <div data-testid="json-view">{JSON.stringify(props.value)}</div>
  ),
}));

import { EventsTab } from "../EventsTab";
import { EVENT_SUBSCRIPTIONS_API } from "@/lib/apis/mcp-events-api";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  closed = false;
  private listeners = new Map<string, Array<(ev: { data: string }) => void>>();
  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, listener: (ev: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  message(data: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(data) }));
  }
  named(name: string, data: unknown) {
    act(() => {
      for (const listener of this.listeners.get(name) ?? []) {
        listener({ data: JSON.stringify(data) });
      }
    });
  }
}

const serverConfig = () =>
  ({
    transportType: "streamable-http",
    url: "https://example.com/mcp",
  }) as unknown as MCPServerConfig;

const viewerToken = (token: string) => ({
  inboxId: "inb_1",
  token,
  expiresAt: Date.now() + 10 * 60_000,
  feedUrl: "https://hooks.mcpjam.com/i/inb_1/deliveries",
  streamUrl: "https://hooks.mcpjam.com/i/inb_1/stream",
});

const hostedRow = {
  _id: "sub_convex_1",
  logicalId: "esub_hosted_1",
  projectId: "proj_1",
  binding: { serverId: "srv_convex_1" },
  locality: "hosted",
  hostId: "host_chatgpt",
  profile: "chatgpt@2026-09-30",
  eventName: "issue.created",
  arguments: {},
  mode: "webhook",
  desiredState: "active",
  observedState: "active",
  generation: 1,
  refreshBefore: null,
  callbackUrl: "https://hooks.mcpjam.com/i/inb_1/s/slot_1",
  consecutiveFailures: 0,
};

async function openWorkspaceView(name: "Occurrences" | "Subscriptions") {
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
  if (name === "Subscriptions") {
    const list = await screen.findByTestId("subscription-list");
    fireEvent.click(within(list).getAllByRole("button")[0]!);
  }
}

function subscribeButton() {
  return screen.getByRole("button", {
    name: "Subscribe",
  });
}

describe("EventsTab (hosted)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mutations.clear();
    queryNames.clear();
    access = { scope: "project" };
    FakeEventSource.instances = [];
    Object.assign(globalThis, { EventSource: FakeEventSource });
    hostedRows = [hostedRow];
    mockLoadEventsCatalog.mockResolvedValue({
      events: [
        {
          name: "issue.created",
          delivery: ["poll", "webhook"],
          inputSchema: { type: "object", properties: {} },
        },
      ],
      support: { handshakeObserved: true, declared: true, listChanged: false },
      protocolVersion: "2026-07-28",
    });
    mockFetchViewerToken
      .mockReset()
      .mockResolvedValueOnce(viewerToken("tok_1"))
      .mockResolvedValueOnce(viewerToken("tok_2"));
  });

  it("does not load Events without a project grant", () => {
    access = null;
    const { container } = render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(queryNames.has("eventSubscriptions:list")).toBe(false);
    expect(mockLoadEventsCatalog).not.toHaveBeenCalled();
    expect(mockFetchViewerToken).not.toHaveBeenCalled();
  });

  it("contains an access query failure without loading the registry", () => {
    access = new Error("Could not find public function");
    render(<EventsTab serverName="github" projectId="proj_1" />);
    expect(screen.getByText(/couldn't load event subscriptions/i)).toBeVisible();
    expect(queryNames.has("eventSubscriptions:list")).toBe(false);
    expect(mockFetchViewerToken).not.toHaveBeenCalled();
  });

  it("keeps the catalog open when the subscription list is refused", async () => {
    hostedRows = new Error("Project access denied");
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /issue.created/ }));
    const recovery =
      "Couldn't load event subscriptions. Reload the page to try again.";
    expect(await screen.findByText(recovery)).toBeVisible();
    expect(subscribeButton()).toBeDisabled();

    fireEvent.click(screen.getByRole("tab", { name: /^Subscriptions/ }));
    const notices = screen.getAllByText(recovery);
    expect(notices).toHaveLength(2);
    notices.forEach((notice) => expect(notice).toBeVisible());
    expect(screen.queryByText(/no subscriptions yet/i)).not.toBeInTheDocument();
  });

  it("opens the inbox stream with a viewer token and reconnects with a fresh one", async () => {
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(mockFetchViewerToken).toHaveBeenCalledWith("proj_1");
    const first = FakeEventSource.instances[0]!;
    expect(first.url).toBe(
      "https://hooks.mcpjam.com/i/inb_1/stream?after=0&token=tok_1",
    );

    // Unnamed messages are one hosted FeedEntry each; `dispatchState` is
    // normalized to the view's `dispatch`.
    first.message({
      seq: 3,
      kind: "event",
      origin: "webhook",
      namespace: "live",
      logicalSubscriptionId: "esub_hosted_1",
      slotId: null,
      eventId: "evt_3",
      name: "issue.created",
      receivedAt: Date.now(),
      dispatchState: "acked",
      data: { title: "hi" },
    });
    await openWorkspaceView("Occurrences");
    fireEvent.click(await screen.findByTestId("select-occurrence-3"));
    const entry = await screen.findByTestId("feed-entry");
    expect(within(entry).getByText("evt_3")).toBeInTheDocument();
    expect(within(entry).getByText("acked")).toBeInTheDocument();

    // A dispatch update for that entry.
    first.named("dispatch", {
      seq: 3,
      dispatchState: "done",
      outcome: "scheduled",
    });
    expect(
      await within(entry).findByText("done (scheduled)"),
    ).toBeInTheDocument();

    // A gap in the inbox's retained history is said out loud.
    first.named("gap", { fromSeq: 1, toSeq: 2 });
    expect(
      await screen.findByText(/Entries #1 to #2 are no longer/),
    ).toBeInTheDocument();

    // The token expired: re-authorize and continue from the last seq.
    first.named("expired", {});
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(first.closed).toBe(true);
    expect(mockFetchViewerToken).toHaveBeenCalledTimes(2);
    expect(FakeEventSource.instances[1]!.url).toBe(
      "https://hooks.mcpjam.com/i/inb_1/stream?after=3&token=tok_2",
    );
  });

  it("restores the selected hosted subscription once its registry row loads", async () => {
    const tab = <EventsTab serverConfig={serverConfig()} serverName="github" projectId="proj_1" />;
    const first = render(tab);
    await screen.findByTestId("events-activity");
    await openWorkspaceView("Subscriptions");
    first.unmount();
    hostedRows = undefined;
    const next = render(tab);
    await screen.findByTestId("events-activity");
    expect(screen.queryByTestId("subscription-sub_convex_1")).toBeNull();
    hostedRows = [hostedRow];
    next.rerender(<EventsTab serverConfig={serverConfig()} serverName="github" projectId="proj_1" />);
    expect(await screen.findByTestId("subscription-sub_convex_1")).toBeVisible();
  });

  it("renders subscription arguments and delivery status as structured JSON", async () => {
    const tripId = "a".repeat(180);
    hostedRows = [
      { ...hostedRow, arguments: { tripId }, deliveryStatus: { active: true } },
    ];
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );
    await screen.findByTestId("events-activity");
    await openWorkspaceView("Subscriptions");
    const card = within(await screen.findByTestId("subscription-sub_convex_1"));
    fireEvent.click(card.getByRole("button", { name: "Details" }));
    fireEvent.click(card.getByText("Arguments", { selector: "summary" }));
    fireEvent.click(card.getByText("Delivery status"));
    const editors = card.getAllByTestId("json-editor");
    expect(editors[0]).toHaveTextContent(JSON.stringify({ tripId }));
    expect(editors[1]).toHaveTextContent(JSON.stringify({ active: true }));
  });

  it("creates a guest subscription and reopens its stream with a fresh token", async () => {
    access = { scope: "own", logicalSubscriptionIds: [hostedRow.logicalId] };
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );

    // The registry row for this server renders, labelled with its client.
    await screen.findByTestId("events-activity");
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    await openWorkspaceView("Subscriptions");
    const card = await screen.findByTestId("subscription-sub_convex_1");
    expect(within(card).getByTestId("subscription-host")).toHaveTextContent(
      "ChatGPT",
    );

    fireEvent.click(await screen.findByRole("tab", { name: /^Events/ }));
    fireEvent.click(
      within(await screen.findByTestId("event-types")).getByRole("button", {
        name: /issue\.created/,
      }),
    );
    // Hosted webhooks need no acknowledgement: they use the public inbox.
    fireEvent.click(screen.getByRole("radio", { name: /Webhook/ }));
    expect(
      screen.queryByRole("checkbox", {
        name: /Allow plain HTTP for local development/,
      }),
    ).toBeNull();
    fireEvent.click(subscribeButton());

    const create = mutations.get(EVENT_SUBSCRIPTIONS_API.create)!;
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({
      projectId: "proj_1",
      serverId: "srv_convex_1",
      eventName: "issue.created",
      arguments: {},
      mode: "webhook",
      // No client is active, so it subscribes as MCPJam (built-in), named
      // explicitly. No profile: the client decides what it may do.
      hostId: null,
      locality: "hosted",
      descriptor: { hash: "descriptor-hash", delivery: ["poll", "webhook"] },
      protocolVersion: "2026-07-28",
    });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(FakeEventSource.instances[1]?.url).toContain("token=tok_2");
    expect(FakeEventSource.instances[0]?.closed).toBe(true);
  });

  it("subscribes as MCPJam (built-in) even when a client is active", async () => {
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
        activeHostId="host_chatgpt"
        activeHost={{ hostStyle: "chatgpt" }}
      />,
    );

    // A project-wide hosted subscription never borrows a saved client's
    // identity, and there is no picker to choose one.
    await screen.findByTestId("event-types");
    expect(screen.queryByLabelText("Events client")).toBeNull();
    fireEvent.click(await screen.findByRole("tab", { name: /^Events/ }));
    fireEvent.click(
      within(await screen.findByTestId("event-types")).getByRole("button", {
        name: /issue\.created/,
      }),
    );
    // Built-in receives every mode the hosted runtime supports.
    expect(screen.getByRole("radio", { name: /Poll/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: /Webhook/ }));
    fireEvent.click(subscribeButton());

    const create = mutations.get(EVENT_SUBSCRIPTIONS_API.create)!;
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ hostId: null, mode: "webhook" }),
      ),
    );
    expect(create.mock.calls[0]![0]).not.toHaveProperty("profile");
  });

  it("keeps hosted push visibly unavailable, with the reason", async () => {
    mockLoadEventsCatalog.mockResolvedValue({
      events: [
        {
          name: "issue.created",
          delivery: ["push", "poll"],
          inputSchema: { type: "object", properties: {} },
        },
      ],
      support: { handshakeObserved: true, declared: true, listChanged: false },
      protocolVersion: "2026-07-28",
    });
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );

    fireEvent.click(await screen.findByRole("tab", { name: /^Events/ }));
    fireEvent.click(
      within(await screen.findByTestId("event-types")).getByRole("button", {
        name: /issue\.created/,
      }),
    );
    expect(screen.getByRole("radio", { name: /Push/ })).toBeDisabled();
    expect(
      screen.getByText(
        "Hosted subscriptions can't use push yet. Use webhook or poll, or subscribe from the local app.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Poll/ })).toBeChecked();
  });

  it("resumes a terminated subscription and only shows Subscribed once live", async () => {
    hostedRows = [{ ...hostedRow, observedState: "terminated" }];
    const tab = () => (
      <EventsTab serverConfig={serverConfig()} serverName="github" projectId="proj_1" />
    );
    const { rerender } = render(tab());
    await screen.findByTestId("events-activity");
    await openWorkspaceView("Subscriptions");
    const card = await screen.findByTestId("subscription-sub_convex_1");
    fireEvent.click(within(card).getByRole("button", { name: "Resume" }));
    await waitFor(() =>
      expect(mutations.get(EVENT_SUBSCRIPTIONS_API.setDesiredState)).toHaveBeenCalledWith({
        subscriptionId: hostedRow._id,
        desiredState: "active",
      }),
    );
    hostedRows = [{ ...hostedRow, generation: 2, observedState: "pending" }];
    rerender(tab());
    expect(within(card).getByTestId("observed-state")).toHaveTextContent("Connecting");
    hostedRows = [{ ...hostedRow, generation: 2 }];
    rerender(tab());
    expect(within(card).getByTestId("observed-state")).toHaveTextContent("Subscribed");
  });

  it("shows Pausing until the keeper finishes without hiding failures or termination", async () => {
    const tab = () => (
      <EventsTab serverConfig={serverConfig()} serverName="github" projectId="proj_1" />
    );
    hostedRows = [{ ...hostedRow, desiredState: "paused" }];
    const { rerender } = render(tab());
    await screen.findByTestId("events-activity");
    await openWorkspaceView("Subscriptions");
    const card = await screen.findByTestId("subscription-sub_convex_1");
    for (const [observedState, label] of [
      ["active", "Pausing"],
      ["pending", "Pausing"],
      ["error", "Error"],
      ["paused_auth", "Needs reauthorization"],
      ["terminated", "Terminated"],
      ["paused", "Paused"],
    ] as const) {
      hostedRows = [{ ...hostedRow, desiredState: "paused", observedState }];
      rerender(tab());
      expect(within(card).getByTestId("observed-state")).toHaveTextContent(label);
    }
  });

  it("pauses through setDesiredState and loads slot rejections", async () => {
    mockFetchSlotState.mockResolvedValue({
      state: "active",
      rejections: [
        {
          reason: "stale_timestamp",
          slotId: "slot_1",
          at: Date.now(),
          headerNames: ["webhook-timestamp"],
          bodyBytes: 64,
        },
      ],
    });
    render(
      <EventsTab
        serverConfig={serverConfig()}
        serverName="github"
        projectId="proj_1"
      />,
    );

    await screen.findByTestId("events-activity");
    expect(
      screen.queryByRole("button", { name: /Rejected deliveries/ }),
    ).not.toBeInTheDocument();
    await openWorkspaceView("Subscriptions");
    const card = await screen.findByTestId("subscription-sub_convex_1");
    fireEvent.click(within(card).getByRole("button", { name: /Pause/ }));
    const setState = mutations.get(EVENT_SUBSCRIPTIONS_API.setDesiredState)!;
    await waitFor(() =>
      expect(setState).toHaveBeenCalledWith({
        subscriptionId: "sub_convex_1",
        desiredState: "paused",
      }),
    );

    fireEvent.click(within(card).getByRole("button", { name: "Details" }));
    fireEvent.click(within(card).getByRole("button", { name: /Check inbox/ }));
    await waitFor(() =>
      expect(mockFetchSlotState).toHaveBeenCalledWith({
        projectId: "proj_1",
        subscriptionId: "sub_convex_1",
      }),
    );
    await openWorkspaceView("Occurrences");
    fireEvent.click(
      await screen.findByRole("button", { name: /Rejected deliveries/ }),
    );
    expect(await screen.findByText("stale_timestamp")).toBeInTheDocument();
  });
});
