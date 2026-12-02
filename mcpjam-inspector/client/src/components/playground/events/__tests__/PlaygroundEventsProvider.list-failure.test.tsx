import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
} from "../PlaygroundEventsProvider";

const mocks = vi.hoisted(() => ({
  list: undefined as unknown,
  requests: [] as unknown[],
}));
vi.mock("@/hooks/useEventsEnabled", () => ({
  useEventsEnabledState: () => true,
}));
// `useQueries` hands a query's server error back as a value; `useQuery`
// throws it during render.
vi.mock("convex/react", () => ({
  useQueries: (queries: Record<string, unknown>) => {
    mocks.requests.push(queries);
    return "result" in queries ? { result: mocks.list } : {};
  },
  useMutation: () => vi.fn(),
}));
vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  usePlaygroundStateContext: () => ({ servers: {} }),
}));
vi.mock("@/components/events/use-events-host", () => ({
  useEventsHost: () => ({
    choice: { id: "host", name: "Client", modes: ["poll"], missing: false },
  }),
}));
vi.mock("@/components/events/use-events-feed", () => ({
  useEventsFeed: () => ({ entries: [], status: "polling", error: null }),
}));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: () => true }));
vi.mock("@/lib/events-traffic", () => ({ logEventsFeedEntries: vi.fn() }));
vi.mock("@/lib/apis/mcp-events-api", () => ({
  EVENT_SUBSCRIPTIONS_API: {
    list: "eventSubscriptions:list",
    create: "eventSubscriptions:create",
  },
  loadEventsCatalog: vi.fn(),
  hostedSubscriptionRowToView: (row: unknown) => row,
}));

let runtime: ReturnType<typeof usePlaygroundEvents> = null;
function Consumer() {
  runtime = usePlaygroundEvents();
  return <div>Conversation</div>;
}

function renderPlayground() {
  render(
    <PlaygroundEventsProvider projectId="project" hostId="host" host={null}>
      <Consumer />
    </PlaygroundEventsProvider>,
  );
}

beforeEach(() => {
  runtime = null;
  mocks.list = undefined;
  mocks.requests = [];
});

describe("the hosted subscription list", () => {
  it("keeps the Playground open when the list read fails", () => {
    mocks.list = new Error(
      "[CONVEX Q(eventSubscriptions:list)] [Request ID: abc123] Server Error",
    );
    renderPlayground();
    expect(screen.getByText("Conversation")).toBeTruthy();
    expect(runtime?.subscriptionStatusUnavailable).toBe(true);
    expect(runtime?.bindings).toEqual([]);
  });

  it("reads the project's list and reports no failure when it loads", () => {
    mocks.list = [];
    renderPlayground();
    expect(mocks.requests).toContainEqual({
      result: {
        query: expect.anything(),
        args: { projectId: "project" },
      },
    });
    expect(runtime?.subscriptionStatusUnavailable).toBe(false);
  });
});
