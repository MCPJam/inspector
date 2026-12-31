import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
// An open authoring draft renders the model picker, which reads shared app
// state this suite does not mount.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
vi.mock("@/hooks/use-suite-harness-targets", () => ({
  useSuiteHarnessTargets: () => [],
}));
import { renderWithProviders, screen, userEvent, waitFor } from "@/test";
import {
  EvalGeneratedDrafts,
  describeEvalDraftError,
} from "../eval-generated-drafts";
import {
  evalSuiteKey,
  registerEvalSuite,
  useEvalGeneration,
} from "@/lib/mcpjam-agent/eval-workspace";

vi.mock("../../evals/step-list-editor", () => ({ StepListEditor: () => null }));
const scope = { projectId: "project", suiteId: "suite", suiteName: "Suite" };
/** A draft an import authored, with document provenance and given issues. */
function draftWithAuthoring(
  id: string,
  authoring: { issues: Array<Record<string, unknown>> },
) {
  return {
    id,
    revision: "r1",
    authoring: {
      version: 1,
      draftId: id,
      revision: 0,
      source: { fileName: "cases.md" },
      additions: [],
      review: "required",
      case: {
        title: id,
        steps: [{ id: "p", kind: "prompt", prompt: "Find ticket" }],
        expectedOutput: "Found",
        isNegativeTest: false,
        runs: 1,
        models: [],
      },
      ...authoring,
    },
    input: {
      suiteId: "suite",
      title: id,
      query: "Find ticket",
      models: [],
      expectedToolCalls: [],
      runs: 1,
      isNegativeTest: false,
      expectedOutput: "Found",
      steps: [{ id: "p", kind: "prompt" as const, prompt: "Find ticket" }],
    },
  };
}
const key = evalSuiteKey(scope);
const save = vi.fn();
let cleanup: () => void;
beforeEach(() => {
  save.mockReset().mockResolvedValue("saved");
  cleanup = registerEvalSuite(scope, {
    read: () => ({}),
    generate: async () => {},
    save,
  });
  useEvalGeneration.setState({
    suites: {
      [key]: {
        status: "ready",
        drafts: ["First", "Second"].map((title) => ({
          id: title,
          revision: "r1",
          input: {
            suiteId: "suite",
            title,
            query: "Find ticket",
            models: [],
            expectedToolCalls: [],
            runs: 1,
            isNegativeTest: false,
            steps: [
              { id: "prompt", kind: "prompt" as const, prompt: "Find ticket" },
            ],
          },
        })),
      },
    },
  });
});
afterEach(() => {
  cleanup();
  useEvalGeneration.setState({ suites: {} });
});

it("adds all staged cases explicitly and clears the draft section after saving", async () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(screen.queryByText("Draft Test Cases Generated")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Review draft cases" }),
  ).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Add all to suite" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Generated case drafts" }),
    ).toBeNull(),
  );
});

it("lets a collapsed draft be added individually", async () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Add First to suite" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ title: "First" }),
  );
  expect(screen.getByText("Second")).toBeVisible();
});

it("retains failed drafts with visible errors and retries only those remaining", async () => {
  save.mockImplementation(async (input) => {
    if (input.title === "Second") throw new Error("Save failed. Try again.");
  });
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Add all to suite" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Save failed. Try again.",
  );
  expect(screen.queryByText("First")).toBeNull();
  save.mockResolvedValue("saved");
  await user.click(screen.getByRole("button", { name: "Add all to suite" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(useEvalGeneration.getState().suites[key].drafts).toHaveLength(0);
});

it("opts generated proposals into name validation and lets a refused draft be renamed", async () => {
  const message =
    'A test named "Second" already exists in this suite. Give this test a different name.';
  save.mockImplementation(async (input) => {
    if (input.title === "Second")
      throw new ConvexError({ code: "CONFLICT", field: "title", message });
    return "saved";
  });
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Add all to suite" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Second", requireUniqueTitle: true }),
  );
  expect(screen.queryByText("First")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Add Second to suite" }),
  ).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Review case" }));
  const title = screen.getByRole("textbox", { name: "Generated case title" });
  await user.clear(title);
  await user.type(title, "Renamed");
  await user.click(
    screen.getByRole("button", { name: "Add Renamed to suite" }),
  );
  await waitFor(() =>
    expect(useEvalGeneration.getState().suites[key].drafts).toHaveLength(0),
  );
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Renamed", requireUniqueTitle: true }),
  );
});

it("disables duplicate saves while requests are pending", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  save.mockReturnValue(pending);
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Add all to suite" }));
  expect(screen.getByRole("button", { name: "Adding cases…" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Add First to suite" }),
  ).toBeDisabled();
  finish();
  await waitFor(() =>
    expect(screen.queryByText("Draft Test Cases Generated")).toBeNull(),
  );
});

it("starts every draft collapsed and opens only the selected draft", async () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(screen.queryByLabelText("Generated case title")).toBeNull();
  expect(screen.queryByText(/waiting to be added/)).toBeNull();
  const buttons = screen.getAllByRole("button", { name: "Review case" });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]).toHaveAttribute("aria-expanded", "false");
  const user = userEvent.setup();
  await user.click(buttons[0]);
  expect(screen.getByLabelText("Generated case title")).toHaveValue("First");
  await user.click(screen.getByRole("button", { name: "Close editor" }));
  expect(screen.queryByLabelText("Generated case title")).toBeNull();
  await user.click(screen.getAllByRole("button", { name: "Review case" })[1]);
  expect(screen.getByLabelText("Generated case title")).toHaveValue("Second");
  expect(save).not.toHaveBeenCalled();
});

it("does not expose refinement chat outside Describe", () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(screen.queryByRole("button", { name: "Refine with chat" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("saves only the current Describe batch when other staged drafts exist", async () => {
  const ids = useEvalGeneration.getState().suites[evalSuiteKey(scope)].drafts;
  renderWithProviders(
    <EvalGeneratedDrafts
      {...scope}
      visibleDraftIds={new Set([ids[0].id])}
      saveVisibleOnly
      hideChat
    />,
  );
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Save all" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].title).toBe("First");
  await waitFor(() =>
    expect(
      screen.getByText("All tests in this batch are saved."),
    ).toBeVisible(),
  );
});

it("hides an empty draft section even when a previous generation failed", () => {
  useEvalGeneration.setState({
    suites: {
      [key]: {
        status: "error",
        drafts: [],
        error: "Re-authenticate with Monday to generate test cases.",
      },
    },
  });
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(
    screen.queryByRole("heading", { name: "Draft Test Cases Generated" }),
  ).toBeNull();
  expect(screen.queryByText(/0 drafts/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("saves shared case-body outcome edits without losing generated actions", async () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "Review case" })[0]);
  await user.type(
    screen.getByLabelText("Expected outcome"),
    "Ticket is displayed",
  );
  await user.click(screen.getByRole("button", { name: "Add First to suite" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedOutput: "Ticket is displayed",
        steps: [{ id: "prompt", kind: "prompt", prompt: "Find ticket" }],
      }),
    ),
  );
});

it("keeps retained drafts collapsed on return without losing them", async () => {
  const user = userEvent.setup();
  const view = renderWithProviders(
    <EvalGeneratedDrafts {...scope} defaultOpen={false} />,
  );
  expect(
    screen.getByRole("button", { name: "Review draft cases" }),
  ).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("article", { name: "Draft: First" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Review draft cases" }));
  expect(screen.getByRole("article", { name: "Draft: First" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Review draft cases" }));
  expect(screen.queryByRole("article", { name: "Draft: First" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Review draft cases" }));
  view.unmount();
  renderWithProviders(<EvalGeneratedDrafts {...scope} defaultOpen={false} />);
  expect(
    screen.getByRole("button", { name: "Review draft cases" }),
  ).toHaveAttribute("aria-expanded", "false");
  expect(useEvalGeneration.getState().suites[key].drafts).toHaveLength(2);
  expect(save).not.toHaveBeenCalled();
});

it("removes unwanted drafts without saving and persists the remaining drafts", async () => {
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(screen.queryByText("Draft", { exact: true })).toBeNull();
  expect(screen.queryByText(/steps · .* checks/)).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Remove First" }));
  expect(screen.queryByRole("article", { name: "Draft: First" })).toBeNull();
  expect(screen.getByRole("article", { name: "Draft: Second" })).toBeVisible();
  expect(
    useEvalGeneration.getState().suites[key].drafts.map((draft) => draft.id),
  ).toEqual(["Second"]);
  expect(
    JSON.parse(localStorage.getItem("mcpjam:eval-generated-drafts:v1")!)[
      key
    ].drafts.map((draft: { id: string }) => draft.id),
  ).toEqual(["Second"]);
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Remove Second" }));
  expect(
    screen.queryByRole("region", { name: "Generated case drafts" }),
  ).toBeNull();
});

it("prevents removing a draft while it is being saved", async () => {
  let finish!: () => void;
  save.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Add First to suite" }));
  expect(screen.getByRole("button", { name: "Remove First" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Remove Second" })).toBeEnabled();
  finish();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Remove First" })).toBeNull(),
  );
});

/**
 * The store keeps the wire message verbatim on purpose, so the shaping has to
 * happen at render — and this list OVERRIDES the Generate screen's own line the
 * moment a draft lands, which is exactly the reported screenshot.
 */
it("explains a model-limit refusal instead of echoing its raw body", () => {
  useEvalGeneration.setState((s) => ({
    suites: {
      [key]: {
        ...s.suites[key],
        status: "error",
        error:
          'Failed to generate test cases: {"ok":false,"code":"user_rate_limit","limitKind":"total","error":"Daily MCPJam model limit reached. Use BYOK or try again tomorrow.","isRetryable":true}',
      },
    },
  }));
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(/Out of MCPJam credits\./);
  expect(alert).not.toHaveTextContent("user_rate_limit");
});

it("turns a write conflict on a draft into a plain retry line", () => {
  useEvalGeneration.setState((s) => ({
    suites: {
      [key]: {
        ...s.suites[key],
        drafts: s.suites[key].drafts.map((draft, index) =>
          index === 0
            ? {
                ...draft,
                error:
                  '[Request ID: abc] Server Error\nUncaught Error: Documents read from or written to the "testSuites" table changed while this mutation was being run and on every subsequent retry. Another call to this mutation changed the document. {"code":"OptimisticConcurrencyControlFailure"}',
              }
            : draft,
        ),
      },
    },
  }));
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(
    "Another change to this suite landed first. Try adding it again.",
  );
  expect(alert).not.toHaveTextContent("OptimisticConcurrencyControlFailure");
});

it("leaves an ordinary draft error verbatim", () => {
  useEvalGeneration.setState((s) => ({
    suites: {
      [key]: {
        ...s.suites[key],
        drafts: s.suites[key].drafts.map((draft, index) =>
          index === 0 ? { ...draft, error: "Save failed. Try again." } : draft,
        ),
      },
    },
  }));
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Save failed. Try again.",
  );
});

/**
 * Every save reads and writes the SAME suite document, so firing them together
 * loses the optimistic-concurrency check and all but one fail. Serializing is
 * the fix, so the ordering is the thing worth pinning.
 */
it("adds drafts one at a time so they cannot collide on the suite", async () => {
  const order: string[] = [];
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  save.mockImplementation(async (input: { title: string }) => {
    order.push(`start:${input.title}`);
    if (input.title === "First") await first;
    order.push(`end:${input.title}`);
  });
  renderWithProviders(<EvalGeneratedDrafts {...scope} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Add all to suite" }));
  await waitFor(() => expect(order).toContain("start:First"));
  expect(order).not.toContain("start:Second");
  releaseFirst();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(order).toEqual([
    "start:First",
    "end:First",
    "start:Second",
    "end:Second",
  ]);
});

it("does not put the model's own contract or JSON parse errors on screen", () => {
  const zodError =
    '[{"code":"invalid_type","expected":"string","received":"undefined","path":["drafts",0,"additions",0,"id"],"message":"Required"}]';
  const parseError =
    "Unexpected non-whitespace character after JSON at position 1651 (line 60 column 1)";
  const truncatedError =
    "Unterminated string in JSON at position 412 (line 14 column 22)";
  // While the job is still running, say it is retrying.
  expect(describeEvalDraftError(zodError, { retrying: true })).toBe(
    "The model's reply did not match the case contract. Retrying.",
  );
  expect(describeEvalDraftError(parseError, { retrying: true })).toBe(
    "The model's reply did not match the case contract. Retrying.",
  );
  // Once the job has stopped, do not claim it is still retrying.
  expect(describeEvalDraftError(zodError)).toBe(
    "Couldn't generate valid cases from the model's reply. Try generating again.",
  );
  expect(describeEvalDraftError(parseError)).toBe(
    "Couldn't generate valid cases from the model's reply. Try generating again.",
  );
  expect(describeEvalDraftError(truncatedError)).toBe(
    "Couldn't generate valid cases from the model's reply. Try generating again.",
  );
  // Truncated Zod issue arrays (sliced at 2,000 chars by the backend) still
  // never leak raw JSON on screen.
  const truncatedZodError =
    '[{"code":"invalid_type","expected":"object","received":"null","path":["drafts",0,"case"],"message":"Invalid input: expected object, received null"},' +
    '{"code":"invalid_type","path":["drafts",1,"case"],"message":"' +
    "x".repeat(2000);
  expect(
    describeEvalDraftError(truncatedZodError, { retrying: true }),
  ).toBe("The model's reply did not match the case contract. Retrying.");
  expect(describeEvalDraftError(truncatedZodError)).toBe(
    "Couldn't generate valid cases from the model's reply. Try generating again.",
  );
  // Backend capture-failure refusals reach the user verbatim.
  const backendCaptureRefusal =
    "Couldn't list tools for Stripe MCP: HTTP 502 Bad Gateway. Check the server connection and try again.";
  expect(describeEvalDraftError(backendCaptureRefusal)).toBe(
    backendCaptureRefusal,
  );
  // Anything written for a person still reaches them verbatim.
  expect(describeEvalDraftError("You cannot import into this suite.")).toBe(
    "You cannot import into this suite.",
  );
});

it("counts what was written and what can be added, without calling it a failure", async () => {
  // Every case here WAS written. One of them needs a decision before it can
  // be added, which is not the same as the import breaking, so the numbers
  // carry it and the button says how many it will actually add.
  useEvalGeneration.setState({
    suites: {
      [evalSuiteKey(scope)]: {
        status: "ready",
        authoringSource: "import",
        drafts: [
          draftWithAuthoring("ready-1", { issues: [] }),
          draftWithAuthoring("blocked-1", {
            issues: [
              {
                code: "unknown_tool",
                blocking: true,
                message: "Tool place-order is missing or ambiguous.",
              },
            ],
          }),
        ],
      } as never,
    },
  });
  renderWithProviders(
    <EvalGeneratedDrafts
      projectId={scope.projectId}
      suiteId={scope.suiteId}
      suiteName="Suite"
    />,
  );
  // Drag-and-drop adds its own hidden status regions; find the counter by text.
  expect(screen.getByText("2 cases written · 1 ready to add")).toHaveAttribute(
    "role",
    "status",
  );
  expect(
    screen.getByRole("button", { name: "Add the 1 ready case" }),
  ).toBeEnabled();
  // The panel names the job it ran, not "drafts".
  expect(
    screen.getByRole("button", { name: /Review imported cases/ }),
  ).toBeVisible();
});
