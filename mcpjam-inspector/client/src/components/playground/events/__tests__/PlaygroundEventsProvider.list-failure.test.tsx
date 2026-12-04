import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
} from "../PlaygroundEventsProvider";

const mocks = vi.hoisted(() => ({
  list: undefined as unknown,
  requests: [] as { query: FunctionReference<"query">; args: unknown }[],
}));
vi.mock("@/hooks/useEventsEnabled", () => ({
  useEventsEnabledState: () => true,
}));
// `useQueries` hands a query's server error back as a value; `useQuery`
// throws it during render.
vi.mock("convex/react", () => ({
  useQueries: (queries: Record<string, (typeof mocks.requests)[number]>) => {
    if (!queries.result) return {};
    mocks.requests.push(queries.result);
    return { result: mocks.list };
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
vi.mock("@/lib/apis/mcp-events-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apis/mcp-events-api")>()),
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
    expect(
      mocks.requests.map(({ query, args }) => [getFunctionName(query), args]),
    ).toContainEqual(["eventSubscriptions:list", { projectId: "project" }]);
    expect(runtime?.subscriptionStatusUnavailable).toBe(false);
  });
});
