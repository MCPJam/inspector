import { useComparePaneStore } from "@/stores/compare-pane-store";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
} from "../PlaygroundEventsProvider";

const mocks = vi.hoisted(() => ({
  access: undefined as unknown,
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
    return {
      result: getFunctionName(queries.result.query) === "eventSubscriptions:access"
        ? mocks.access
        : mocks.list,
    };
  },
  useMutation: () => vi.fn(),
  useConvex: () => ({ query: vi.fn() }),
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
  useComparePaneStore.getState().publishPanes([]);
  runtime = null;
  mocks.list = undefined;
  mocks.access = { scope: "project" };
  mocks.requests = [];
});

describe("the hosted subscription list", () => {
  it.each([
    [undefined, "Checking access"],
    [null, "don’t have access"],
    [new Error("details"), "Couldn’t check access"],
  ] as const)("explains why a Compare pane cannot connect with access %s", (access, message) => {
    useComparePaneStore.getState().publishPanes([{
      paneId:"one", hostId:"host", label:"Client", environmentId:"env", serverNames:null,
    }]);
    mocks.access = access;
    renderPlayground();
    expect(runtime?.enabled).toBe(false);
    expect(runtime?.unavailable).toContain(message);
  });

  it("hides Events and skips the list without an access grant", () => {
    mocks.access = null;
    renderPlayground();
    expect(screen.getByText("Conversation")).toBeVisible();
    expect(runtime).toBeNull();
    expect(mocks.requests.map(({ query }) => getFunctionName(query)))
      .not.toContain("eventSubscriptions:list");
  });

  it("keeps chat open when the access query is unavailable", () => {
    mocks.access = new Error("Could not find public function");
    renderPlayground();
    expect(screen.getByText("Conversation")).toBeVisible();
    expect(runtime?.subscriptionStatusUnavailable).toBe(true);
    expect(runtime?.enabled).toBe(false);
    expect(mocks.requests.map(({ query }) => getFunctionName(query)))
      .not.toContain("eventSubscriptions:list");
  });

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
