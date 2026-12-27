import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { ClimbsRoute } from "@/components/climbs/ClimbsRoute";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ClimbDetail } from "@/components/climbs/climb-api";
import { PreviewExperimentsPanel } from "../preview-experiments-panel";

const state = vi.hoisted(() => ({
  enabled: true,
  navigate: vi.fn(),
  query: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/hooks/useEvalsPreview", () => ({ usePreviewNavigation: () => ({ experiments: false }) }));
vi.mock("@/lib/app-route-context", () => ({
  useAppRouteContext: () => ({ convexProjectId: projectId }),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: never, args: unknown) =>
    state.query(getFunctionName(ref), args),
  useQueries: () => ({}),
  useMutation: () => state.mutate,
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "climbs-enabled" && state.enabled,
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({ hostedCatalog: [] }),
}));

const projectId = "jd7a7tm9rh2f1k2t0tqeywtd8h7y06qx";
const base = `/p/${projectId}/evaluate`;
const detail: ClimbDetail = {
  climb: {
    _id: "c1",
    projectId,
    suiteId: "s1",
    baselineRunId: "source",
    serverId: "server",
    targets: [],
    state: "ready",
    bestRunId: "source",
    createdAt: 1,
  },
  baseline: {},
  rounds: [
    {
      _id: "k0",
      number: 0,
      kind: "baseline",
      summary: "Baseline",
      mockServerId: "mock",
      mockVersion: 1,
      runId: "base",
      againstRunId: "source",
      status: "settled",
      reasons: [],
      moves: [],
    },
    {
      _id: "k1",
      number: 1,
      kind: "change",
      summary: "Clarify dates",
      mockServerId: "mock",
      mockVersion: 2,
      runId: "round",
      againstRunId: "source",
      status: "settled",
      verdict: "reverted",
      decidedBy: "member",
      decisionReason: "More failures",
      reasons: [],
      moves: [],
    },
  ],
};

beforeEach(() => {
  state.enabled = true;
  state.navigate.mockReset();
  state.query.mockReset().mockImplementation((name) => {
    if (name === "climbs:listForProject")
      return [{ ...detail.climb, changeRounds: 1 }];
    if (name === "climbs:get") return detail;
    return undefined;
  });
});

it("keeps keyboard selection, baseline, round evidence and Back in the project", () => {
  const { rerender } = render(
    <PreviewExperimentsPanel projectId={projectId} />,
  );
  expect(state.query).toHaveBeenCalledWith("climbs:listForProject", {
    projectId,
  });
  const source = `${base}/suite/s1/runs/source?previewTab=experiments&climb=c1`;
  expect(screen.getByRole("link", { name: "Baseline run" })).toHaveAttribute(
    "href",
    source,
  );
  fireEvent.keyDown(screen.getByRole("row", { name: /Unknown server/ }), {
    key: "Enter",
  });
  expect(state.navigate).toHaveBeenCalledWith(
    `${base}/preview?tab=experiments&climb=c1`,
  );
  rerender(<PreviewExperimentsPanel projectId={projectId} climbId="c1" />);
  expect(screen.getByText("More failures")).toBeVisible();
  expect(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
  expect(state.mutate).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Baseline run" })).toHaveAttribute(
    "href",
    source,
  );
  expect(screen.getByRole("link", { name: "Open the run" })).toHaveAttribute(
    "href",
    `${base}/suite/s1/runs/round?previewTab=experiments&climb=c1`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to Experiments" }));
  expect(state.navigate).toHaveBeenLastCalledWith(
    `${base}/preview?tab=experiments`,
  );
});

it("recovers from denied access without showing a decision", () => {
  state.query.mockImplementation(() => {
    throw new Error("Access denied");
  });
  render(<PreviewExperimentsPanel projectId={projectId} climbId="c1" />);
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  state.query.mockImplementation((name) => name === "climbs:get" ? detail : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByText("More failures")).toBeVisible();
});

it("keeps ordinary Climb and baseline destinations outside Preview", () => {
  render(<MemoryRouter initialEntries={["/climbs"]}><ClimbsRoute /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Baseline run" })).toHaveAttribute(
    "href", "/evaluate/suite/s1/runs/source",
  );
  fireEvent.click(screen.getByRole("row", { name: /Unknown server/ }));
  expect(state.navigate).toHaveBeenCalledWith("/climbs/c1");
});

it("withholds a linked climb belonging to a different project", () => {
  render(<PreviewExperimentsPanel projectId="other" climbId="c1" />);
  expect(screen.getByText("Climb unavailable in this project")).toBeVisible();
  expect(screen.queryByText("More failures")).toBeNull();
});

it("explains how to start when empty and stops reading after flag revocation", () => {
  state.query.mockReturnValue([]);
  const { rerender } = render(
    <PreviewExperimentsPanel projectId={projectId} />,
  );
  expect(screen.getByText(/Open a completed run/)).toBeVisible();
  state.enabled = false;
  state.query.mockClear();
  rerender(<PreviewExperimentsPanel projectId={projectId} climbId="c1" />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Climbs are unavailable",
  );
  expect(state.query).not.toHaveBeenCalled();
});
