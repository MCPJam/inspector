import { toast } from "sonner";
import { useComparePaneStore } from "@/stores/compare-pane-store";
import { createMemoryRouter, RouterProvider, Outlet } from "react-router";
import { EventReturnSession, useEventSwitch } from "../event-return";
import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
} from "../PlaygroundEventsProvider";
import { useEventAgentBridge } from "../event-agent-bridge";
import type { UseEventsFeedOptions } from "@/components/events/use-events-feed";

const mocks = vi.hoisted(() => ({
  flag: undefined as boolean | undefined,
  host: vi.fn(),
  create: vi.fn(),
  mutation: vi.fn(),
  queries: vi.fn(),
  feed: vi.fn(),
  watermark: vi.fn(),
  servers: { demo: { connectionStatus: "connected" } },
}));
vi.mock("@/hooks/useEventsEnabled", () => ({
  useEventsEnabledState: () => mocks.flag,
}));
vi.mock("convex/react", () => ({
  useQueries: (args: unknown) => {
    mocks.queries(args);
    return {};
  },
  useConvex: () => ({}),
  useMutation: () => mocks.mutation,
}));
vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  usePlaygroundStateContext: () => ({ servers: mocks.servers }),
}));
vi.mock("@/components/events/use-events-host", () => ({
  useEventsHost: (args: unknown) => {
    mocks.host(args);
    return {
      choice: { id: "host", name: "Client", modes: ["poll"], missing: false },
    };
  },
}));
vi.mock("@/components/events/use-events-feed", () => ({
  useEventsFeed: (options: unknown) => {
    mocks.feed(options);
    return { entries: [], status: "live", error: null };
  },
}));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: () => false }));
vi.mock("@/lib/events-traffic", () => ({ logEventsFeedEntries: vi.fn() }));
vi.mock("@/lib/apis/mcp-events-api", () => ({
  EVENT_SUBSCRIPTIONS_API: { access: "access", list: "list", create: "create" },
  createLocalEventSubscription: (...args: unknown[]) => mocks.create(...args),
  fetchLocalEventsFeed: (...args: unknown[]) => mocks.watermark(...args),
  hostedSubscriptionRowToView: (row: unknown) => row,
}));

let runtime: NonNullable<ReturnType<typeof usePlaygroundEvents>> | null;
let mounts = 0;
let switchClient: ReturnType<typeof useEventSwitch>;
function Consumer() {
  switchClient = useEventSwitch();
  runtime = usePlaygroundEvents();
  useEffect(() => {
    mounts += 1;
  }, []);
  return <div>Conversation</div>;
}
const tree = (hostId = "default-host") => (
  <PlaygroundEventsProvider projectId="project" hostId={hostId} host={{}}>
    <Consumer />
  </PlaygroundEventsProvider>
);
const add = async () => {
  if (!runtime) throw new Error("Events runtime missing");
  await runtime.add(
    { serverName: "demo" },
    { name: "demo.ping", delivery: ["poll"] },
    { arguments: {}, mode: "poll" },
    "Report the ping",
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  mounts = 0;
  runtime = null;
  mocks.flag = true;
  useComparePaneStore.getState().publishPanes([]);
  mocks.watermark.mockResolvedValue({ entries: [], nextAfter: 42 });
  useEventAgentBridge
    .getState()
    .set({ scope: "chat:client", blockedReason: null, send: async () => true });
  mocks.create.mockResolvedValue({
    id: "shared-subscription",
    logicalId: "logical",
    eventName: "demo.ping",
    mode: "poll",
    arguments: {},
    observedState: "active",
    desiredState: "active",
  });
});

describe("Playground Events lifecycle", () => {
  it("stops dispatch as soon as a shared subscription is removed, before another frame", async () => {
    const send = vi.fn(async () => true);
    useEventAgentBridge
      .getState()
      .set({ scope: "chat:client", blockedReason: null, send });
    render(tree());
    await act(add);
    const options = mocks.feed.mock.lastCall![0] as UseEventsFeedOptions;
    act(() => {
      options.onSubscription?.({
        ...runtime!.bindings[0].subscription!,
        desiredState: "removed",
        observedState: "removing",
      });
      options.onNewEntries?.([
        {
          seq: 43,
          kind: "event",
          origin: "poll",
          namespace: "live",
          logicalSubscriptionId: "logical",
          name: "demo.ping",
          eventId: "late",
          receivedAt: 101,
          data: {},
        },
      ]);
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("records when an occurrence arrived and what became of it", async () => {
    render(tree());
    await act(add);
    const options = mocks.feed.mock.lastCall![0] as UseEventsFeedOptions;
    const receivedAt = new Date(2026, 10, 25, 9, 30, 34).getTime();
    act(() => {
      options.onNewEntries?.([
        {
          seq: 43,
          kind: "event",
          origin: "push",
          namespace: "live",
          logicalSubscriptionId: "logical",
          name: "demo.ping",
          eventId: "arrival",
          receivedAt,
          data: {},
        },
      ]);
    });
    await waitFor(() =>
      expect(runtime!.bindings[0].recentEvents).toEqual([
        {
          key: expect.any(String),
          receivedAt,
          origin: "push",
          outcome: { status: "sent", message: "Event sent to agent" },
        },
      ]),
    );
  });

  it("preserves the conversation across flag hydration and host selection", () => {
    mocks.flag = undefined;
    const { rerender } = render(tree());
    mocks.flag = true;
    rerender(tree());
    rerender(tree("other-host"));
    expect(mounts).toBe(1);
    expect(mocks.host).toHaveBeenLastCalledWith(
      expect.objectContaining({ activeHostId: "other-host" }),
    );
  });
  it("disconnects foreground bindings on client change without deleting shared subscriptions", async () => {
    const { rerender, unmount } = render(tree());
    await act(add);
    expect(runtime?.bindings).toHaveLength(1);
    rerender(tree("other-host"));
    expect(runtime?.bindings).toHaveLength(0);
    unmount();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
  it("pauses on a conversation change and on BFCache restoration", async () => {
    render(tree());
    await act(add);
    act(() =>
      useEventAgentBridge.getState().set({
        scope: "other-chat:client",
        blockedReason: null,
        send: async () => true,
      }),
    );
    await waitFor(() => expect(runtime?.bindings[0].enabled).toBe(false));
    await act(async () => {
      await runtime?.edit(runtime.bindings[0].id, { enabled: true });
    });
    expect(runtime?.bindings[0].enabled).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
    });
    expect(runtime?.bindings[0].enabled).toBe(false);
  });
  it("subscribes and reads the local feed in its project", async () => {
    render(tree());
    await act(add);
    expect(mocks.watermark).toHaveBeenCalledWith(0, "project");
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project", serverId: "demo" }),
    );
  });
  it("keeps a successful subscription visible if the server disconnects during creation", async () => {
    render(tree());
    mocks.create.mockImplementationOnce(async () => {
      mocks.servers.demo.connectionStatus = "disconnected";
      return { id: "shared-subscription", eventName: "demo.ping", mode: "poll" };
    });
    try {
      await act(add);
      expect(runtime?.bindings[0]?.subscriptionId).toBe("shared-subscription");
    } finally {
      mocks.servers.demo.connectionStatus = "connected";
    }
  });
  it("rejects a duplicate binding instead of silently losing new instructions", async () => {
    render(tree());
    await act(add);
    await expect(add()).rejects.toThrow("Use Edit");
    expect(runtime?.bindings).toHaveLength(1);
    expect(runtime?.bindings[0].afterSeq).toBe(42);
  });
  it("adds test-only bindings without creating or reading a shared subscription", () => {
    render(tree());
    act(() =>
      runtime?.addTest(
        { serverName: "demo" },
        { name: "demo.ping", delivery: ["poll"] },
        "Report the ping",
      ),
    );
    expect(runtime?.bindings).toHaveLength(1);
    expect(runtime?.bindings[0].subscription).toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.mutation).not.toHaveBeenCalled();
    expect(mocks.watermark).not.toHaveBeenCalled();
    expect(mocks.feed).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });
  it("waits for the conversation to finish loading before attaching either kind of event", async () => {
    useEventAgentBridge.getState().set({
      scope: "chat:client",
      blockedReason: "Wait for the agent conversation to finish loading.",
      send: async () => true,
    });
    render(tree());
    await expect(add()).rejects.toThrow("finish loading");
    expect(() =>
      runtime?.addTest(
        { serverName: "demo" },
        { name: "demo.ping", delivery: ["poll"] },
        "Report the ping",
      ),
    ).toThrow("finish loading");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(runtime?.bindings).toHaveLength(0);
  });
  it("does not resume a binding into a conversation selected during the feed read", async () => {
    render(tree());
    await act(add);
    const id = runtime!.bindings[0].id;
    await act(async () => runtime?.edit(id, { enabled: false }));
    let release!: (value: { entries: never[]; nextAfter: number }) => void;
    mocks.watermark.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = runtime!.edit(id, { enabled: true });
    act(() =>
      useEventAgentBridge.getState().set({
        scope: "different-conversation",
        blockedReason: null,
        send: async () => true,
      }),
    );
    await act(async () => {
      release({ entries: [], nextAfter: 43 });
      await pending;
    });
    expect(runtime?.bindings[0].enabled).toBe(false);
    expect(runtime?.bindings[0].agentScope).toBe("chat:client");
  });
  it("does not create a subscription after the client changes during the feed read", async () => {
    const { rerender } = render(tree());
    let release!: (value: { entries: never[]; nextAfter: number }) => void;
    mocks.watermark.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = add();
    rerender(tree("other-host"));
    release({ entries: [], nextAfter: 43 });
    await expect(pending).rejects.toThrow("client changed");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(runtime?.bindings).toHaveLength(0);
  });
});

describe("Compare conversation delivery", () => {
  const panes = ["model:first", "model:second"].map((paneId) => ({
    paneId, label: paneId, hostId: "host", environmentId: null, serverNames: null,
    events: { client: {}, servers: ["demo"] },
  }));
  const [first, second] = panes;
  function open() {
    const store = useComparePaneStore.getState();
    store.publishPanes(panes);
    const one = vi.fn(async () => true);
    const two = vi.fn(async () => true);
    const publish = useEventAgentBridge.getState().set;
    publish({scope: "one", send: one, blockedReason: null}, first.paneId);
    publish({scope: "two", send: two, blockedReason: null}, second.paneId);
    render(tree());
    const selectSecond = () => act(() => store.selectPane(second.paneId));
    const deliver = (seq: number) => {
      const feed: UseEventsFeedOptions = mocks.feed.mock.lastCall![0];
      return act(async () => {
        feed.onNewEntries?.([{
          seq, kind: "event", origin: "poll", namespace: "live",
          logicalSubscriptionId: "logical", name: "demo.ping", eventId: String(seq),
          receivedAt: seq, data: {},
        }]);
      });
    };
    return { store, one, two, selectSecond, deliver, publish };
  }

  it("suspends single chat in Compare and keeps its own connection on return", async () => {
    render(tree());
    await act(add);
    const id = runtime!.bindings[0].id;
    const store = useComparePaneStore.getState();
    act(() => store.publishPanes(panes));
    expect(runtime!.bindings).toHaveLength(0);
    expect(mocks.feed.mock.lastCall?.[0].enabled).toBe(false);
    act(() => store.publishPanes([]));
    expect(runtime!.bindings[0]).toMatchObject({id, enabled: true});
  });

  it("suspends a pane during replay and uses the new model in the same chat", async () => {
    const {one, two, deliver, publish, store} = open();
    await act(add);
    act(() => {
      store.publishPanes([], true);
      publish(null, first.paneId);
    });
    await deliver(43);
    const updated = vi.fn(async () => true);
    act(() => {
      store.publishPanes(panes);
      publish({scope: "one", send: updated, blockedReason: null}, first.paneId);
    });
    expect(runtime!.bindings).toHaveLength(1);
    act(() => store.selectPane(second.paneId));
    await deliver(44);
    expect(updated).toHaveBeenCalledOnce();
    act(() => store.publishPanes([second]));
    await deliver(45);
    expect(updated).toHaveBeenCalledOnce();
    expect(one).not.toHaveBeenCalled();
    expect(two).not.toHaveBeenCalled();
  });

  it("moves the listener on an effort edit but not to an added model", async () => {
    const {one, two, deliver, publish, store} = open();
    await act(add);
    const edited = {...first, paneId: "model:high", events: {...first.events, conversationId:first.paneId}};
    const added = {...first, events: {...first.events, conversationId:"added"}};
    const updated = vi.fn(async () => true);
    act(() => {
      store.publishPanes([edited, added, second]);
      publish({scope:"one", send:updated, blockedReason:null}, edited.paneId);
      publish({scope:"added", send:two, blockedReason:null}, added.paneId);
      store.selectPane(added.paneId);
    });
    expect(runtime!.bindings).toHaveLength(0);
    await deliver(43);
    expect(updated).toHaveBeenCalledOnce();
    expect(one).not.toHaveBeenCalled();
    expect(two).not.toHaveBeenCalled();
  });

  it("keeps the original listener in the background and detaches only the closed chat", async () => {
    const {store, one, two, selectSecond, deliver} = open();
    await act(add);
    selectSecond();
    expect(runtime?.bindings).toHaveLength(0);
    await deliver(43);
    expect(one).toHaveBeenCalledOnce();
    expect(two).not.toHaveBeenCalled();
    await act(add);
    await deliver(44);
    expect(one).toHaveBeenCalledTimes(2);
    expect(two).toHaveBeenCalledOnce();
    act(() => store.publishPanes([second]));
    await deliver(45);
    expect(one).toHaveBeenCalledTimes(2);
    expect(two).toHaveBeenCalledTimes(2);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("delivers immediately to the free pane and once to the busy pane after its reply", async () => {
    const { one, two, selectSecond, deliver, publish } = open();
    await act(add);
    selectSecond();
    await act(add);
    act(() => publish({scope: "one", send: one, blockedReason: "Busy", isBusy: () => true}, first.paneId));
    await deliver(43);
    expect(one).not.toHaveBeenCalled();
    expect(two).toHaveBeenCalledOnce();
    act(() => publish({scope: "one", send: one, blockedReason: null}, first.paneId));
    await waitFor(() => expect(one).toHaveBeenCalledOnce());
    await deliver(43);
    expect(one).toHaveBeenCalledOnce();
    expect(two).toHaveBeenCalledOnce();
  });

  it("does not let a busy or replaced chat block another subscriber", async () => {
    const {one, two, selectSecond, deliver, publish, store} = open();
    await act(add);
    selectSecond();
    await act(add);
    act(() => publish({scope: "one", send: one, blockedReason: "Busy", isBusy: () => true}, first.paneId));
    await deliver(43);
    expect(one).not.toHaveBeenCalled();
    expect(two).toHaveBeenCalledOnce();
    act(() => publish({scope: "new", send: one, blockedReason: null}, first.paneId));
    act(() => store.selectPane(first.paneId));
    expect(runtime?.bindings).toHaveLength(0);
    await deliver(44);
    expect(one).not.toHaveBeenCalled();
    expect(two).toHaveBeenCalledTimes(2);
  });

  it("targets a test event and rejects setup that outlives a pane switch", async () => {
    const {one, two, selectSecond} = open();
    act(() => runtime!.addTest({serverName: "demo"}, {name: "demo.ping"}, "Test"));
    const original = runtime!;
    await act(async () => { await original.trigger(original.bindings[0], {}); });
    expect(one).toHaveBeenCalledOnce();
    expect(two).not.toHaveBeenCalled();
    const pending = add();
    selectSecond();
    await expect(pending).rejects.toThrow("client changed");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(runtime?.bindings).toHaveLength(0);
  });
});

describe("Automatic event responses", () => {
  function setup() {
    const router = createMemoryRouter([{
      element: <EventReturnSession actor="user"><Outlet /></EventReturnSession>,
      children: [
        { path: "/", element: tree() },
        { path: "/other", element: tree("other-host") },
        { path: "/away", element: <p>Away</p> },
      ],
    }]);
    render(<RouterProvider router={router} />);
    return (path: string) => act(async () => { await router.navigate(path); });
  }

  async function leave(navigate: ReturnType<typeof setup>) {
    await navigate("/away");
    fireEvent.click(screen.getByRole("button", { name: "Leave Playground" }));
    await screen.findByText("Away");
  }

  it("cancels leaving, then resumes without recreating subscriptions or replaying missed events", async () => {
    const navigate = setup();
    await act(add);
    await navigate("/away");
    expect(screen.getByRole("dialog", { name: "Leave Playground?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(runtime!.bindings[0].enabled).toBe(true);
    await leave(navigate);
    mocks.watermark.mockResolvedValue({ entries: [], nextAfter: 78 });
    await navigate("/");
    await waitFor(() => expect(runtime!.bindings[0]).toMatchObject({
      afterSeq: 78, enabled: true, instructions: "Report the ping",
    }));
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("saves an entirely paused chat without warning or re-enabling it", async () => {
    const navigate = setup();
    await act(add);
    const id = runtime!.bindings[0].id;
    await act(async () => { await runtime!.edit(id, { enabled: false }); });
    await navigate("/away");
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("Away");
    await navigate("/");
    await waitFor(() => expect(runtime!.bindings[0]).toMatchObject({
      id, enabled: false, pausedInChat: true, instructions: "Report the ping",
    }));
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it("explains a canceled switch if the conversation changed during confirmation", async () => {
    setup();
    await act(add);
    const apply = vi.fn();
    const error = vi.spyOn(toast, "error").mockReturnValue("notice");
    try {
      act(() => switchClient.confirmSwitch("", {kind: "host", hostId: "other"}, "Claude", apply));
      act(() => useEventAgentBridge.getState().set({scope: "new", blockedReason: null, send: async () => true}));
      fireEvent.click(screen.getByRole("button", { name: "Switch to Claude" }));
      expect(apply).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(expect.stringContaining("chat changed"));
    } finally {
      error.mockRestore();
    }
  });

  it("clears remembered instructions on a new chat without removing server subscriptions", async () => {
    const navigate = setup();
    await act(add);
    act(() => switchClient.confirmSwitch("", {kind: "host", hostId: "other-host"}, "Claude", () => {}));
    fireEvent.click(screen.getByRole("button", { name: "Switch to Claude" }));
    act(() => switchClient.reset());
    act(() => useEventAgentBridge.getState().set({scope: "new", blockedReason: null, send: async () => true}));
    await navigate("/away");
    await navigate("/");
    expect(runtime!.bindings).toHaveLength(0);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("keeps only the surviving host's subscription when Compare becomes a single chat", async () => {
    const store = useComparePaneStore.getState();
    const pane = { paneId: "a", label: "A", hostId: "default-host", environmentId: null,
      serverNames: null, events: {client: {}, servers: ["demo"]} };
    const publish = useEventAgentBridge.getState().set;
    const agent = { scope: "a1", blockedReason: null, send: async () => true };
    publish(agent, "a");
    publish({...agent, scope: "b1"}, "b");
    store.publishPanes([pane, {...pane, paneId:"b", hostId:"other"}]);
    setup();
    await act(add);
    const id = runtime!.bindings[0].id;
    act(() => store.selectPane("b"));
    await act(add);
    const send = vi.fn(async () => true);
    act(() => {
      expect(switchClient.keep("a", "other")).toBe(false);
      expect(switchClient.keep("a", "default-host")).toBe(true);
      publish({ ...agent, scope: "single", send });
      store.publishPanes([]);
    });
    await waitFor(() => expect(runtime!.bindings).toMatchObject([{id, enabled:true, agentScope:"single"}]));
    const feed: UseEventsFeedOptions = mocks.feed.mock.lastCall![0];
    await act(async () => feed.onNewEntries?.([{
      seq: 43, kind: "event", origin: "poll", namespace: "live",
      logicalSubscriptionId: "logical", name: "demo.ping", eventId: "survivor",
      receivedAt: 43, data: {},
    }]));
    expect(send).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it("leaves a manually paused response off when the other connection resumes", async () => {
    const navigate = setup();
    await act(add);
    const id = runtime!.bindings[0].id;
    await act(async () => { await runtime!.edit(id, { enabled: false }); });
    mocks.create.mockResolvedValueOnce({
      ...runtime!.bindings[0].subscription,
      id: "second",
      logicalId: "second",
    });
    await act(add);
    await leave(navigate);
    await navigate("/");
    await waitFor(() => expect(runtime!.bindings).toHaveLength(2));
    expect(runtime!.bindings.map((b) => b.enabled)).toEqual([false, true]);
  });

  it("fails closed if the latest feed position cannot be checked", async () => {
    const navigate = setup();
    await act(add);
    await leave(navigate);
    mocks.watermark.mockRejectedValueOnce(new Error("offline"));
    await navigate("/");
    await waitFor(() => expect(runtime!.bindings[0]?.enabled).toBe(false));
    expect(runtime!.bindings[0]?.notice).toContain("Resume");
  });

  it("asks only about the replaced pane and resumes in its new chat", async () => {
    const store = useComparePaneStore.getState();
    const pane = { paneId: "a", label: "A", hostId: "a", environmentId: null,
      serverNames: null, events: { client: {}, servers: ["demo"] } };
    const other = { ...pane, paneId: "b", hostId: "b" };
    const publish = useEventAgentBridge.getState().set;
    const agent = { scope: "a1", blockedReason: null, send: async () => true };
    publish(agent, "a");
    store.publishPanes([pane, other]);
    setup();
    await act(add);
    const next = { kind: "host" as const, hostId: "third" };
    const apply = vi.fn();
    act(() => switchClient.confirmSwitch("b", next, "Claude", apply));
    expect(apply).toHaveBeenCalledWith(false);
    apply.mockClear();
    const request = () => act(() => switchClient.confirmSwitch("a", next, "Claude", apply));
    request();
    expect(screen.getByRole("dialog", { name: "Switch from A to Claude?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(apply).not.toHaveBeenCalled();
    request();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Claude" }));
    expect(apply).toHaveBeenCalledWith(true);
    act(() => store.publishPanes([{ ...pane, hostId: "third" }, other]));
    expect(runtime!.bindings).toHaveLength(0);
    act(() => {
      publish({ ...agent, scope: "a2" }, "a");
      store.publishPanes([pane, other]);
    });
    await waitFor(() => expect(runtime!.bindings[0]?.agentScope).toBe("a2"));
    expect(mocks.create).toHaveBeenCalledOnce();
    request();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Claude" }));
    act(() => store.publishPanes([{ ...pane, hostId: "third" }, other]));
    act(() => store.publishPanes([other]));
    act(() => {
      store.publishPanes([pane, other]);
      store.selectPane("a");
    });
    expect(runtime!.bindings).toHaveLength(0);
    expect(mocks.watermark).toHaveBeenCalledTimes(2);
  });

  it("keeps local feed scoping on localProjectId without sending it to Convex", async () => {
    render(
      <PlaygroundEventsProvider
        projectId={null}
        localProjectId="local_project_1"
        hostId="default-host"
        host={{}}
      >
        <Consumer />
      </PlaygroundEventsProvider>,
    );

    expect(runtime?.projectId).toBeNull();
    expect(runtime?.localProjectId).toBe("local_project_1");
    expect(mocks.feed).toHaveBeenCalledWith(
      expect.objectContaining({
        hosted: false,
        projectId: "local_project_1",
      }),
    );

    await act(add);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "local_project_1" }),
    );
    expect(mocks.watermark).toHaveBeenCalledWith(0, "local_project_1");
    for (const [queryMap] of mocks.queries.mock.calls) {
      expect(JSON.stringify(queryMap)).not.toContain("local_project_1");
    }
  });
});
