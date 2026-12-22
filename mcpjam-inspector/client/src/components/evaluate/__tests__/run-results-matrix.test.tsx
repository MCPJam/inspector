import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { comparisonKey } from "@mcpjam/sdk/browser";
import { RunResultsMatrix } from "../run-results-matrix";
import {
  buildRunResultsMatrix,
  launchRuns,
  resultCounts,
  cellResult,
} from "../run-results-matrix-model";
import type { EvalIteration, EvalSuiteRun } from "../../evals/types";

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useConvex: () => ({ query: async () => null }),
  useQueries: () => ({}),
  useQuery: () => undefined,
}));

function run(id: string, overrides: Partial<EvalSuiteRun> = {}): EvalSuiteRun {
  return {
    _id: id,
    suiteId: "suite",
    runGroupId: "launch",
    namedHostId: "claude",
    effectiveModelId: "sonnet",
    runNumber: 3,
    status: "completed",
    configSnapshot: { tests: [], environment: { servers: [] } },
    ...overrides,
  } as EvalSuiteRun;
}
function iteration(
  id: string,
  runId: string,
  overrides: Partial<EvalIteration> = {},
): EvalIteration {
  return {
    _id: id,
    suiteRunId: runId,
    testCaseId: "refund",
    status: "completed",
    result: "passed",
    resultSource: "reported",
    tokensUsed: 500,
    actualToolCalls: [],
    startedAt: 1000,
    updatedAt: 2000,
    testCaseSnapshot: {
      title: "Refund order",
      model: "sonnet",
      provider: "anthropic",
      query: "Refund the order",
      expectedToolCalls: [],
    },
    ...overrides,
  } as EvalIteration;
}
const names = new Map([
  ["claude", "Claude"],
  ["cursor", "Cursor"],
]);

describe("run results matrix", () => {
  it("links failures directly to iterations within the filtered matrix target", async () => {
    const user = userEvent.setup();
    const claude = run("one");
    const cursor = run("two", { namedHostId: "cursor", effectiveModelId: "opus" });
    const props = {
      run: claude,
      runs: [claude, cursor],
      iterations: [
        iteration("failed-claude", "one", { result: "failed" }),
        iteration("failed-cursor", "two", {
          result: "failed",
          testCaseSnapshot: {
            title: "Refund order",
            model: "opus",
            provider: "anthropic",
            query: "Refund the order",
            expectedToolCalls: [],
          },
        }),
      ],
      hostNamesById: names,
      caseResultHref: (caseKey: string, target: { key: string } | null, id?: string) =>
        "/cases/" + caseKey + (id ? "/iterations/" + id : "") + "?target=" + (target?.key ?? ""),
      onOpenCaseResult: vi.fn(),
    };
    const { rerender } = render(<RunResultsMatrix {...props} />);
    const review = screen.getByRole("complementary", { name: "Needs review" });
    expect(
      review.compareDocumentPosition(screen.getByRole("table")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(review).getByRole("heading", { name: /Refund order/ })).toBeVisible();
    expect(within(review).getAllByRole("link")).toHaveLength(2);
    const entry = within(review).getByRole("link", { name: /Review Refund order on Claude/ });
    const cell = screen.getByRole("link", { name: /Open Refund order on Claude/ });
    expect(entry.getAttribute("href")).toBe(cell.getAttribute("href")?.replace("?", "/iterations/failed-claude?"));
    await user.click(entry);
    await user.click(cell);
    expect(props.onOpenCaseResult).toHaveBeenCalledTimes(2);
    expect(props.onOpenCaseResult.mock.calls[0]).toEqual(["refund", props.onOpenCaseResult.mock.calls[1][1], "failed-claude"]);

    rerender(<RunResultsMatrix {...props} modelIds={["sonnet"]} />);
    expect(within(review).getAllByRole("link")).toHaveLength(1);
    await user.type(screen.getByLabelText("Find a test case"), "unknown");
    expect(review).not.toBeInTheDocument();
  });

  it.each([
    [[], null],
    [["passed", "passed"], "passed"],
    [["passed", "failed"], "failed"],
    [["passed", "timed_out"], "failed"],
    [["passed", "cancelled"], "cancelled"],
    [["failed", "cancelled"], "failed"],
    [["passed", "failed", "pending"], "pending"],
  ] as const)("uses the displayed result for %j", (results, expected) => {
    expect(
      cellResult(
        results.map((result, index) =>
          iteration(String(index), "one", {
            result,
            status:
              result === "pending"
                ? "running"
                : result === "cancelled"
                  ? "cancelled"
                  : result === "timed_out"
                    ? "timed_out"
                    : "completed",
          }),
        ),
      ),
    ).toBe(expected);
  });

  it("opens the test case from the left column in Results and Metrics", async () => {
    const user = userEvent.setup();
    const onEditCase = vi.fn();
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[iteration("pass", "one")]}
        hostNamesById={names}
        onEditCase={onEditCase}
      />,
    );
    const caseButton = screen.getByRole("button", {
      name: "Open test case: Refund order",
    });
    expect(caseButton).toHaveClass("min-h-16", "text-foreground");
    expect(caseButton).not.toHaveClass("hover:underline", "hover:bg-muted/30");
    expect(caseButton.closest("th")).toHaveClass("hover:bg-muted/50");
    await user.click(caseButton);
    expect(onEditCase).toHaveBeenLastCalledWith("refund");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Metrics" }));
    screen
      .getByRole("button", { name: "Open test case: Refund order" })
      .focus();
    await user.keyboard("{Enter}");
    expect(onEditCase).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps case names as text when navigation or a saved case ID is missing", () => {
    const props = {
      run: run("one"),
      iterations: [iteration("pass", "one")],
      hostNamesById: names,
    };
    const { rerender } = render(<RunResultsMatrix {...props} />);
    expect(
      screen.queryByRole("button", { name: /Open test case:/ }),
    ).toBeNull();
    rerender(
      <RunResultsMatrix
        {...props}
        iterations={[iteration("pass", "one", { testCaseId: undefined })]}
        onEditCase={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /Open test case:/ }),
    ).toBeNull();
    expect(
      screen.getByRole("rowheader", { name: "Refund order" }),
    ).toBeVisible();
  });

  it("shows the pass fraction alongside the outcome badge", () => {
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[iteration("pass", "one")]}
        hostNamesById={names}
      />,
    );
    expect(screen.getByLabelText("1 of 1 iterations passed")).toHaveTextContent(
      "1 of 1 passed",
    );
    expect(screen.getByText("Passed", { exact: true })).toHaveAttribute("data-slot", "badge");
  });

  it("opens evaluator settings from the iteration scorecard", async () => {
    const onEditEvaluator = vi.fn();
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[iteration("pass", "one")]}
        hostNamesById={names}
        onEditEvaluator={onEditEvaluator}
      />,
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Configure test case evaluators" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Open iteration 1 details" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Configure test case evaluators" }),
    );
    expect(onEditEvaluator).toHaveBeenCalledWith("refund");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the saved case editor and closes the iterations drawer", async () => {
    const onEditCase = vi.fn();
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[iteration("pass", "one")]}
        hostNamesById={names}
        onEditCase={onEditCase}
      />,
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Edit test case",
      }),
    );
    expect(onEditCase).toHaveBeenCalledWith("refund");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows only the empty state when switching to a pairing without iterations", async () => {
    const user = userEvent.setup();
    render(
      <RunResultsMatrix
        run={run("one")}
        runs={[run("two", { namedHostId: "cursor", effectiveModelId: "gpt" })]}
        iterations={[iteration("pass", "one")]}
        hostNamesById={names}
      />,
    );
    await user.click(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByText("1/1")).toBeVisible();
    await user.click(drawer.getByRole("button", { name: "Cursor · gpt" }));
    expect(
      drawer.getAllByText(
        "No recorded iterations for this case on this client and model.",
      ),
    ).toHaveLength(1);
    expect(drawer.queryByText("0/0")).toBeNull();
    expect(drawer.queryByText("Passed")).toBeNull();
    expect(drawer.queryByText("P50")).toBeNull();
    expect(drawer.queryByText("Iterations")).toBeNull();
    expect(drawer.queryByText("Client / Model")).toBeNull();
    await user.click(drawer.getByRole("button", { name: "Claude · sonnet" }));
    expect(drawer.getByText("1/1")).toBeVisible();
  });

  it("uses persisted models only to seed queued columns, never phantom completed columns", () => {
    const current = run("legacy", {
      namedHostId: undefined,
      effectiveModelId: undefined,
      client: { name: "Claude", hostStyle: "claude", source: "suite_default" },
      configSnapshot: {
        environment: { servers: [] },
        tests: [
          {
            title: "Refund order",
            models: [{ model: "sonnet", provider: "anthropic" }],
          } as any,
        ],
      },
    });
    const args = {
      run: current,
      runs: [],
      iterations: [iteration("i", "legacy")],
      hostNamesById: names,
    };
    const completed = buildRunResultsMatrix(args);
    expect(
      completed.targets.map((target) => [target.client, target.modelId]),
    ).toEqual([["Claude", "sonnet"]]);
    const queued = buildRunResultsMatrix({
      ...args,
      run: { ...current, status: "pending" },
      iterations: [],
    });
    expect(queued.targets.map((target) => target.modelId)).toEqual(["sonnet"]);
  });
  it("uses a display label without inventing a model ID for the client default", () => {
    const matrix = buildRunResultsMatrix({
      run: run("one", { effectiveModelId: undefined }),
      runs: [],
      iterations: [iteration("i", "one", { testCaseSnapshot: undefined })],
      hostNamesById: names,
    });
    expect(matrix.targets).toHaveLength(1);
    expect(matrix.targets[0].model).toBe("Client default");
    expect(matrix.targets[0].modelId).toBeUndefined();
  });

  it("scopes columns to one launch and keeps multiple models on one client separate", () => {
    const current = run("one");
    const sibling = run("two", { effectiveModelId: "opus" });
    const unrelated = run("old", { runGroupId: "older" });
    const foreign = run("foreign", { suiteId: "other-suite" });
    expect(
      launchRuns(current, [current, sibling, unrelated, foreign]).map(
        (item) => item._id,
      ),
    ).toEqual(["one", "two"]);
    expect(
      launchRuns(run("solo", { runGroupId: undefined }), [unrelated]),
    ).toHaveLength(1);
    const matrix = buildRunResultsMatrix({
      run: current,
      runs: [sibling, unrelated],
      iterations: [
        iteration("i1", "one"),
        iteration("i2", "two", { result: "failed" }),
        iteration("old", "old"),
      ],
      hostNamesById: names,
    });
    expect(matrix.targets.map((target) => target.model)).toEqual([
      "sonnet",
      "opus",
    ]);
    expect(
      matrix.targets[0].cells.get("refund")?.map((item) => item._id),
    ).toEqual(["i1"]);
    expect(matrix.targets[1].counts.failed).toBe(1);
    expect(matrix.targets[0].cost.totalUsd).toBeNull();
  });

  it("shows snapshotted cases before iterations arrive without inventing outcomes", () => {
    const pending = run("queued", {
      status: "pending",
      configSnapshot: {
        environment: { servers: [] },
        tests: [
          {
            title: "Awaiting case",
            testCaseId: "waiting",
            model: "sonnet",
          } as never,
        ],
      },
    });
    const matrix = buildRunResultsMatrix({
      run: pending,
      runs: [],
      iterations: [],
      hostNamesById: names,
    });
    expect(matrix.rows).toEqual([
      { key: "waiting", title: "Awaiting case", testCaseId: "waiting" },
    ]);
    expect(matrix.targets[0].counts).toEqual({
      passed: 0,
      failed: 0,
      stopped: 0,
      pending: 0,
      cancelled: 0,
      leftRecording: 0,
      setupFailed: 0,
    });
  });

  it("does not turn pending or cancelled iterations into failures", () => {
    expect(
      resultCounts([
        iteration("i1", "one", { result: "pending", status: "running" }),
        iteration("i2", "one", { result: "cancelled", status: "cancelled" }),
        iteration("i3", "one", { result: "timed_out", status: "timed_out" }),
        iteration("i4", "one", { result: "failed", status: "left_recording" }),
      ]),
    ).toEqual({
      passed: 0,
      failed: 1,
      stopped: 0,
      pending: 1,
      cancelled: 1,
      setupFailed: 0,
      leftRecording: 1,
    });
  });

  it("labels a cell that left the recording apart from a failure", () => {
    const left = iteration("i1", "one", { result: "failed", status: "left_recording" });
    expect(cellResult([left, iteration("i2", "one")])).toBe("left_recording");
    expect(cellResult([left, iteration("i3", "one", { result: "failed" })])).toBe("failed");
  });

  it("splits legacy mixed-model runs and preserves an empty sibling column", () => {
    const current = run("one", { effectiveModelId: undefined });
    const first = iteration("i1", "one");
    const second = iteration("i2", "one", {
      testCaseSnapshot: { ...first.testCaseSnapshot!, model: "opus" },
    });
    const matrix = buildRunResultsMatrix({
      run: current,
      runs: [run("two", { status: "pending", namedHostId: "cursor" })],
      iterations: [first, second],
      hostNamesById: names,
    });
    expect(matrix.targets.map((target) => target.model)).toEqual([
      "sonnet",
      "opus",
      "sonnet",
    ]);
    expect(matrix.targets[2].iterations).toEqual([]);
  });

  it("splits two efforts of one model into two columns labelled by what differs", () => {
    const selection = (reasoningEffort: "low" | "high") => ({
      modelId: "sonnet",
      source: "hosted" as const,
      settings: { reasoningEffort },
      fallback: { provider: "none" as const, model: "none" as const },
    });
    const low = comparisonKey(selection("low"));
    const high = comparisonKey(selection("high"));
    // One fan-out arm per effort (run targetKey) ...
    const fanOut = buildRunResultsMatrix({
      run: run("r1", { targetKey: low }),
      runs: [run("r2", { targetKey: high })],
      iterations: [iteration("i1", "r1"), iteration("i2", "r2")],
      hostNamesById: names,
    });
    expect(fanOut.targets.map((target) => target.model)).toEqual([
      "sonnet · Low",
      "sonnet · High",
    ]);
    expect(fanOut.targets.map((target) => target.targetKey)).toEqual([
      low,
      high,
    ]);
    expect(fanOut.targets.every((target) => target.modelId === "sonnet")).toBe(
      true,
    );
    // ... and one case-model run holding both entries (iteration targetKey /
    // snapshot selection).
    const first = iteration("i1", "one", { targetKey: low });
    const second = iteration("i2", "one", {
      testCaseSnapshot: { ...first.testCaseSnapshot!, selection: selection("high") },
    });
    const caseModels = buildRunResultsMatrix({
      run: run("one", { effectiveModelId: undefined }),
      runs: [],
      iterations: [first, second],
      hostNamesById: names,
    });
    expect(caseModels.targets.map((target) => target.model)).toEqual([
      "sonnet · Low",
      "sonnet · High",
    ]);
  });

  it("keys and labels default runs exactly as before", () => {
    const matrix = buildRunResultsMatrix({
      run: run("one", { targetKey: "sonnet" }),
      runs: [run("two")],
      iterations: [iteration("i1", "one"), iteration("i2", "two")],
      hostNamesById: names,
    });
    expect(
      matrix.targets.map((target) => [target.targetKey, target.model]),
    ).toEqual([
      ["sonnet", "sonnet"],
      ["sonnet", "sonnet"],
    ]);
  });

  it("switches each case between results and metrics", async () => {
    const user = userEvent.setup();
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[
          iteration("one", "one"),
          iteration("two", "one", { result: "failed", tokensUsed: 1500 }),
        ]}
        hostNamesById={names}
      />,
    );
    const cell = within(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    expect(cell.getByText("1 failed")).toBeVisible();
    const bar = cell.getByRole("img", {
      name: "1 passed, 1 failed, 0 in progress, 0 cancelled",
    });
    expect(bar).toBeVisible();
    expect(
      [...bar.children].map((segment) => (segment as HTMLElement).style.width),
    ).toEqual(["50%", "50%"]);
    expect(cell.queryByText("50%")).toBeNull();
    expect(cell.getByLabelText("1 of 2 iterations passed")).toHaveTextContent(
      "1 of 2 passed",
    );
    expect(cell.getByText("1 failed")).toHaveAttribute("data-slot", "badge");
    expect(cell.queryByText("P50")).toBeNull();
    expect(screen.getByRole("radio", { name: "Results" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Metrics" }));
    expect(cell.queryByText("Failed", { exact: true })).toBeNull();
    expect(cell.queryByRole("img")).toBeNull();
    expect(cell.getByText("P50")).toBeVisible();
    expect(cell.getByText("P95")).toBeVisible();
    expect(cell.getByText("1k")).toBeVisible();
    expect(cell.queryByText("Cost")).toBeNull();
    expect(cell.getByText("Calls")).toBeVisible();
    expect(screen.getByRole("radio", { name: "Metrics" })).toBeChecked();
    expect(
      screen.getByRole("columnheader", { name: "Test case" }),
    ).toBeVisible();
    // One row, so the heading counts in the singular rather than "1 Test cases".
    const title = screen.getByRole("heading", { name: "1 Test case" });
    expect(title).toBeVisible();
    expect(
      title.compareDocumentPosition(screen.getByTestId("run-results-toolbar")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText("Run results")).toBeNull();
    expect(
      screen.queryByText(
        /Cases down the rows. Clients and models across the columns/,
      ),
    ).toBeNull();
    expect(screen.queryByLabelText(/loaded iterations/)).toBeNull();
    expect(screen.queryByTestId("result-count-bar")).toBeNull();
    const table = within(screen.getByRole("table"));
    expect(table.queryByText("1 passed")).toBeNull();
    expect(table.queryByText("1 failed")).toBeNull();
    expect(screen.queryByText("Failures first")).toBeNull();
    expect(
      screen.queryByText(/Showing recorded iterations from this run/),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    const toolbar = screen.getByTestId("run-results-toolbar");
    const search = within(toolbar).getByRole("textbox", {
      name: "Find a test case",
    });
    const status = within(toolbar).getByRole("combobox", {
      name: "Filter by status",
    });
    expect(search.compareDocumentPosition(status)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByRole("button", { name: "All cases" })).toBeNull();
    expect(screen.queryByRole("button", { name: "With failures" })).toBeNull();
    expect(screen.queryByRole("button", { name: "In progress" })).toBeNull();
  });

  it("fills the result bar for cancelled iterations and leaves running iterations on the track", () => {
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[
          iteration("pass", "one"),
          iteration("pending", "one", { status: "running", result: "pending" }),
          iteration("cancelled", "one", {
            status: "cancelled",
            result: "cancelled",
          }),
          iteration("timeout", "one", {
            status: "timed_out",
            result: "timed_out",
          }),
        ]}
        hostNamesById={names}
      />,
    );
    const cell = within(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    expect(cell.queryByText("25%")).toBeNull();
    expect(cell.getByText("Running")).toBeVisible();
    const bar = cell.getByRole("img", {
      name: "1 passed, 1 failed, 1 in progress, 1 cancelled",
    });
    expect(
      [...bar.children].map((segment) => (segment as HTMLElement).style.width),
    ).toEqual(["25%", "25%", "25%"]);
  });

  it("does not treat a whitespace-only search as an active filter", async () => {
    const user = userEvent.setup();
    render(
      <RunResultsMatrix
        run={run("one")}
        iterations={[
          iteration("pass", "one", {
            testCaseSnapshot: {
              title: "Checkout",
              model: "sonnet",
              provider: "anthropic",
              query: "Checkout",
              expectedToolCalls: [],
            },
          }),
        ]}
        hostNamesById={names}
      />,
    );
    await user.type(
      screen.getByRole("textbox", { name: "Find a test case" }),
      " ",
    );
    expect(
      screen.getByRole("button", {
        name: "Inspect Checkout on Claude · sonnet",
      }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("filters by the displayed cell result instead of any passing iteration", async () => {
    const user = userEvent.setup();
    render(
      <RunResultsMatrix
        run={run("one")}
        runs={[run("two", { namedHostId: "cursor", effectiveModelId: "gpt" })]}
        iterations={[
          iteration("mixed-pass", "one"),
          iteration("mixed-fail", "one", { result: "failed" }),
          iteration("other-fail", "two", { result: "failed" }),
          iteration("clean-pass", "one", {
            testCaseId: "clean",
            testCaseSnapshot: {
              ...iteration("base", "one").testCaseSnapshot!,
              title: "Clean case",
            },
          }),
        ]}
        hostNamesById={names}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Filter by status" }),
    );
    await user.click(screen.getByRole("option", { name: "Passed" }));
    expect(screen.queryByText("Refund order")).toBeNull();
    expect(screen.getByText("Clean case")).toBeVisible();
    expect(
      screen.queryByRole("complementary", { name: "Needs review" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("combobox", { name: "Filter by status" }),
    );
    await user.click(screen.getByRole("option", { name: "Failures" }));
    expect(
      screen.getByRole("rowheader", { name: "Refund order" }),
    ).toBeVisible();
    expect(
      within(
        screen.getByRole("complementary", { name: "Needs review" }),
      ).getAllByRole("button", { name: /Review Refund order/ }),
    ).toHaveLength(2);
    expect(screen.queryByText("Clean case")).toBeNull();
  });

  it("filters review shortcuts by each model's status within the same case", async () => {
    const user = userEvent.setup();
    const passed = iteration("sonnet-pass", "one");
    const failed = iteration("haiku-fail", "one", {
      result: "failed",
      testCaseSnapshot: {
        ...passed.testCaseSnapshot!,
        model: "haiku",
      },
    });
    render(
      <RunResultsMatrix
        run={run("one", { effectiveModelId: undefined })}
        iterations={[passed, failed]}
        hostNamesById={names}
      />,
    );

    const haikuShortcut = { name: "Review Refund order on Claude · haiku, iteration 1" };
    const statusFilter = screen.getByRole("combobox", {
      name: "Filter by status",
    });
    expect(screen.getByRole("button", haikuShortcut)).toBeVisible();

    await user.click(statusFilter);
    await user.click(screen.getByRole("option", { name: "Passed" }));
    expect(screen.getByRole("rowheader", { name: "Refund order" })).toBeVisible();
    expect(
      screen.queryByRole("complementary", { name: "Needs review" }),
    ).not.toBeInTheDocument();

    await user.click(statusFilter);
    await user.click(screen.getByRole("option", { name: "Failures" }));
    expect(screen.getByRole("button", haikuShortcut)).toBeVisible();
  });

  it("filters cases and opens the correct evidence when switching client/model in the drawer", async () => {
    const user = userEvent.setup();
    render(
      <RunResultsMatrix
        run={run("one")}
        suiteName="excalidraw"
        runs={[run("two", { namedHostId: "cursor", effectiveModelId: "gpt" })]}
        iterations={[
          iteration("pass", "one"),
          iteration("fail", "two", {
            result: "failed",
            error: "Missing reason argument",
          }),
        ]}
        hostNamesById={names}
      />,
    );
    expect(screen.getAllByRole("columnheader")).toHaveLength(3);
    const cursorHeader = within(
      screen.getByRole("columnheader", { name: /Cursor gpt/ }),
    );
    expect(cursorHeader.getByTitle("gpt")).toHaveAttribute(
      "data-slot",
      "badge",
    );
    expect(cursorHeader.getByText("gpt")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    await user.type(
      screen.getByRole("textbox", { name: "Find a test case" }),
      "not present",
    );
    expect(
      screen.getByText("No cases match these filters."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await user.click(
      screen.getByRole("combobox", { name: "Filter by status" }),
    );
    expect(screen.getByRole("option", { name: "Failures" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Passed" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Running" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Queued" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Failures" }));
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    );
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByRole("heading", { name: "Refund order" })).toBeVisible();
    expect(drawer.getByText("Test case averages")).toBeVisible();
    expect(drawer.getByText("Iterations")).toBeVisible();
    expect(drawer.getByText("Client / Model")).toBeVisible();
    await user.click(drawer.getByRole("button", { name: "Cursor · gpt" }));
    expect(drawer.getByText("Failed")).toBeVisible();
    await user.click(
      drawer.getByRole("button", { name: "Open iteration 1 details" }),
    );
    expect(
      drawer.getByRole("button", { name: "Back to test case iterations" }),
    ).toHaveTextContent("Refund order › excalidraw #3");
    expect(
      drawer.getByRole("heading", { name: "Iteration #1" }),
    ).toBeVisible();
    expect(drawer.getByText("Cursor", { exact: true })).toBeVisible();
    expect(drawer.getByText("Model", { exact: true })).toBeVisible();
    expect(drawer.getByText("gpt", { exact: true })).toBeVisible();
    expect(drawer.getByTestId("iteration-result-timestamp")).toHaveClass(
      "text-muted-foreground",
    );
    const details = drawer.getByTestId("iteration-result-details");
    expect(details).not.toHaveAttribute("open");
    expect(
      within(details).getByRole("button", { name: "Copy iteration ID" }),
    ).toBeInTheDocument();
    const summary = within(details).getByText("Details").closest("summary");
    expect(summary).not.toBeNull();
    expect(summary).toHaveAttribute("aria-label", "Iteration details");
    await user.click(summary!);
    expect(details).toHaveAttribute("open");
    expect(drawer.getByTestId("iteration-verdict-label")).toHaveTextContent("Failed");
    expect(drawer.getByRole("button", { name: "Scorecard" })).toBeVisible();
    expect(drawer.getByRole("tab", { name: "Evaluator results" })).toBeVisible();
    expect(drawer.getByRole("tab", { name: "User-value chain" })).toBeVisible();
  });

  it.each([
    ["passed", "Passed", { result: "passed", status: "completed" }],
    ["failed", "Failures", { result: "failed", status: "completed" }],
    ["running", "Running", { result: "pending", status: "running" }],
    [
      "queued",
      "Queued",
      { result: "pending", status: "pending", startedAt: undefined },
    ],
    ["cancelled", "Cancelled", { result: "cancelled", status: "cancelled" }],
  ] as const)(
    "clears %s only when no visible cell still matches",
    async (filter, label, overrides) => {
      const user = userEvent.setup();
      const onFilterChange = vi.fn();
      const props = {
        run: run("one", { status: "running" }),
        hostNamesById: names,
        onFilterChange,
      };
      const match = iteration("match", "one", overrides);
      const { rerender } = render(
        <RunResultsMatrix {...props} iterations={[match]} />,
      );
      await user.click(
        screen.getByRole("combobox", { name: "Filter by status" }),
      );
      await user.click(screen.getByRole("option", { name: label }));
      rerender(<RunResultsMatrix {...props} iterations={[{ ...match }]} />);
      expect(
        screen.getByRole("combobox", { name: "Filter by status" }),
      ).toHaveTextContent(label);
      expect(onFilterChange).toHaveBeenLastCalledWith({
        search: "",
        status: filter,
      });
      rerender(
        <RunResultsMatrix
          {...props}
          iterations={[
            iteration("changed", "one", {
              result: filter === "passed" ? "failed" : "passed",
            }),
          ]}
        />,
      );
      expect(
        screen.getByRole("combobox", { name: "Filter by status" }),
      ).toHaveTextContent("Status");
      expect(onFilterChange).toHaveBeenLastCalledWith({
        search: "",
        status: "__all__",
      });
      expect(
        screen.getByRole("button", {
          name: "Inspect Refund order on Claude · sonnet",
        }),
      ).toBeVisible();
    },
  );

  it("keeps Running while a run is live and hides it once every run is terminal", async () => {
    const user = userEvent.setup();
    const live = run("one", { status: "running" });
    const { rerender } = render(
      <RunResultsMatrix
        run={live}
        iterations={[
          iteration("pass", "one"),
          iteration("pending", "one", { status: "running", result: "pending" }),
        ]}
        hostNamesById={names}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Filter by status" }),
    );
    expect(screen.getByRole("option", { name: "Running" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Queued" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Running" }));
    expect(
      screen.getByRole("combobox", { name: "Filter by status" }),
    ).toHaveTextContent("Running");
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeVisible();
    rerender(
      <RunResultsMatrix
        run={run("one", { status: "completed" })}
        iterations={[
          iteration("pass", "one"),
          iteration("fail", "one", { result: "failed" }),
        ]}
        hostNamesById={names}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Filter by status" }),
    ).toHaveTextContent("Status");
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Inspect Refund order on Claude · sonnet",
      }),
    ).toBeVisible();
    await user.click(
      screen.getByRole("combobox", { name: "Filter by status" }),
    );
    expect(screen.queryByRole("option", { name: "Running" })).toBeNull();
    expect(screen.getByRole("option", { name: "Failures" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Passed" })).toBeNull();
  });

  it.each(["pending", "running", "grading"] as const)(
    "hides Running and Queued when no unfinished cases exist while status is %s",
    async (status) => {
      const user = userEvent.setup();
      render(
        <RunResultsMatrix
          run={run("one", { status })}
          iterations={[iteration("one", "one")]}
          hostNamesById={names}
        />,
      );
      await user.click(
        screen.getByRole("combobox", { name: "Filter by status" }),
      );
      expect(screen.queryByRole("option", { name: "Running" })).toBeNull();
      expect(screen.queryByRole("option", { name: "Queued" })).toBeNull();
    },
  );
});

describe("test-name navigation", () => {
  it.each(["sdk", "ui"] as const)(
    "opens the saved definition for %s cases instead of run details",
    async (source) => {
      const onEditCase = vi.fn();
      render(
        <RunResultsMatrix
          run={run("one", { source })}
          iterations={[iteration("only", "one")]}
          onEditCase={onEditCase}
        />,
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Open test case: Refund order" }),
      );
      expect(onEditCase).toHaveBeenCalledWith("refund");
      expect(screen.queryByRole("dialog")).toBeNull();
      await userEvent.click(
        screen.getByRole("button", { name: /Inspect Refund order on/ }),
      );
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(onEditCase).toHaveBeenCalledTimes(1);
    },
  );
});
