import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  EvaluateHistoryHeader,
  EvaluateHistoryRow,
  EvaluateHistoryRowSkeleton,
  historyResult,
} from "../evaluate-history-row";
import type { ProjectRunRow } from "../../evals/project-runs-table";
import type { EvalIteration, EvalSuiteRun } from "../../evals/types";

const row = (overrides: Partial<ProjectRunRow> = {}): ProjectRunRow => ({
  _id: "run-1",
  suiteId: "suite-1",
  suiteName: "Diagrams",
  runNumber: 3,
  status: "completed",
  result: "passed",
  source: "ui",
  suiteSource: "ui",
  createdAt: 1000,
  completedAt: 3000,
  durationMs: 2000,
  createdBy: "user",
  createdByName: null,
  createdByImageUrl: null,
  ciMetadata: null,
  summary: { passed: 1, failed: 0, total: 1, passRate: 100 },
  ...overrides,
});

describe("Evaluate history rows", () => {
  it("shows only the commit for runs sharing a commit across branches and PRs", () => {
    const git = {
      repositoryUrl: "https://github.com/example/repo",
      commitSha: "abc1234",
      branch: "first",
      prUrl: "https://github.com/example/repo/pull/1",
    };
    render(
      <table>
        <tbody>
          <EvaluateHistoryRow
            rows={[
              row({ _id: "one", ciMetadata: git }),
              row({ _id: "two", ciMetadata: { ...git, branch: "second" } }),
              row({
                _id: "three",
                ciMetadata: {
                  ...git,
                  prUrl: "https://github.com/example/repo/pull/2",
                },
              }),
              row({ _id: "duplicate", ciMetadata: git }),
            ]}
            details={new Map()}
            historyRows={new Map()}
          />
        </tbody>
      </table>,
    );
    expect(screen.getAllByRole("link", { name: "abc1234" })).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "second" })).toBeNull();
    expect(screen.queryByRole("link", { name: "#2" })).toBeNull();
    expect(screen.getByText("UI")).toHaveClass("text-muted-foreground");
    expect(screen.getByText("UI")).not.toHaveAttribute("data-slot", "badge");
    expect(screen.getByText("UI")).toHaveAttribute("title");
  });

  it("shows the branch beside the short SHA as plain text for a laptop run with no repository URL", () => {
    render(
      <table>
        <tbody>
          <EvaluateHistoryRow
            rows={[
              row({
                _id: "laptop-1",
                source: "cli",
                ciMetadata: {
                  commitSha: "feef84af500322d5c79e9591c1fd6ee106dbbe2a",
                  branch: "qa/laptop",
                },
              }),
            ]}
            details={new Map()}
            historyRows={new Map()}
          />
        </tbody>
      </table>,
    );
    expect(screen.getByText("feef84a")).toBeVisible();
    expect(screen.getByText("feef84a")).toHaveAttribute(
      "title",
      "feef84af500322d5c79e9591c1fd6ee106dbbe2a",
    );
    expect(screen.getByText("qa/laptop")).toBeVisible();
    expect(screen.getByText("qa/laptop")).toHaveAttribute("title", "qa/laptop");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("does not infer a result from the pass percentage", () => {
    expect(historyResult([row({ result: "pending" })])).toBe("No result");
    expect(historyResult([row({ result: "failed" })])).toBe("Failed");
    expect(
      historyResult([row(), row({ status: "running", result: "pending" })]),
    ).toBe("Running");
    expect(historyResult([row({ status: "grading", result: "pending" })])).toBe(
      "Grading",
    );
    expect(
      historyResult([row({ status: "timed_out", result: "pending" })]),
    ).toBe("Timed out");
    expect(
      historyResult([row({ status: "cancelled", result: "pending" })]),
    ).toBe("Cancelled");
    expect(historyResult([])).toBe("No result");
  });

  it.each([
    ["passed", "Passed", "bg-success/15", "text-foreground"],
    ["failed", "Failed", "bg-destructive/10", "text-result-fail"],
  ] as const)("renders the shared badge for a %s run", (result, label, tint, text) => {
    render(
      <table>
        <tbody>
          <EvaluateHistoryRow
            rows={[row({ result })]}
            details={new Map()}
            historyRows={new Map()}
          />
        </tbody>
      </table>,
    );
    const badge = screen.getByText(label);
    expect(badge).toHaveAttribute("data-slot", "result-badge");
    expect(badge).toHaveClass("uppercase", tint, text);
    expect(badge.querySelector("svg")).toBeNull();
  });

  it("keeps zero measurements distinct from missing data and supports keyboard navigation", async () => {
    const run = row();
    const onOpen = vi.fn();
    const renderRow = (iterations: EvalIteration[]) => (
      <table>
        <EvaluateHistoryHeader showSuite />
        <tbody>
          <EvaluateHistoryRow
            rows={[run]}
            showSuite
            historyRows={new Map()}
            details={
              new Map([
                [run._id, { run: run as unknown as EvalSuiteRun, iterations }],
              ])
            }
            onOpen={onOpen}
          />
        </tbody>
      </table>
    );
    const { rerender } = render(
      renderRow([
        {
          _id: "it",
          suiteRunId: run._id,
          status: "completed",
          result: "passed",
          tokensUsed: 0,
          actualToolCalls: [],
        } as unknown as EvalIteration,
      ]),
    );
    const tableRow = screen.getByRole("button", { name: "Open run #3" });
    expect(within(tableRow).getAllByText("0")).toHaveLength(2);
    expect(
      screen.getAllByRole("columnheader").map((cell) => cell.textContent),
    ).toEqual([
      "Run",
      "Suite",
      "Client",
      "Model",
      "Result",
      "Rate",
      "Platform",
      "Commit",
      "Date",
      "Latency",
      "Tokens",
      "Calls",
    ]);
    tableRow.focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledOnce();
    rerender(renderRow([]));
    const cells = screen
      .getByRole("button", { name: "Open run #3" })
      .querySelectorAll("td");
    expect(cells[10]).toHaveTextContent("—");
    expect(cells[11]).toHaveTextContent("—");
  });

  it("withholds aggregate metrics until every member of a launch has loaded", () => {
    const run = row();
    render(
      <table>
        <tbody>
          <EvaluateHistoryRow
            rows={[run, row({ _id: "missing", runNumber: 4 })]}
            historyRows={new Map()}
            details={
              new Map([
                [
                  run._id,
                  { run: run as unknown as EvalSuiteRun, iterations: [] },
                ],
              ])
            }
          />
        </tbody>
      </table>,
    );
    const cells = screen.getByRole("row").querySelectorAll("td");
    expect(cells[4]).toHaveTextContent("—");
    expect(cells[9]).toHaveTextContent("—");
    expect(cells[10]).toHaveTextContent("—");
  });

  it("draws an all-skeleton row, since an unread launch is not yet a row", () => {
    render(
      <table>
        <tbody>
          <EvaluateHistoryRowSkeleton showSuite />
        </tbody>
      </table>,
    );
    // aria-hidden, so the row is absent from the a11y tree by design: the
    // table's footer already announces that the history is loading.
    expect(screen.queryByRole("row")).toBeNull();
    const cells = screen
      .getByTestId("run-history-row-skeleton")
      .querySelectorAll("td");
    // One per header column, so the columns do not jump when the row lands.
    expect(cells).toHaveLength(12);
    for (const cell of cells) {
      expect(cell.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(cell).not.toHaveTextContent("—");
    }
  });

  it("deletes from its own button without opening the run", async () => {
    const onOpen = vi.fn();
    const onDelete = vi.fn();
    render(
      <table>
        <EvaluateHistoryHeader showActions />
        <tbody>
          <EvaluateHistoryRow
            rows={[row()]}
            details={new Map()}
            historyRows={new Map()}
            showActions
            onOpen={onOpen}
            onDelete={onDelete}
          />
        </tbody>
      </table>,
    );
    // The column has no visible title, only a screen-reader label.
    expect(screen.getByText("Actions")).toHaveClass("sr-only");

    const button = screen.getByRole("button", { name: /Actions for .*Run #3/ });
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete run" }));
    button.focus();
    await userEvent.keyboard("{Enter}{Enter}");
    expect(onDelete).toHaveBeenCalledTimes(2);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("puts an ⓘ beside the hinted column headers only", () => {
    const { rerender } = render(
      <table>
        <EvaluateHistoryHeader
          hints={{ Latency: "Median time.", Calls: "Tool calls." }}
        />
      </table>,
    );
    expect(screen.getByRole("button", { name: "About Latency" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "About Calls" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "About Tokens" })).toBeNull();
    rerender(
      <table>
        <EvaluateHistoryHeader />
      </table>,
    );
    expect(screen.queryByRole("button", { name: /^About / })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Latency" })).toBeTruthy();
  });

  it("keeps the actions column but hides the button when the row cannot be deleted", () => {
    render(
      <table>
        <EvaluateHistoryHeader showActions />
        <tbody>
          <EvaluateHistoryRow
            rows={[row()]}
            details={new Map()}
            historyRows={new Map()}
            showActions
          />
        </tbody>
      </table>,
    );
    expect(screen.queryByRole("button", { name: /Delete run/ })).toBeNull();
    const [headerRow, bodyRow] = screen.getAllByRole("row");
    expect(within(bodyRow).getAllByRole("cell")).toHaveLength(
      within(headerRow).getAllByRole("columnheader").length,
    );
  });
});
