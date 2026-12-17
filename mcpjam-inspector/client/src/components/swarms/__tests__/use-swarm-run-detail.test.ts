import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RunServerAvailabilitySummary,
  SwarmOverview,
} from "@/lib/swarm-api";
import type { SwarmRunView } from "@/lib/swarm-run-view";

const queryResults = new Map<string, unknown>();

vi.mock("convex/server", () => ({
  makeFunctionReference: (name: string) => name,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    return queryResults.get(ref);
  },
}));

import { SWARM_QUERIES } from "@/lib/swarm-api";
import { useSwarmRunDetail } from "../use-swarm-run-detail";

const NOW = 1_700_000_000_000;

describe("useSwarmRunDetail", () => {
  beforeEach(() => {
    queryResults.clear();
  });

  it("copies serverAvailabilitySummary from the matching overview swarm run onto wave", () => {
    const availabilitySummary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: NOW + 10,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 6,
          primaryErrorType: "503",
          primaryErrorReason: "returned HTTP 503",
        },
      ],
    };

    const view: SwarmRunView = {
      swarmRunId: "sr_match",
      swarmId: "swarm-1",
      swarmName: "Checkout Swarm",
      state: "complete",
      settled: true,
      createdAt: NOW,
      runs: [
        {
          runId: "run-1",
          journeyRefId: "journey-1",
          journeyName: "Checkout",
          status: "completed",
          summary: { total: 2, succeeded: 2, failed: 0, rateLimited: 0 },
          createdAt: NOW,
        },
      ],
    };

    const overview: SwarmOverview = {
      runs: [
        {
          runId: "run-1",
          journeyRefId: "journey-1",
          journeyName: "Checkout",
          journeyArchived: false,
          personaName: "Maya",
          createdAt: NOW,
          status: "completed",
          summary: { total: 2, succeeded: 2, failed: 0, rateLimited: 0 },
          findings: [],
        },
      ],
      swarmRuns: [
        {
          swarmRunId: "sr_other",
          swarmId: "swarm-1",
          swarmName: "Checkout Swarm",
          state: "complete",
          settled: true,
          runIds: [],
          createdAt: NOW - 1000,
        },
        {
          swarmRunId: "sr_match",
          swarmId: "swarm-1",
          swarmName: "Checkout Swarm",
          state: "complete",
          settled: true,
          runIds: ["run-1"],
          createdAt: NOW,
          serverAvailabilitySummary: availabilitySummary,
        },
      ],
      runsConsidered: 1,
      goalCompletion: {
        gradedCount: 0,
        passedCount: 0,
        passRate: null,
        runsWithGrades: 0,
        trend: [],
      },
    };

    queryResults.set(SWARM_QUERIES.getSwarmRun, view);
    queryResults.set(SWARM_QUERIES.getSwarmOverview, overview);

    const { result } = renderHook(() =>
      useSwarmRunDetail("proj_123", "sr_match"),
    );

    expect(result.current.wave?.waveId).toBe("sr_match");
    expect(result.current.wave?.serverAvailabilitySummary).toEqual(
      availabilitySummary,
    );
  });
});
