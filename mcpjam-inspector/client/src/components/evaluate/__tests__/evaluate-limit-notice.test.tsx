import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SuiteRunReview } from "../suite-run-review";
import { UnifiedFindingsPanel } from "@/components/shared/actionable-insights/unified-findings-panel";
import { buildRunErrorBreakdown } from "../run-error-breakdown-model";
import { pairingPassRate } from "../run-verdict-hero-deltas";
import { RunReviewQueue } from "../run-review-queue";
import { CellResults } from "../run-results-cell";
import type { EvalIteration } from "../../evals/types";
import {
  extractEvaluateMidRunLimitRefusal,
  extractGenerationLimitRefusal,
} from "@/lib/limit-refusal-adapter";
import type { EvalCase, EvalSuite } from "../../evals/types";

const suite: EvalSuite = {
  _id: "suite-1",
  name: "Checkout MCP Suite",
  description: "",
  environment: { servers: ["checkout"] },
  createdAt: 1,
  updatedAt: 1,
};

const testCase: EvalCase = {
  _id: "case-1",
  evalTestSuiteId: "suite-1",
  title: "Charge customer",
  query: "Charge $10",
  models: [{ model: "gpt-4o", provider: "openai" }],
  runs: 1,
  expectedToolCalls: [],
};

describe("Evaluate LimitNotice live wiring", () => {
  it("names the per-call minimum when some credits are left", () => {
    render(
      <SuiteRunReview
        suite={suite}
        cases={[testCase]}
        hostNamesById={new Map()}
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          outOfCreditsReason:
            "Not enough MCPJam credits · a model call needs at least 25 · resets in 3h",
          serverName: (ref) => ref,
        }}
        onClose={vi.fn()}
        onStart={vi.fn()}
      />,
    );

    expect(screen.getByText("Not enough MCPJam credits")).toBeInTheDocument();
    expect(
      screen.getByText("A model call needs at least 25 · resets in 3h"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/used all of your/)).toBeNull();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
  });

  it("shows E1a LimitNotice immediately on Start run drawer open when out of credits", () => {
    render(
      <SuiteRunReview
        suite={suite}
        cases={[testCase]}
        hostNamesById={new Map()}
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          outOfCreditsReason: "Out of MCPJam credits",
          serverName: (ref) => ref,
        }}
        onClose={vi.fn()}
        onStart={vi.fn()}
      />,
    );

    expect(screen.getByText("Out of MCPJam credits")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
  });

  it("renders LimitNotice with CTAs on Start run spend-budget failure (no dead-end prose)", async () => {
    const onStart = vi.fn().mockRejectedValue({
      code: "ORGANIZATION_SPEND_BUDGET_REACHED",
      message: "Organization spend budget reached.",
    });

    render(
      <SuiteRunReview
        suite={suite}
        cases={[testCase]}
        hostNamesById={new Map()}
        onClose={vi.fn()}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start run" }));

    expect(
      await screen.findByText("Organization spend limit reached"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Contact support" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View usage" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use own API key" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
  });

  it("classifies generation_rate_limited HTTP 429 as daily generation plan limit, not generic platform 429", () => {
    const refusal = extractGenerationLimitRefusal(
      {
        code: "generation_rate_limited",
        status: 429,
        message: "Daily generation limit reached.",
      },
      "Daily generation limit reached.",
    );
    expect(refusal?.category).toBe("plan_limit");
    expect(refusal?.title).toBe("Daily generation limit reached");
    expect(refusal?.recovery.primaryAction).toBe("upgrade_plan");
  });

  it("extracts mid-run Evaluate credit and spend-limit refusals with saved counts", () => {
    const creditStop = extractEvaluateMidRunLimitRefusal([
      { status: "completed" },
      { status: "completed" },
      { status: "failed", infraError: { class: "account_limit", code: "INSUFFICIENT_CREDITS" } },
      { status: "skipped", error: "Skipped: credits exhausted during run." },
    ]);
    expect(creditStop?.category).toBe("credits");
    expect(creditStop?.facts).toEqual({ used: 2, cap: 4, unit: "runs" });
    expect(creditStop?.summary).toContain("2 of 4 runs finished and were saved");

    const spendStop = extractEvaluateMidRunLimitRefusal([
      { status: "completed" },
      { status: "failed", infraError: { class: "account_limit", code: "ORGANIZATION_SPEND_BUDGET_REACHED" } },
    ]);
    expect(spendStop?.category).toBe("spend_budget");
    expect(spendStop?.title).toBe("Organization spend limit reached");
    expect(spendStop?.summary).not.toContain("spend cap");

    const byokProviderLimit = extractEvaluateMidRunLimitRefusal([
      { status: "completed" },
      { status: "failed", infraError: { class: "account_limit", layer: "model" } },
    ]);
    expect(byokProviderLimit).toBeNull();
  });

  it("renders disabled cooldown countdown and disables Start run on 429 launch throttle", async () => {
    const onStart = vi.fn().mockRejectedValue({
      code: "mcpjam_rate_limit",
      status: 429,
      retryAfterMs: 30_000,
      message: "Too many requests. Try again in 30s.",
    });

    render(
      <SuiteRunReview
        suite={suite}
        cases={[testCase]}
        hostNamesById={new Map()}
        onClose={vi.fn()}
        onStart={onStart}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start run" }));

    const retryBtn = await screen.findByRole("button", {
      name: /Try again in/i,
    });
    expect(retryBtn).toBeDisabled();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    });
  });

  it("renders LimitNotice in UnifiedFindingsPanel when AI analysis is skipped for daily quota (auto_limit_reached)", () => {
    render(
      <UnifiedFindingsPanel
        snapshot={{
          schemaVersion: 1,
          runId: "run-1",
          casesTotal: 1,
          iterationsTotal: 1,
          passRate: 1,
        } as unknown as Parameters<typeof UnifiedFindingsPanel>[0]["snapshot"]}
        findings={[]}
        provenance={[]}
        observationState={null}
        observationCoverage={null}
        mode="deterministic"
        analyze={{
          available: false,
          pending: false,
          error: null,
          onRun: vi.fn(),
        }}
        analysisFailure={{
          skipped: true,
          errorCode: "auto_limit_reached",
        }}
      />,
    );

    expect(
      screen.getByText("Daily AI analysis limit reached"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/12\/day on Free, 50\/day on Pro/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Manual analysis is still available/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/25 free|unlimited/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "See plans" }),
    ).toBeInTheDocument();
  });

  it("suppresses error breakdown toast, failed iterations review queue, and 100% score for credit-stopped runs", () => {
    const passed = Array.from({ length: 8 }, (_, i) => ({
      _id: `pass-${i}`,
      status: "completed",
      result: "passed",
    })) as unknown as EvalIteration[];
    const stopped = Array.from({ length: 4 }, (_, i) => ({
      _id: `stop-${i}`,
      status: "failed",
      result: "failed",
      error: "Out of MCPJam credits",
      infraError: { class: "account_limit", code: "INSUFFICIENT_CREDITS" },
    })) as unknown as EvalIteration[];

    expect(buildRunErrorBreakdown({ iterations: [...passed, ...stopped] })).toBeNull();
    expect(Math.round(pairingPassRate({ passed: 8, failed: 0, stopped: 4 }) ?? 0)).toBe(67);

    const { container } = render(
      <RunReviewQueue
        rows={[{ key: "case-1", title: "Case 1", accounts: [] } as never]}
        targets={[
          {
            key: "t1",
            client: "Claude",
            model: "claude-sonnet-4",
            cells: new Map([["case-1", stopped]]),
          } as never,
        ]}
        matchesCellStatus={() => true}
        onInspectCase={vi.fn()}
        theme="light"
      />,
    );
    expect(container.firstChild).toBeNull();

    render(<CellResults items={[...passed, ...stopped]} />);
    expect(screen.getByText("4 stopped")).toBeInTheDocument();
    expect(screen.queryByText(/4 failed/i)).not.toBeInTheDocument();
  });
});
