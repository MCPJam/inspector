import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * CONTRACT: the Sessions metric strip must subscribe to the backend query
 * `journeyRuns:getSwarmSessionMetrics` with `{ projectId }` (and add
 * `personaRefId` only when a persona filter is active). These are string-keyed
 * `as any` reads — no codegen catches a typo — so we intercept `useQuery` and
 * assert the exact (name, args) dispatched. We also assert the strip renders
 * null-safely: "—" for a missing token average, and nothing at all when there
 * are no sessions or the query is still loading.
 */

const queryCalls: Array<{ name: string; args: unknown }> = [];
let metricsFixture: unknown;

vi.mock("convex/react", () => ({
  useQuery: (name: string, args: unknown) => {
    queryCalls.push({ name, args });
    if (args === "skip") return undefined;
    return metricsFixture;
  },
}));

import { SwarmSessionsMetricStrip, SwarmSessionsMetricStripView } from "../swarm-sessions-metric-strip";
import { SWARM_QUERIES, type SwarmSessionMetrics } from "@/lib/swarm-api";
import { collapsibleSessionMetricsStorageKey } from "@/components/shared/collapsible-session-metrics-shell";

function fullMetrics(
  overrides: Partial<SwarmSessionMetrics> = {},
): SwarmSessionMetrics {
  return {
    sessionCount: 12,
    analyzedCount: 12,
    truncated: false,
    toolCallCount: 100,
    toolErrorCount: 8,
    toolErrorRate: 0.08,
    sessionsWithToolErrors: 5,
    topFailingTool: { toolName: "search_web", errorCount: 4 },
    avgToolCallsPerSession: 8.3,
    latencyP50Ms: 10500,
    latencyP95Ms: 18500,
    maxTurnLatencyP50Ms: 4200,
    maxTurnLatencyP95Ms: 7800,
    avgTokensPerSession: 3200,
    tokenSampleCount: 12,
    trend: [
      {
        dayStartMs: 0,
        sessionCount: 6,
        toolErrorRate: 0.1,
        avgToolCallsPerSession: 8,
        latencyP50Ms: 10000,
        latencyP95Ms: 18000,
        maxTurnLatencyP50Ms: 4000,
        maxTurnLatencyP95Ms: 7500,
        avgTokensPerSession: 3000,
      },
      {
        dayStartMs: 86_400_000,
        sessionCount: 6,
        toolErrorRate: 0.06,
        avgToolCallsPerSession: 9,
        latencyP50Ms: 11000,
        latencyP95Ms: 19000,
        maxTurnLatencyP50Ms: 4400,
        maxTurnLatencyP95Ms: 8100,
        avgTokensPerSession: 3400,
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  queryCalls.length = 0;
  metricsFixture = undefined;
  cleanup();
});

const metricsCall = () =>
  queryCalls.find((c) => c.name === SWARM_QUERIES.getSwarmSessionMetrics);

describe("SwarmSessionsMetricStrip", () => {
  it("dispatches the metrics query with { projectId } when unfiltered", () => {
    metricsFixture = fullMetrics();
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(metricsCall()).toBeTruthy();
    expect(metricsCall()!.args).toEqual({ projectId: "proj-1" });
  });

  it("adds personaRefId to the args when a persona filter is active", () => {
    metricsFixture = fullMetrics();
    render(
      <SwarmSessionsMetricStrip projectId="proj-1" personaRefId="persona-9" />,
    );
    expect(metricsCall()!.args).toEqual({
      projectId: "proj-1",
      personaRefId: "persona-9",
    });
  });

  it("scopes the cohort to the run ids the panel is showing", () => {
    metricsFixture = fullMetrics();
    render(
      <SwarmSessionsMetricStrip
        projectId="proj-1"
        personaRefId={null}
        journeyRunIds={["run-1", "run-2"]}
      />,
    );
    expect(metricsCall()!.args).toEqual({
      projectId: "proj-1",
      journeyRunIds: ["run-1", "run-2"],
    });
  });

  it("composes the run scope with an active persona filter", () => {
    metricsFixture = fullMetrics();
    render(
      <SwarmSessionsMetricStrip
        projectId="proj-1"
        personaRefId="persona-9"
        journeyRunIds={["run-1"]}
      />,
    );
    expect(metricsCall()!.args).toEqual({
      projectId: "proj-1",
      personaRefId: "persona-9",
      journeyRunIds: ["run-1"],
    });
  });

  it("omits the arg entirely when there is no run scope", () => {
    metricsFixture = fullMetrics();
    render(
      <SwarmSessionsMetricStrip
        projectId="proj-1"
        personaRefId={null}
        journeyRunIds={[]}
      />,
    );
    expect(metricsCall()!.args).toEqual({ projectId: "proj-1" });
  });

  it("renders all five metric tiles including Agent time and Slowest turn percentiles", () => {
    metricsFixture = fullMetrics();
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(screen.getByTestId("swarm-sessions-metric-strip")).toBeTruthy();
    expect(screen.getByText("Tool errors")).toBeTruthy();
    expect(screen.getByText("Agent time")).toBeTruthy();
    expect(screen.getByText("total per session")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "About Agent time" }),
    ).toBeTruthy();
    expect(screen.getByText("Slowest turn")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "About Slowest turn" }),
    ).toBeTruthy();
    expect(screen.getByText("Tool calls")).toBeTruthy();
    expect(screen.getByText("Tokens")).toBeTruthy();
    expect(screen.getAllByText("P50")).toHaveLength(2);
    expect(screen.getAllByText("P95")).toHaveLength(2);
    expect(screen.getByText("10.5s")).toBeTruthy();
    expect(screen.getByText("4.20s")).toBeTruthy();
    expect(screen.getByText(/^8(\.0)?%$/)).toBeTruthy();
    expect(screen.getByText(/search_web/)).toBeTruthy();
  });

  it("renders em dashes for Slowest turn when the backend omits the new fields", () => {
    const legacy = fullMetrics({
      maxTurnLatencyP50Ms: undefined,
      maxTurnLatencyP95Ms: undefined,
      trend: fullMetrics().trend.map(
        ({ maxTurnLatencyP50Ms: _a, maxTurnLatencyP95Ms: _b, ...rest }) =>
          rest,
      ),
    });
    metricsFixture = legacy;
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    const tile = screen.getByTestId("swarm-metric-strip-slowest-turn");
    expect(within(tile).getAllByText("—")).toHaveLength(2);
    expect(
      screen.queryByTestId("swarm-metric-sparkline-slowest-turn"),
    ).toBeNull();
  });

  it("surfaces a partial token sample as 'n of m sessions'", () => {
    metricsFixture = fullMetrics({ tokenSampleCount: 8, sessionCount: 12 });
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(screen.getByText("8 of 12 sessions")).toBeTruthy();
  });

  it("renders an em dash for a missing token average (backfill gap)", () => {
    metricsFixture = fullMetrics({
      avgTokensPerSession: null,
      tokenSampleCount: 0,
    });
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    const strip = screen.getByTestId("swarm-sessions-metric-strip");
    expect(within(strip).getAllByText("—").length).toBeGreaterThanOrEqual(1);
  });

  it("renders nothing when there are no sessions", () => {
    metricsFixture = fullMetrics({ sessionCount: 0 });
    const { container } = render(
      <SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />,
    );
    expect(
      container.querySelector("[data-testid='swarm-sessions-metric-strip']"),
    ).toBeNull();
  });

  it("renders nothing while the query is loading (undefined)", () => {
    metricsFixture = undefined;
    const { container } = render(
      <SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />,
    );
    expect(
      container.querySelector("[data-testid='swarm-sessions-metric-strip']"),
    ).toBeNull();
  });

  it("omits sparklines when the trend has fewer than two points", () => {
    metricsFixture = fullMetrics({ trend: [fullMetrics().trend[0]!] });
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(
      screen.queryByTestId("swarm-metric-sparkline-tool-errors"),
    ).toBeNull();
  });

  it("shows inline daily values above their charts within the scrolling strip", () => {
    metricsFixture = fullMetrics();
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} inline />);

    for (const metric of ["tool-errors", "latency", "tool-calls", "tokens"]) {
      const testId = metric === "latency"
        ? "metric-sparkline-latency"
        : `swarm-metric-sparkline-${metric}`;
      const chart = screen.getByTestId(testId);
      vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 120, 24),
      );
      fireEvent.mouseMove(chart, { clientX: 0 });
      expect(
        within(chart).getByTestId("metric-sparkline-tooltip-value").closest(".bottom-full"),
      ).toBeInTheDocument();
    }
  });

  it("renders a collapsible shell with a metrics toggle", () => {
    metricsFixture = fullMetrics();
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(screen.getByTestId("swarm-sessions-metric-shell")).toBeTruthy();
    expect(screen.getByTestId("swarm-sessions-metric-toggle")).toBeTruthy();
  });

  it("keeps unknown aggregates alongside Goal score until run metrics load", () => {
    const judge = <button type="button">Goal score</button>;
    const { rerender } = render(
      <SwarmSessionsMetricStripView metrics={undefined} inline judge={judge} />,
    );
    const strip = within(screen.getByRole("region", { name: "Session metrics" }));
    const score = strip.getByRole("button", { name: "Goal score" });
    expect(strip.getAllByText("—")).toHaveLength(5);
    expect(strip.queryByText("No errors")).toBeNull();
    expect(strip.queryByText("No run metrics recorded")).toBeNull();

    rerender(<SwarmSessionsMetricStripView metrics={fullMetrics({ sessionCount: 0 })} inline judge={judge} />);
    expect(strip.getByText("No run metrics recorded")).toBeVisible();
    expect(strip.getByRole("button", { name: "Goal score" })).toBe(score);

    rerender(<SwarmSessionsMetricStripView metrics={fullMetrics()} inline judge={judge} />);
    expect(strip.queryByText("—")).toBeNull();
    expect(strip.getByRole("button", { name: "Goal score" })).toBe(score);
    expect(strip.getByText("8/100 calls failed")).toBeVisible();
    expect(strip.getByText("P50")).toBeVisible();
    expect(strip.getByText("P95")).toBeVisible();
    expect(strip.queryByTestId("swarm-sessions-metric-toggle")).toBeNull();
  });

  it("collapses on click and persists the preference", async () => {
    metricsFixture = fullMetrics();
    window.localStorage.removeItem(collapsibleSessionMetricsStorageKey());
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);

    const toggle = screen.getByTestId("swarm-sessions-metric-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        screen.getByTestId("swarm-sessions-metric-toggle"),
      ).toHaveAttribute("aria-expanded", "false");
    });
    expect(screen.getByTestId("swarm-sessions-metric-shell")).toHaveAttribute(
      "data-expanded",
      "false",
    );
    await waitFor(() => {
      expect(
        window.localStorage.getItem(collapsibleSessionMetricsStorageKey()),
      ).toBe("false");
    });
  });

  it("opens collapsed when storage says so", () => {
    metricsFixture = fullMetrics();
    window.localStorage.setItem(
      collapsibleSessionMetricsStorageKey(),
      "false",
    );
    render(<SwarmSessionsMetricStrip projectId="proj-1" personaRefId={null} />);
    expect(
      screen.getByTestId("swarm-sessions-metric-toggle"),
    ).toHaveAttribute("aria-expanded", "false");
    window.localStorage.removeItem(collapsibleSessionMetricsStorageKey());
  });
});
