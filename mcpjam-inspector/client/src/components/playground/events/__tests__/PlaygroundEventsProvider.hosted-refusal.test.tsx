import { useComparePaneStore } from "@/stores/compare-pane-store";
import type { UseEventsFeedOptions } from "@/components/events/use-events-feed";
import { act, render, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, makeFunctionReference, type FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_AGENT_TOOL_NAMES } from "@/shared/event-agent-tools";
import {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
} from "../PlaygroundEventsProvider";
import { useEventAgentBridge } from "../event-agent-bridge";
import { createEventAgentToolExecutor } from "../event-agent-tools";

const REFUSAL =
  "flight.status_changed is already subscribed under MCPJam (built-in) with the same arguments. Remove that subscription in the Events tab, then subscribe again.";

const mocks = vi.hoisted(() => ({
  createHosted: vi.fn(),
  query: vi.fn(),
  list: undefined as unknown,
  feed: vi.fn(),
  webPost: vi.fn(),
  refreshToken: vi.fn(),
  catalog: vi.fn(),
  servers: {
    flights: {
      connectionStatus: "connected",
      config: { url: new URL("https://flights.example.com/mcp") },
    },
  },
}));
vi.mock("@/hooks/useEventsEnabled", () => ({
  useEventsEnabledState: () => true,
}));
vi.mock("convex/react", () => ({
  useQueries: (queries: { result?: { query: FunctionReference<"query"> } }) =>
    queries.result &&
    getFunctionName(queries.result.query) === "eventSubscriptions:access"
      ? { result: { scope: "own", logicalSubscriptionIds: [] } }
      : {result: mocks.list},
  useMutation: () => mocks.createHosted,
  useConvex: () => ({ query: mocks.query }),
}));
vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  usePlaygroundStateContext: () => ({ servers: mocks.servers }),
}));
// The chat's saved client, as the Playground now subscribes in hosted mode.
vi.mock("@/components/events/use-events-host", () => ({
  useEventsHost: () => ({
    choice: {
      id: "host_mcpjam",
      name: "My MCPJam client",
      modes: ["poll", "push", "webhook"],
      missing: false,
    },
  }),
}));
vi.mock("@/components/events/use-events-feed", () => ({
  useEventsFeed: (options: UseEventsFeedOptions) => {
    mocks.feed(options);
    return { entries: [], status: "polling", error: null, refreshToken: mocks.refreshToken };
  },
}));
vi.mock("@/lib/apis/web/base", () => ({webPost: mocks.webPost}));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: () => true }));
vi.mock("@/lib/events-traffic", () => ({ logEventsFeedEntries: vi.fn() }));
vi.mock("@/lib/apis/mcp-events-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apis/mcp-events-api")>()),
  EVENT_SUBSCRIPTIONS_API: {
    access: makeFunctionReference<"query">("eventSubscriptions:access"),
    get: "get",
    list: "list",
    create: "create",
  },
  loadEventsCatalog: (...args: unknown[]) => mocks.catalog(...args),
  resolveHostedEventsServerId: () => "server_flights",
  buildHostedEventDescriptor: async () => undefined,
  fetchEventsViewerToken: async () => ({ token: "t", url: "u" }),
  fetchHostedEventsFeed: async () => ({ entries: [], nextAfter: 0 }),
}));

const flightEvent = {
  name: "flight.status_changed",
  delivery: ["poll", "push", "webhook"],
  inputSchema: {
    type: "object",
    properties: { tripId: { type: "string" } },
    required: ["tripId"],
  },
};

let runtime: ReturnType<typeof usePlaygroundEvents> = null;
function Consumer() {
  runtime = usePlaygroundEvents();
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  useComparePaneStore.getState().publishPanes([]);
  runtime = null;
  mocks.list = undefined;
  mocks.catalog.mockResolvedValue({
    events: [flightEvent],
    support: { handshakeObserved: true, declared: true, listChanged: false },
  });
  useEventAgentBridge
    .getState()
    .set({ scope: "chat:model:", blockedReason: null, send: vi.fn() });
});

describe("an older backend that rejects a second client", () => {
  it("is made as the chat's client, and the agent reads the backend's refusal, not Convex's wrapper", async () => {
    const refused = new ConvexError({ code: "CONFLICT", message: REFUSAL });
    refused.message =
      "[CONVEX M(eventSubscriptions:create)] [Request ID: abc123] Server Error";
    mocks.createHosted.mockRejectedValue(refused);
    render(
      <PlaygroundEventsProvider
        projectId="project"
        hostId="host_mcpjam"
        host={{}}
      >
        <Consumer />
      </PlaygroundEventsProvider>,
    );
    const executor = createEventAgentToolExecutor(() => runtime);
    let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
    await act(async () => {
      result = await executor.execute(
        EVENT_AGENT_TOOL_NAMES.subscribe,
        "call-1",
        {
          server: "flights",
          title: "Watch the trip",
          prompt: "Tell me when it changes.",
          triggers: [
            { event: "flight.status_changed", params: { tripId: "t1" } },
          ],
        },
      );
    });
    expect(mocks.createHosted).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host_mcpjam", mode: "poll" }),
    );
    expect(result?.isError).toBe(true);
    expect(JSON.parse(result!.content[0].text).error).toBe(REFUSAL);
    expect(mocks.refreshToken).not.toHaveBeenCalled();
  });

  it("refreshes the hosted token when the guest's create succeeds", async () => {
    mocks.createHosted.mockResolvedValue({
      _id: "sub_1", logicalId: "esub_1", mode: "poll", eventName: flightEvent.name,
      desiredState: "active", observedState: "pending", generation: 1,
    });
    render(
      <PlaygroundEventsProvider
        projectId="project"
        hostId="host_mcpjam"
        host={{}}
      >
        <Consumer />
      </PlaygroundEventsProvider>,
    );
    await act(async () => {
      await runtime?.add(
        { serverName: "flights" },
        flightEvent,
        { mode: "poll", arguments: { tripId: "t1" } },
        "Tell me when it changes.",
      );
    });
    expect(runtime?.bindings).toMatchObject([{subscriptionId:"sub_1",logicalId:"esub_1"}]);
    expect(mocks.refreshToken).toHaveBeenCalledTimes(1);
  });
});

it("checks hosted single chat even if the list fails and allows tests without a subscription", async () => {
  mocks.list = new Error("list down");
  const send = vi.fn(async () => true);
  useEventAgentBridge.getState().set({scope:"single", blockedReason:null, send});
  const row = {
    _id: "subscription", generation: 1, logicalId: "qa", mode: "poll", eventName: flightEvent.name,
    desiredState: "active", observedState: "active", projectId: "project", hostId:"host_mcpjam",
  };
  mocks.createHosted.mockResolvedValueOnce(row);
  render(<PlaygroundEventsProvider projectId="project" hostId="host_mcpjam" host={{}}>
    <Consumer />
  </PlaygroundEventsProvider>);
  await waitFor(() => expect(runtime?.catalogs).toHaveLength(1));
  await act(async () => {
    await runtime!.add(runtime!.catalogs[0], flightEvent, {mode:"poll", arguments:{}}, "Report");
    runtime!.addTest(runtime!.catalogs[0], flightEvent, "Test");
  });
  mocks.query.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
  expect(runtime!.subscriptionStatusUnavailable).toBe(true);
  const trigger = (index: number) => act(async () => {
    await runtime!.trigger(runtime!.bindings[index], {});
  });
  await trigger(0);
  expect(send).not.toHaveBeenCalled();
  await trigger(0);
  await trigger(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(mocks.query).toHaveBeenCalledTimes(2);
  expect(mocks.query).toHaveBeenCalledWith("get", {subscriptionId:"subscription", forDelivery:true});
});

it("uses the environment server ID and rechecks access before sending each hosted event", async () => {
  const pane = {
    paneId: "left", label: "QA", hostId: "host_mcpjam", environmentId: "env",
    environmentOverrides: {serverIds: ["qa-server"]}, serverNames: null,
    events: {
      client: {}, servers: ["flights"],
      environmentServers: [{name: "flights", serverId: "qa-server", source: "host_or_group"}],
    },
  };
  const store = useComparePaneStore.getState();
  store.publishPanes([pane]);
  const send = vi.fn(async () => true);
  useEventAgentBridge.getState().set({scope: "qa-chat", blockedReason: null, send}, pane.paneId);
  mocks.webPost.mockResolvedValue({serverId: "qa-server", catalog: {events: [flightEvent]}});
  const row = {
    _id: "subscription", generation: 1, logicalId: "qa", mode: "poll", eventName: flightEvent.name,
    desiredState: "active", observedState: "active", projectId: "project",
    environmentId: "env", hostId: "host_mcpjam", binding: {serverId: "qa-server"},
  };
  mocks.createHosted.mockResolvedValue(row);
  render(<PlaygroundEventsProvider projectId="project" hostId={null} host={null}>
    <Consumer />
  </PlaygroundEventsProvider>);
  await waitFor(() => expect(runtime?.catalogs[0]?.serverId).toBe("qa-server"));
  expect(mocks.webPost).toHaveBeenCalledWith(
    expect.stringContaining("/env/events?projectId=project&serverId=qa-server&hostId=host_mcpjam"),
    {serverIds: ["qa-server"]},
  );
  expect(mocks.catalog).not.toHaveBeenCalled();
  await act(async () => {
    await runtime!.add(runtime!.catalogs[0], flightEvent, {mode: "poll", arguments: {}}, "Report");
  });
  expect(mocks.createHosted).toHaveBeenCalledWith(expect.objectContaining({
    hostId: "host_mcpjam", serverId: "qa-server", environmentId: "env",
  }));
  const id = runtime!.bindings[0].id;
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  expect(runtime!.bindings[0].enabled).toBe(false);
  mocks.createHosted.mockResolvedValueOnce({...row, resumed:true});
  await act(async () => {
    await runtime!.add(runtime!.catalogs[0], flightEvent, {mode:"poll", arguments:{}}, "Recovered");
  });
  expect(runtime!.bindings).toMatchObject([{
    id, enabled: true, subscriptionId: row._id, logicalId: row.logicalId, instructions:"Recovered",
  }]);
  const deliver = (seq: number) => act(async () => {
    const feed: UseEventsFeedOptions = mocks.feed.mock.lastCall![0];
    feed.onNewEntries?.([{
      seq, kind: "event", logicalSubscriptionId: "qa", eventId: String(seq),
      name: flightEvent.name, namespace: "live", origin: "poll", receivedAt: seq, data: {},
    }]);
  });
  mocks.query.mockResolvedValueOnce(row).mockResolvedValueOnce(null);
  await deliver(1);
  expect(send).toHaveBeenCalledOnce();
  await deliver(2);
  expect(mocks.query).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledOnce();
  await act(async () => { await runtime!.edit(id, {enabled:false}); });
  mocks.createHosted.mockResolvedValueOnce({...row, resumed:true});
  await act(async () => {
    await runtime!.add(runtime!.catalogs[0], flightEvent, {mode:"poll", arguments:{}}, "Recovered");
  });
  expect(runtime!.bindings[0].enabled).toBe(false);
  await act(async () => { await runtime!.edit(id, {enabled:true}); });
  act(() => store.publishPanes([{...pane, events: {...pane.events, environmentServers: []}}]));
  expect(runtime?.catalogs).toEqual([]);
  expect(runtime?.servers).toEqual({});
  await deliver(3);
  expect(send).toHaveBeenCalledOnce();
});
