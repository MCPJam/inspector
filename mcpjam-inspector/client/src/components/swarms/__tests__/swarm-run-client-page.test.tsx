import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { SwarmRunClientPage } from "../swarm-run-client-page";

const mocks = vi.hoisted(() => ({
  /** What `journeyRuns:getJourneyRun` answers per run id; absent is still loading. */
  goalRuns: new Map<string, unknown>(),
  requested: [] as string[],
}));

vi.mock("convex/react", () => ({
  useQueries: (
    requests: Record<
      string,
      { query: FunctionReference<"query">; args: { runId: string } }
    >,
  ) =>
    Object.fromEntries(
      Object.entries(requests).map(([key, { query, args }]) => {
        mocks.requested.push(`${getFunctionName(query)} ${args.runId}`);
        return [key, mocks.goalRuns.get(args.runId)];
      }),
    ),
}));

const onPage = { runnerCapabilities: ["harness-execution", "client-page:1"] };
const today = { runnerCapabilities: ["harness-execution"] };

describe("SwarmRunClientPage", () => {
  beforeEach(() => {
    mocks.goalRuns = new Map<string, unknown>();
    mocks.requested = [];
  });

  it("labels a swarm run whose goal runs used the client page, reading each goal run", () => {
    mocks.goalRuns = new Map<string, unknown>([
      ["goal-a", onPage],
      ["goal-b", onPage],
    ]);
    render(<SwarmRunClientPage runIds={["goal-a", "goal-b"]} />);
    expect(screen.getByTestId("swarm-run-client-page")).toHaveTextContent(
      "Client page v1",
    );
    expect(mocks.requested).toContain("journeyRuns:getJourneyRun goal-a");
    expect(mocks.requested).toContain("journeyRuns:getJourneyRun goal-b");
  });

  it("shows nothing for a swarm run with no record", () => {
    mocks.goalRuns = new Map<string, unknown>([
      ["goal-a", today],
      ["goal-b", {}],
    ]);
    const { container } = render(
      <SwarmRunClientPage runIds={["goal-a", "goal-b"]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says how many goal runs used the page when a swarm run mixes pages", () => {
    mocks.goalRuns = new Map<string, unknown>([
      ["goal-a", onPage],
      ["goal-b", today],
      ["goal-c", onPage],
    ]);
    render(<SwarmRunClientPage runIds={["goal-a", "goal-b", "goal-c"]} />);
    expect(screen.getByTestId("swarm-run-client-page")).toHaveTextContent(
      "Client page v1 on 2 of 3 goal runs",
    );
  });

  it("waits for every goal run, and shows nothing when one can't be read", () => {
    mocks.goalRuns = new Map<string, unknown>([["goal-a", onPage]]);
    const { container, rerender } = render(
      <SwarmRunClientPage runIds={["goal-a", "goal-b"]} />,
    );
    expect(container).toBeEmptyDOMElement();
    mocks.goalRuns.set("goal-b", new Error("Outside the history window"));
    rerender(<SwarmRunClientPage runIds={["goal-a", "goal-b"]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
