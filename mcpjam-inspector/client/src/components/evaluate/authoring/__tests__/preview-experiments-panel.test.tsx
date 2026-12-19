import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { ClimbsRoute } from "@/components/climbs/ClimbsRoute";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ClimbDetail } from "@/components/climbs/climb-api";
import { PreviewExperimentsPanel } from "../preview-experiments-panel";

const state = vi.hoisted(() => ({
  enabled: true,
  mockReads: vi.fn(),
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
  useQueries: (queries: Record<string, {query: never; args: {mockId?: string}}>) => {
    for (const {query, args} of Object.values(queries)) {
      if (args.mockId) state.mockReads(getFunctionName(query), args);
    }
    return {};
  },
  useMutation: () => state.mutate,
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "mock-servers-enabled" || (key === "climbs-enabled" && state.enabled),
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
  state.mockReads.mockClear();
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
    <PreviewExperimentsPanel suiteId="s1" projectId={projectId} />,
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
    `${base}/preview?tab=experiments&benchmark=s1&climb=c1`,
  );
  rerender(
    <PreviewExperimentsPanel suiteId="s1" projectId={projectId} climbId="c1" />,
  );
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
    `${base}/preview?tab=experiments&benchmark=s1`,
  );
});

it.each([
  ["pending", undefined],
  ["stale", null],
  ["different project", { ...detail, climb: { ...detail.climb, projectId: "other" } }],
  ["different Benchmark", { ...detail, climb: { ...detail.climb, suiteId: "other" } }],
  ["different climb", { ...detail, climb: { ...detail.climb, _id: "other" } }],
] as const)("skips linked mock reads when %s, including after access changes", (_, unavailable) => {
  const view = () => (
    <MemoryRouter initialEntries={[`${base}/preview?tab=experiments&benchmark=s1&climb=c1&signIn=m1`]}>
      <PreviewExperimentsPanel projectId={projectId} suiteId="s1" climbId="c1" />
    </MemoryRouter>
  );
  const deny = () => state.query.mockImplementation(name => name === "climbs:get" ? unavailable : undefined);
  deny();
  const { rerender } = render(view());
  expect(state.mockReads).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  state.query.mockImplementation(name => name === "climbs:get" ? detail : undefined);
  rerender(view());
  expect(state.mockReads).toHaveBeenCalledWith("climbs:get", { climbId: "c1", mockId: "m1" });
  state.mockReads.mockClear();
  deny();
  rerender(view());
  expect(state.mockReads).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
});

it("recovers from denied access without showing a decision", () => {
  state.query.mockImplementation(() => {
    throw new Error("Access denied");
  });
  render(
    <PreviewExperimentsPanel suiteId="s1" projectId={projectId} climbId="c1" />,
  );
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
  render(
    <PreviewExperimentsPanel suiteId="s1" projectId="other" climbId="c1" />,
  );
  expect(
    screen.getByText("Choose an experiment from this Benchmark"),
  ).toBeVisible();
  expect(screen.queryByText("More failures")).toBeNull();
});

it("explains how to start when empty and stops reading after flag revocation", () => {
  state.query.mockReturnValue([]);
  const { rerender } = render(
    <PreviewExperimentsPanel suiteId="s1" projectId={projectId} />,
  );
  expect(screen.getByText(/Open a completed run/)).toBeVisible();
  state.enabled = false;
  state.query.mockClear();
  rerender(
    <PreviewExperimentsPanel suiteId="s1" projectId={projectId} climbId="c1" />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Climbs are unavailable",
  );
  expect(state.query).not.toHaveBeenCalled();
});

it("does not claim an empty history after a capped project read", () => {
  state.query.mockImplementation((name) =>
    name === "climbs:listForProject" ? Array(100).fill(detail.climb) : [],
  );
  render(<PreviewExperimentsPanel suiteId="older" projectId={projectId} />);
  expect(screen.getByText(/100 newest project experiments/)).toBeVisible();
  expect(screen.getByText("Open older experiments from their direct links")).toBeVisible();
  expect(screen.queryByText("No experiments yet")).toBeNull();
});

it("withholds a sibling Benchmark's list rows and linked decisions", () => {
  const { rerender } = render(
    <PreviewExperimentsPanel suiteId="s2" projectId={projectId} />,
  );
  expect(screen.getByText("No experiments yet")).toBeVisible();
  expect(state.query).not.toHaveBeenCalledWith("climbs:get", expect.anything());
  rerender(
    <PreviewExperimentsPanel suiteId="s2" projectId={projectId} climbId="c1" />,
  );
  expect(
    screen.getByText("Choose an experiment from this Benchmark"),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
});
