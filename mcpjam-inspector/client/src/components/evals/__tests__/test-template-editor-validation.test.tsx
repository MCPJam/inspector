import type { ReactElement } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OUT_OF_CREDITS_MODEL_REASON } from "@/components/chat-v2/shared/available-models";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import {
  getStepsBlockReason,
  TestTemplateEditor,
} from "../test-template-editor";
import type { TestStep } from "@/shared/steps";
import type { ModelDefinition } from "@/shared/types";
import { MAX_SCRIPTED_WAIT_MS } from "@/shared/scripted-steps";

function renderWithProviders(ui: ReactElement) {
  return render(
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      {ui}
    </PreferencesStoreProvider>,
  );
}

const useMutationMock = vi.hoisted(() => vi.fn(() => vi.fn()));
const useQueryMock = vi.hoisted(() => vi.fn());
const useAuthMock = vi.hoisted(() => ({
  getAccessToken: vi.fn().mockResolvedValue("token"),
}));

const convexClientMock = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => useAuthMock,
}));

vi.mock("@/hooks/use-ai-provider-keys", () => ({
  useAiProviderKeys: () => ({
    getToken: vi.fn().mockResolvedValue("key"),
    hasToken: vi.fn().mockReturnValue(true),
  }),
}));

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn() },
}));

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: () => false,
}));

vi.mock("@/lib/PosthogUtils", () => ({
  detectEnvironment: () => "test",
  detectPlatform: () => "web",
}));

vi.mock("@/lib/apis/evals-api", () => ({
  listEvalTools: vi.fn().mockResolvedValue({ tools: [] }),
  runEvalTestCase: vi.fn(),
}));

// A case with a prompt renders its preview turn, which reads app state.
vi.mock("@/state/app-state-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/app-state-context")>()),
  useSharedAppState: () => ({
    activeProjectId: null,
    projects: {},
    servers: {},
  }),
}));

vi.mock("convex/react", () => ({
  useQueries: () => ({}),

  useMutation: (_name: unknown) => useMutationMock(),
  useQuery: (name: unknown, args: unknown) => useQueryMock(name, args),
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  // ONE client, not a fresh object per render. `useConvex()` returns a stable
  // client from context in the app, and any hook that lists it as an effect
  // dependency (capability probes do) re-fires forever against a mock that
  // does not — the failure lands as a heap OOM, not a React warning.
  useConvex: () => convexClientMock,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("../case-save-payload", async (original) => {
  const actual = await original<typeof import("../case-save-payload")>();
  return {
    ...actual,
    buildDraftTestCase: (
      ...args: Parameters<typeof actual.buildDraftTestCase>
    ) => ({
      ...actual.buildDraftTestCase(...args),
      query: "List workspaces",
      isNegativeTest: true,
      expectedOutput: "Lists the workspaces",
    }),
  };
});

describe("getStepsBlockReason", () => {
  it("returns guidance when a single step has no prompt", () => {
    expect(
      getStepsBlockReason([{ id: "1", kind: "prompt", prompt: "" }]),
    ).toBe("Enter a user prompt before run or save.");
  });

  it("returns null for a valid no-tool (negative) case with prompt", () => {
    expect(
      getStepsBlockReason([{ id: "1", kind: "prompt", prompt: "Hello" }]),
    ).toBeNull();
  });

  it("lists steps when multiple prompts are missing", () => {
    const steps: TestStep[] = [
      { id: "1", kind: "prompt", prompt: "a" },
      { id: "2", kind: "prompt", prompt: "" },
      { id: "3", kind: "prompt", prompt: "" },
    ];
    expect(getStepsBlockReason(steps)).toBe(
      "Enter a user prompt for step(s) 2, 3.",
    );
  });

  it("returns tool-fix message when an expected tool call is incomplete", () => {
    const steps: TestStep[] = [
      { id: "1", kind: "prompt", prompt: "Hi" },
      {
        id: "2",
        kind: "assert",
        assertion: { type: "toolCalledWith", toolName: "", args: { args: {} } },
      },
    ];
    expect(getStepsBlockReason(steps)).toBe(
      "Finish tool names and arguments, or remove incomplete expected tools.",
    );
  });
});

/**
 * The mutation rejects an incomplete widget step with a raw `ConvexError`
 * (CONVEX-1PD, CONVEX-1P2), so every gap the backend `assertValidSteps` checks
 * has to block Save/Run here first — including the placeholders the Add Step
 * picker seeds.
 */
describe("getStepsBlockReason: widget steps", () => {
  const withInteract = (
    action: unknown,
    toolName = "create_view",
  ): TestStep[] =>
    [
      { id: "1", kind: "prompt", prompt: "Draw a cat" },
      { id: "2", kind: "interact", toolName, action },
    ] as TestStep[];

  const withAssertion = (assertion: unknown): TestStep[] =>
    [
      { id: "1", kind: "prompt", prompt: "Draw a cat" },
      { id: "2", kind: "assert", assertion },
    ] as TestStep[];

  it("blocks a freshly added interact step on its empty view tool", () => {
    // Exactly what the Add Step picker seeds.
    expect(
      getStepsBlockReason(
        withInteract({ kind: "click", target: { testId: "" } }, ""),
      ),
    ).toBe("Pick a view (tool) for the click step.");
  });

  it("blocks a click whose target is the empty testId placeholder", () => {
    expect(
      getStepsBlockReason(
        withInteract({ kind: "click", target: { testId: "" } }),
      ),
    ).toBe("Pick an element target for the click step.");
  });

  it("blocks a click whose target has no reference point at all", () => {
    expect(
      getStepsBlockReason(withInteract({ kind: "click", target: {} })),
    ).toBe("Pick an element target for the click step.");
  });

  it("blocks a role locator with an empty ARIA role", () => {
    // A truthy `role` object satisfies the backend's "at least one of" check and
    // then fails its non-empty-role check, so it has to be caught here too.
    expect(
      getStepsBlockReason(
        withInteract({ kind: "click", target: { role: { role: "" } } }),
      ),
    ).toBe("Pick an element target for the click step.");
  });

  it("blocks a type step whose target is whitespace only", () => {
    expect(
      getStepsBlockReason(
        withInteract({ kind: "type", target: { css: "  " }, text: "hi" }),
      ),
    ).toBe("Pick an element target for the type step.");
  });

  it("blocks a key step with no key", () => {
    expect(getStepsBlockReason(withInteract({ kind: "key", key: "" }))).toBe(
      "Enter a key for the key step.",
    );
  });

  it("blocks a wait step whose ms field was cleared to 0", () => {
    expect(getStepsBlockReason(withInteract({ kind: "wait", ms: 0 }))).toBe(
      `Wait must be a whole number of milliseconds between 1 and ${MAX_SCRIPTED_WAIT_MS}.`,
    );
  });

  it("blocks a scroll step with a fractional amount", () => {
    expect(
      getStepsBlockReason(
        withInteract({ kind: "scroll", direction: "down", amount: 1.5 }),
      ),
    ).toBe("Scroll amount must be a whole number of 1 or more.");
  });

  it("passes a complete interact step", () => {
    expect(
      getStepsBlockReason(
        withInteract({
          kind: "click",
          target: { role: { role: "button", name: "Add to cart" } },
        }),
      ),
    ).toBeNull();
  });

  it("blocks a widget assertion on its empty element target", () => {
    expect(
      getStepsBlockReason(
        withAssertion({
          kind: "elementVisible",
          toolName: "create_view",
          target: { testId: "" },
        }),
      ),
    ).toBe("Pick an element target for the element visible assertion.");
  });

  it("blocks a widget assertion on its empty view tool", () => {
    expect(
      getStepsBlockReason(
        withAssertion({ kind: "textVisible", toolName: "", text: "Saved!" }),
      ),
    ).toBe("Pick a view (tool) for the text visible assertion.");
  });

  it("blocks widgetToolCalled with no called tool", () => {
    expect(
      getStepsBlockReason(
        withAssertion({
          kind: "widgetToolCalled",
          toolName: "create_view",
          calledToolName: "",
        }),
      ),
    ).toBe("Enter the tool name the view is expected to call.");
  });

  // `normalizeSteps` and the legacy `widgetChecks` bridge cast stored blobs to
  // the step types without checking leaf fields, and this runs in the editor's
  // render-time `useMemo` — a throw here blanks the pane instead of reporting
  // the gap.
  it("blocks an interact step with no action instead of throwing", () => {
    for (const action of [undefined, null]) {
      expect(getStepsBlockReason(withInteract(action))).toBe(
        "Pick an action for the interact step.",
      );
    }
  });

  it("blocks an interact step whose action kind is unknown", () => {
    expect(getStepsBlockReason(withInteract({ kind: "teleport" }))).toBe(
      "Pick an action for the interact step.",
    );
  });

  it("blocks a locator whose role bundle is malformed", () => {
    for (const role of [null, {}]) {
      expect(
        getStepsBlockReason(withInteract({ kind: "click", target: { role } })),
      ).toBe("Pick an element target for the click step.");
    }
  });

  it("blocks a widget assertion whose kind is unknown", () => {
    expect(
      getStepsBlockReason(
        withAssertion({ kind: "teleported", toolName: "create_view" }),
      ),
    ).toBe("Pick a type for the widget assertion.");
  });

  it("names the turn when the case has more than one", () => {
    const steps = [
      { id: "1", kind: "prompt", prompt: "Draw a cat" },
      { id: "2", kind: "prompt", prompt: "Now save it" },
      {
        id: "3",
        kind: "interact",
        toolName: "create_view",
        action: { kind: "click", target: { testId: "" } },
      },
    ] as TestStep[];
    expect(getStepsBlockReason(steps)).toBe(
      "Pick an element target for the click step. (turn 2)",
    );
  });
});

describe("TestTemplateEditor prompt validation UI", () => {
  const baseIteration = {
    _id: "iter-1",
    testCaseId: "case-1",
    createdBy: "u1",
    createdAt: Date.now() - 10_000,
    updatedAt: Date.now() - 1_000,
    iterationNumber: 1,
    status: "completed",
    result: "passed",
    resultSource: "reported",
    actualToolCalls: [],
    tokensUsed: 10,
    testCaseSnapshot: {
      title: "T",
      query: "",
      provider: "openai",
      model: "gpt-4",
      expectedToolCalls: [],
    },
    suiteRunId: "run-1",
  };

  const caseDoc = {
    _id: "case-1",
    testSuiteId: "suite-1",
    title: "T",
    query: "",
    models: [{ provider: "openai", model: "gpt-4" }],
    runs: 1,
    expectedToolCalls: [],
    runsConfig: [],
    advancedConfig: {},
    isNegativeTest: true,
    lastMessageRun: baseIteration._id,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useMutationMock.mockReturnValue(vi.fn());
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [caseDoc];
      }
      if (name === "testSuites:getTestSuite") {
        return {
          _id: "suite-1",
          environment: { servers: ["srv"] },
        };
      }
      if (
        name === "testSuites:getTestIteration" &&
        typeof args === "object" &&
        args !== null &&
        (args as { iterationId?: string }).iterationId === baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });
  });

  it("shows the converter's mapping note READ-ONLY, in claim wording", async () => {
    const claim = {
      status: "exact" as const,
      sourceCaseKey: "upstream/refunds/duplicate-charge",
      note: "1:1 with the upstream single-turn assertion form.",
    };
    useQueryMock.mockImplementation((name: string) => {
      if (name === "testSuites:listTestCases") {
        return [{ ...caseDoc, import: claim }];
      }
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      return undefined;
    });

    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          { provider: "openai", model: "gpt-4", label: "GPT-4" } as any,
        ]}
        suiteIterations={[]}
      />,
    );

    const details = await screen.findByTestId("import-claim-details");
    expect(details).toHaveTextContent("claimed exact");
    expect(details).toHaveTextContent(
      "1:1 with the upstream single-turn assertion form.",
    );
    expect(details).toHaveTextContent("upstream/refunds/duplicate-charge");
    // Never "verified" or "accepted": the converter claimed this, MCPJam did
    // not check it.
    expect(details).toHaveTextContent(/has not verified/i);
    // READ-ONLY. Making the note editable here would let somebody rewrite the
    // justification for a claim without changing the claim, which is the one
    // edit that makes the record actively misleading.
    expect(details.querySelector("input")).toBeNull();
    expect(details.querySelector("textarea")).toBeNull();
  });

  it("shows nothing for a natively authored case", async () => {
    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          { provider: "openai", model: "gpt-4", label: "GPT-4" } as any,
        ]}
        suiteIterations={[baseIteration]}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByPlaceholderText("Enter the user prompt…"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId("import-claim-details")).toBeNull();
  });

  it("marks empty user prompt and disables Run", async () => {
    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            provider: "openai",
            model: "gpt-4",
            label: "GPT-4",
          } as any,
        ]}
        suiteIterations={[baseIteration]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByPlaceholderText("Enter the user prompt…"),
      ).toBeInTheDocument();
    });

    const promptInput = screen.getByPlaceholderText("Enter the user prompt…");
    expect(promptInput).toHaveAttribute("aria-invalid", "true");

    const runButton = screen.getByRole("button", { name: /Quick Run/ });
    expect(runButton).toBeDisabled();
  });

  it("turns Quick Run off, with the reset text, when its only model is out of credits", async () => {
    const hosted = "anthropic/claude-haiku-4.5";
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (name === "testSuites:listTestCases") {
        return [
          {
            ...caseDoc,
            query: "List my projects",
            models: [{ provider: "anthropic", model: hosted }],
            // No last run: this test is about the Run control, not a trace.
            lastMessageRun: undefined,
          },
        ];
      }
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      if (
        name === "testSuites:getTestIteration" &&
        (args as { iterationId?: string } | null)?.iterationId ===
          baseIteration._id
      ) {
        return baseIteration;
      }
      return undefined;
    });
    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={[
          {
            id: hosted,
            name: "Claude Haiku 4.5",
            provider: "anthropic",
            disabled: true,
            disabledReason: OUT_OF_CREDITS_MODEL_REASON,
            disabledReasonCode: "out_of_credits",
          } as any,
        ]}
        outOfCreditsReason="Out of MCPJam credits · resets in 3h"
        suiteIterations={[]}
      />,
    );

    const runButton = await screen.findByRole("button", { name: /Quick Run/ });
    await waitFor(() => expect(runButton).toBeDisabled());
    await userEvent.setup().hover(runButton.parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Out of MCPJam credits · resets in 3h",
    );
  });

  it("keeps Quick Run on for a case saved on an organization key that shares the hosted model's id", async () => {
    const canonical = "openai/gpt-5";
    useQueryMock.mockImplementation((name: string) => {
      if (name === "testSuites:listTestCases") {
        return [
          {
            ...caseDoc,
            query: "List my projects",
            models: [
              {
                provider: "openai",
                model: canonical,
                selection: {
                  modelId: canonical,
                  source: "org",
                  connectionRef: { kind: "orgProvider", id: "org-openai" },
                  nativeModelId: "gpt-5",
                },
              },
            ],
            lastMessageRun: undefined,
          },
        ];
      }
      if (name === "testSuites:getTestSuite") {
        return { _id: "suite-1", environment: { servers: ["srv"] } };
      }
      return undefined;
    });
    // Both rows: the saved entry reads back as the locked hosted row's value.
    const availableModels: ModelDefinition[] = [
      {
        id: canonical,
        name: "GPT-5",
        provider: "openai",
        hosted: true,
        disabled: true,
        disabledReason: OUT_OF_CREDITS_MODEL_REASON,
        disabledReasonCode: "out_of_credits",
      },
      {
        id: "gpt-5",
        name: "GPT-5 (organization)",
        provider: "openai",
        hosted: false,
        orgProvider: { providerKey: "openai", id: "org-openai" },
      },
    ];
    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="case-1"
        connectedServerNames={new Set(["srv"])}
        projectId={null}
        availableModels={availableModels}
        outOfCreditsReason="Not enough MCPJam credits · a model call needs at least 25"
        suiteIterations={[]}
      />,
    );

    const runButton = await screen.findByRole("button", { name: /Quick Run/ });
    await waitFor(() => expect(runButton).toBeEnabled());
  });
});

describe("draft test name conflicts", () => {
  it("keeps a rejected draft editable and saves after renaming without an unhandled rejection", async () => {
    vi.clearAllMocks();
    const message =
      'A test named "Existing test" already exists in this suite. Give this test a different name.';
    const create = vi.fn().mockRejectedValue(
      Object.assign(new Error("Server Error"), {
        data: { code: "CONFLICT", field: "title", message },
      }),
    );
    useMutationMock.mockReturnValue(create);
    const cases: never[] = [];
    const suite = { _id: "suite-1", environment: { servers: [] } };
    useQueryMock.mockImplementation((name: string) => {
      if (name === "testSuites:listTestCases") return cases;
      if (name === "testSuites:getTestSuite") return suite;
      return undefined;
    });
    const saved = vi.fn();
    const run = vi.fn();
    renderWithProviders(
      <TestTemplateEditor
        suiteId="suite-1"
        selectedTestCaseId="draft:prompt"
        connectedServerNames={new Set()}
        projectId={null}
        suiteIterations={[]}
        availableModels={[]}
        onDraftSaved={saved}
        onRunCase={run}
      />,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Untitled test case" }),
    );
    const initialTitle = screen.getByDisplayValue("Untitled test case");
    await user.clear(initialTitle);
    await user.type(initialTitle, "Existing test");
    await user.keyboard("{Enter}");
    const save = await screen.findByRole("button", { name: /^Save$/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ requireUniqueTitle: true }),
    );
    expect(saved).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Existing test" }));
    const title = screen.getByDisplayValue("Existing test");
    await user.clear(title);
    await user.type(title, "A different name");
    await user.keyboard("{Enter}");
    create.mockResolvedValue("created-case");
    await user.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledWith("created-case"));
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "A different name" }),
    );
  });
});
