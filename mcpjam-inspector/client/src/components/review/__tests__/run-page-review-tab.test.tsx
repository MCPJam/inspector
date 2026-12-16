import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EvaluateRunPage } from "../../evaluate/evaluate-run-page";
import type { EvalSuiteRun } from "../../evals/types";

import { MemoryRouter } from "react-router";
import { getFunctionName } from "convex/server";
import { useVerifiedPreviewResultOrigin } from "../../evaluate/authoring/use-preview-result-origin";

const flag = vi.hoisted(() => ({
  on: true as boolean | undefined,
  access: true as boolean | undefined,
  climbs: true as boolean | undefined,
}));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) => key === "climbs-enabled" ? flag.climbs : flag.on,
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreview: () => flag.access,
  useEvalsPreviewStatus: () => ({ enabled: flag.access }),
}));
vi.mock("../../evaluate/journey-run-facts", () => ({ JourneyRunFacts: () => null }));
vi.mock("../../evals/manual-skill-report", () => ({
  ManualSkillReport: () => <div>Skill outcomes</div>,
}));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));
vi.mock("../../evaluate/run-server-groups", () => ({ RunServerGroups: () => null }));
vi.mock("../../evaluate/evaluate-run-compare", () => ({
  EvaluateRunCompare: () => <div>Compare picker</div>,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("../../evals/trace-viewer", () => ({ TraceViewer: () => <div>Transcript</div> }));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useAction: () => async () => ({ messages: [] }),
  useQuery: (ref: never) => {
    switch (getFunctionName(ref)) {
      case "reviewQueue:getForRun":
        return {
          total: 2,
          items: ["failed", "passed"].map((result, i) => ({
            sessionId: `s${i}`,
            iterationId: `it${i}`,
            caseKey: "case",
            caseTitle: "Book",
            environment: `Client ${i}`,
            result,
            reason: i ? { kind: "same_case" } : { kind: "spread" },
            digest: { error: i ? undefined : "Judged error" },
          })),
        };
      case "users:getCurrentUser":
        return { _id: "u1" };
      case "sessionNotes:listForRun":
      case "projects:getProjectMembers":
        return [];
      default:
        return {
          suggestions: [{
            id: "guess",
            title: "Failed booking",
            affected: [{ sessionId: "s0", caseKey: "case" }],
          }],
          findings: [],
        };
    }
  },
}));
// Every flag is on here, climbs too, and the climb button reads Convex.
vi.mock("../../climbs/ClimbFromRunButton", () => ({
  ClimbFromRunAction: () => <span>Ordinary server picker</span>,
}));
vi.mock("../../climbs/JourneyClimbFromRunAction", () => ({
  JourneyClimbFromRunAction: () => <span>Journey eligibility</span>,
}));
const envelope = vi.hoisted(() => vi.fn());
vi.mock("../../shared/actionable-insights/use-insights-envelope", () => ({
  useInsightsEnvelope: envelope,
}));

const run = {
  _id: "run-1",
  suiteId: "suite-1",
  createdBy: "u1",
  runNumber: 1,
  configRevision: "1",
  configSnapshot: { tests: [], environment: { servers: [] } },
  status: "completed",
  result: "passed",
  createdAt: 1,
  completedAt: 2,
  source: "ui",
  namedHostId: "host-1",
  summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
} as unknown as EvalSuiteRun;

const page = (view?: "review", onViewChange = vi.fn(), preview = false, selected = run) => (
  <EvaluateRunPage
    run={selected}
    preview={preview}
    hostNamesById={new Map([["host-1", "Claude"]])}
    otherRuns={[{ ...run, _id: "run-2" }]}
    defaultCompareRunId={null}
    onCompareWithRun={vi.fn()}
    view={view}
    onViewChange={onViewChange}
  >
    <div>results body</div>
  </EvaluateRunPage>
);

beforeEach(() => {
  envelope.mockReset();
  flag.on = true;
  flag.climbs = true;
  flag.access = true;
});

describe("Review tab on the run page", () => {
  it.each([
    ["benchmarks&benchmark=suite-1", "Back to Benchmark"],
    ["experiments&climb=c1", "Back to Experiments"],
  ])("keeps cached Journey outcomes blind through access changes for %s", async (hint, back) => {
    vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
    const projectId = "a".repeat(32);
    const cached = {
      ...run,
      projectId,
      manualSkills: { serverId: "server", excludedUris: [] },
      configSnapshot: {
        ...run.configSnapshot,
        tests: [{ title: "Visit", query: "Book", runs: 1, expectedToolCalls: [], evalScenarioRevisionId: "rev" }],
      },
    };
    const changeView = vi.fn();
    function CachedReview() {
      const origin = useVerifiedPreviewResultOrigin({
        projectId,
        suite: { _id: run.suiteId, projectId },
        experimentsAvailable: true,
      });
      return <>{origin?.label}{page("review", changeView, !!origin, cached)}</>;
    }
    const review = () => (
      <MemoryRouter initialEntries={[`/p/${projectId}/evaluate/suite/suite-1/runs/run-1?view=review&previewTab=${hint}`]}>
        <CachedReview />
      </MemoryRouter>
    );
    try {
      flag.access = undefined;
      flag.on = undefined;
      const { rerender, container } = render(review());
      const expectBlind = () => {
        const outcome = /\b(pass(ed)?|fail(ed|ures?)?|Judged error)\b/i;
        expect(container.textContent).not.toMatch(outcome);
        for (const node of container.querySelectorAll("[aria-label], [title], [alt]")) {
          for (const name of ["aria-label", "title", "alt"]) {
            expect(node.getAttribute(name) ?? "").not.toMatch(outcome);
          }
        }
        expect(screen.queryByTestId("guess-switch")).toBeNull();
      };
      expect(screen.queryByText("results body")).toBeNull();
      expect(screen.queryByTestId("evaluate-run-header")).toBeNull();
      flag.on = true;
      for (const [access, climbs] of [[undefined, true], [true, undefined], [true, true], [true, false], [true, true], [false, true]]) {
        flag.access = access;
        flag.climbs = climbs;
        rerender(review());
        expect(!!screen.queryByText(back)).toBe(!!access && (hint.startsWith("benchmarks") || !!climbs));
        expect(screen.getByTestId("progress")).toHaveTextContent("0 of 2 read, 0 with notes");
        expectBlind();
        if (screen.queryByTestId("start-reading")) {
          await userEvent.click(screen.getByTestId("start-reading"));
          expect(screen.getByTestId("queue-row-s0")).toHaveAttribute("aria-current", "true");
          expectBlind();
          await userEvent.click(screen.getByTestId("queue-row-s1"));
        }
        expect(screen.getByTestId("queue-row-s1")).toHaveAttribute("aria-current", "true");
        expect(screen.getByText("Transcript")).toBeVisible();
        expectBlind();
        expect(screen.queryByTestId("evaluate-run-header")).toBeNull();
        expect(screen.queryByText("Skill outcomes")).toBeNull();
        expect(envelope).not.toHaveBeenCalled();
      }
      flag.access = true;
      flag.on = false;
      rerender(review());
      expect(screen.queryByText("results body")).toBeNull();
      expect(screen.queryByTestId("evaluate-run-header")).toBeNull();
      expect(screen.queryByText("Skill outcomes")).toBeNull();
      expect(envelope).not.toHaveBeenCalled();
      screen.getByRole("button", { name: "Show results" }).click();
      expect(changeView).toHaveBeenCalledWith(undefined);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses ordinary eligibility in Preview but never falls back for a Journey without a reference", () => {
    const { rerender } = render(page(undefined, undefined, true));
    expect(screen.getByText("Ordinary server picker")).toBeVisible();
    expect(screen.queryByText("Journey eligibility")).toBeNull();
    rerender(page(undefined, undefined, true, {
      ...run,
      configSnapshot: {
        ...run.configSnapshot,
        tests: [{ title: "Visit", query: "Book", runs: 1, expectedToolCalls: [], evalScenarioRevisionId: "rev" }],
      },
    }));
    expect(screen.getByText("Journey eligibility")).toBeVisible();
    expect(screen.queryByText("Ordinary server picker")).toBeNull();
  });

  it("removes saved findings when opening Compare", async () => {
    envelope.mockReturnValue({ status: "completed", findings: [], coverage: {} });
    render(page(undefined, undefined, true));
    expect(screen.getByRole("button", { name: /Findings/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Compare runs" }));
    expect(screen.getByText("Compare picker")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Findings/ })).toBeNull();
  });

  it("reads saved findings only for completed Preview results, never beside review", async () => {
    envelope.mockReturnValue({
      status: "completed",
      coverage: {},
      truncation: { truncated: false },
      findings: [{
        id: "f1",
        title: "Calendar rejects dates",
        actionTarget: "mcp_server",
        actionability: "investigate",
        confidence: "high",
        observed: "Invalid date",
        recommendation: "Check date format",
        acceptanceCriteria: [],
        evidence: [],
      }],
    });
    const { rerender } = render(page());
    rerender(page(undefined, undefined, true, { ...run, status: "running" }));
    rerender(page("review", undefined, true));
    expect(envelope).not.toHaveBeenCalled();
    expect(screen.queryByTestId("evaluate-run-header")).toBeNull();
    rerender(page(undefined, undefined, true));
    expect(screen.getByTestId("evaluate-run-header")).toBeVisible();
    expect(envelope).toHaveBeenCalledWith({ kind: "eval_run", suiteRunId: "run-1" });
    await userEvent.click(screen.getByRole("button", { name: "Findings (1)" }));
    expect(screen.getByText("Calendar rejects dates")).toBeVisible();
    rerender(page("review", undefined, true));
    expect(screen.queryByText("Calendar rejects dates")).toBeNull();
    expect(screen.queryByRole("button", { name: /Findings/ })).toBeNull();
    envelope.mockReturnValue({ status: "not_requested" });
    rerender(page(undefined, undefined, true));
    expect(screen.queryByRole("button", { name: /Findings/ })).toBeNull();
    expect(screen.getByText("results body")).toBeVisible();
  });

  it("shows Results first and switches to Review", async () => {
    const onViewChange = vi.fn();
    render(page(undefined, onViewChange));
    expect(screen.getByText("results body")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onViewChange).toHaveBeenCalledWith("review");
  });

  it("keeps outcomes in ordinary review", async () => {
    render(page("review"));
    expect(screen.getByTestId("evaluate-run-header")).toBeVisible();
    expect(screen.getByText("Passed")).toBeVisible();
    await userEvent.click(screen.getByTestId("start-reading"));
    expect(screen.getAllByText("Failed")).toHaveLength(2);
    expect(screen.getByText("Judged error")).toBeVisible();
    expect(screen.queryByText("results body")).toBeNull();
  });

  it("has no tab row with the flag off", () => {
    flag.on = false;
    render(page("review"));
    expect(screen.queryByTestId("run-page-tabs")).toBeNull();
    expect(screen.getByText("results body")).toBeTruthy();
  });
});
