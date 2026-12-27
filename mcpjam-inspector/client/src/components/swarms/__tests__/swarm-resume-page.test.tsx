/** Resume launch on the real swarm run page, where the server moves on too. */
import { deferred, type Deferred } from "@mcpjam/testing/unit";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SwarmRunLaunch } from "@/lib/swarm-run-view";
import { swarmRunViewOf } from "./swarm-run-fixtures";

const world = vi.hoisted(() => ({
  launches: {} as Record<string, SwarmRunLaunch>,
  requests: [] as Deferred[],
}));

type Query = string | FunctionReference<"query">;
// Convex hands back the same object until the data changes. A new one on every
// read makes the page render without end.
const NONE: unknown[] = [];
const OVERVIEW = { runs: NONE, swarmRuns: NONE, runsConsidered: 0 };
/** What the server answers each of the page's reads. */
const read = vi.hoisted(() => ({
  query: (_: Query, __: unknown): unknown => 0,
}));
read.query = (query, args) => {
  if (args === "skip") return undefined;
  const name = typeof query === "string" ? query : getFunctionName(query);
  if (name === "swarmRuns:getSwarmRun") {
    const { swarmRunId } = args as { swarmRunId: string };
    return swarmRunViewOf([], swarmRunId, {
      launch: world.launches[swarmRunId],
    });
  }
  if (name === "journeyRuns:getSwarmOverview") {
    return OVERVIEW;
  }
  return name.includes(":list") ? NONE : undefined;
};
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => ({ goals: [] }) }),
  useQuery: (query: Query, args: unknown) => read.query(query, args),
  useQueries: (all: Record<string, { query: Query; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(all).map(([key, { query, args }]) => [
        key,
        read.query(query, args),
      ]),
    ),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  usePaginatedQuery: () => ({
    results: NONE,
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => true,
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: [],
    isLoading: false,
  }),
  useDbUserReady: () => true,
  useProjectServers: () => ({ servers: [], isLoading: false }),
}));
vi.mock("@/lib/swarm-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/swarm-api")>()),
  resumeSwarmRun: () => {
    const request = deferred();
    world.requests.push(request);
    return request.promise;
  },
}));

import { SwarmsTab } from "../SwarmsTab";

const FAILED = "Couldn't resume the launch. Try again.";

function launch(
  swarmRunId: string,
  overrides: Partial<SwarmRunLaunch> = {},
): SwarmRunLaunch {
  return {
    swarmRunId,
    swarmId: null,
    sourceSwarmRunId: null,
    state: "stopped",
    createdAt: 1,
    finishedAt: 2,
    goals: [{ goalId: "goal-1", launchKey: "k-1", status: "not_started" }],
    canResume: true,
    ...overrides,
  };
}

/** The page, open on run A, with a way to move the server and the reader on. */
async function openRunA() {
  const page = (swarmId: string) => (
    <SwarmsTab projectId="proj-1" isAuthenticated swarmId={swarmId} />
  );
  const view = render(page("sr_a"));
  await screen.findByTestId("swarm-launch-resume");
  return {
    goTo: (swarmId: string) => view.rerender(page(swarmId)),
    /** The live query brings what the server now says about run A. */
    serverSays: (overrides: Partial<SwarmRunLaunch>) => {
      world.launches.sr_a = launch("sr_a", overrides);
      view.rerender(page("sr_a"));
    },
    /** The request fails, whether or not the server had taken it. */
    loseAnswer: () =>
      act(async () =>
        world.requests[0]?.reject(new TypeError("Failed to fetch")),
      ),
  };
}
const button = () => screen.queryByTestId("swarm-launch-resume");
const press = async () => {
  fireEvent.click(button()!);
  await waitFor(() => expect(button()).toBeDisabled());
};
const alertText = () => screen.queryByRole("alert")?.textContent ?? null;

beforeEach(() => {
  world.requests = [];
  world.launches = { sr_a: launch("sr_a"), sr_b: launch("sr_b") };
});

describe("another swarm run's page starts clean", () => {
  it.each(["while the request is open", "after it failed"])(
    "%s",
    async (when) => {
      const page = await openRunA();
      await press();
      if (when === "after it failed") {
        await page.loseAnswer();
        expect(alertText()).toBe(FAILED);
      }
      page.goTo("sr_b");
      expect(button()).toBeEnabled();
      expect(alertText()).toBeNull();
      // A late failure belongs to run A, not to the page now open.
      await page.loseAnswer();
      expect(alertText()).toBeNull();
    },
  );
});

describe("the launch resumed, but its answer was lost", () => {
  /** What the notice says once a member has stopped the launch again. */
  async function afterALaterStop() {
    const page = await openRunA();
    await press();
    page.serverSays({ state: "launching" });
    expect(button()).toBeNull();
    await page.loseAnswer();
    page.serverSays({
      stopReason: { status: 409, code: "STOPPED_BY_USER", message: "Stopped." },
    });
    expect(button()).toBeEnabled();
    return screen.getByTestId("swarm-launch-notice").textContent;
  }

  it("offers Resume again after a later stop", async () => {
    expect(await afterALaterStop()).toContain(
      "A project member stopped this launch.",
    );
  });

  // PP-447: the failure line comes back although that resume worked.
  it.fails("does not bring back a failure that was not one", async () => {
    expect(await afterALaterStop()).not.toContain(FAILED);
  });
});

describe("every goal left was refused", () => {
  async function afterTheRefusal() {
    const page = await openRunA();
    await press();
    page.serverSays({
      state: "failed",
      goals: [{ goalId: "goal-1", launchKey: "k-1", status: "failed" }],
    });
    await page.loseAnswer();
    return screen.getByTestId("swarm-run-detail");
  }

  it("ends the launch, with nothing left to resume", async () => {
    expect(await afterTheRefusal()).toHaveTextContent("Completed with issues");
    expect(button()).toBeNull();
  });

  // PP-447: the page does not say that the goals could not start.
  it.fails("says so", async () => {
    await afterTheRefusal();
    expect(alertText()).not.toBeNull();
  });
});

it("keeps a pending resume busy after a round trip to another run", async () => {
  const page = await openRunA();
  await press();
  page.goTo("sr_b");
  expect(button()).toBeEnabled();
  page.goTo("sr_a");
  expect(button()).toBeDisabled();
  fireEvent.click(button()!);
  expect(world.requests).toHaveLength(1);
  await page.loseAnswer();
  expect(button()).toBeEnabled();
});
