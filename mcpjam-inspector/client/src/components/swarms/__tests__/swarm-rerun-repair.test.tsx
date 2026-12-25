import type { ModelDefinition } from "@/shared/types";
import { ComposerResolveError } from "@/components/environment-composer/resolve-stacks";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canShareRerunReplacement,
  mergeJudgeModelPick,
  SwarmRerunRepairDialog,
  useSwarmRerunRepair,
  type RerunGoal,
} from "../swarm-rerun-repair";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  resolve: vi.fn(),
  models: new Array<ModelDefinition>(),
  requireOrgKeys: true,
  onManageOrgProviders: undefined as (() => void) | undefined,
}));

vi.mock("convex/react", () => ({ useConvex: () => mocks }));
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: ({ provider }: { provider: string }) => (
    <span aria-hidden="true">{provider}</span>
  ),
}));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (
    selector: (state: { themeMode: "light" | "dark" }) => unknown,
  ) => selector({ themeMode: "light" }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [],
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({
    availableModels: mocks.models,
    modelSelectionsSupported: true,
    requireOrgKeys: mocks.requireOrgKeys,
    onManageOrgProviders: mocks.onManageOrgProviders,
    onAddProvider: null,
  }),
}));
vi.mock("@/components/environment-composer/use-composer-resolver", () => ({
  useComposerResolver: () => mocks.resolve,
}));
vi.mock("@/components/environment-composer/environment-composer", () => ({
  SWARM_COMPOSER_SLOTS: [],
  EnvironmentComposer: ({
    value,
    onChange,
  }: {
    value: object;
    onChange: (next: object) => void;
  }) => (
    <button onClick={() => onChange({ ...value, customized: true })}>
      Choose organization target
    </button>
  ),
}));

const orgModelA: ModelDefinition = {
  id: "gpt-4o",
  name: "Connection A",
  provider: "openai",
  hosted: false,
  judgeEligible: true,
  orgProvider: { providerKey: "openai", id: "connection-a" },
};

const orgModelB: ModelDefinition = {
  id: "gpt-4o-mini",
  name: "Connection B",
  provider: "openai",
  hosted: false,
  judgeEligible: true,
  orgProvider: { providerKey: "openai", id: "connection-b" },
};

const goal: RerunGoal = {
  runId: "run-old",
  journeyRefId: "journey-old",
  name: "Legacy swarm",
  updatedAt: 1,
  hostIds: ["host-old"],
  config: {},
  problems: [
    {
      dependency: "target",
      label: "Hosted Haiku",
      reason: "Choose an organization model.",
    },
  ],
};

/** A goal of `swarmRuns:planSwarmLaunch`, as Run again would launch it. */
function planned(overrides: Record<string, unknown> = {}) {
  return {
    goalId: "journey-old",
    originalGoalId: "journey-old",
    sourceRunId: "run-old",
    name: "Legacy swarm",
    updatedAt: 1,
    hostIds: ["host-old"],
    environmentIds: [],
    config: {},
    sessionsPerTarget: 1,
    targetCount: 1,
    sessionCount: 1,
    modelProblems: goal.problems,
    ...overrides,
  };
}

const plan = (...goals: ReturnType<typeof planned>[]) => ({
  swarmId: null,
  sourceSwarmRunId: "sr_1",
  goals,
  problems: [],
  sessionTotal: goals.length,
});

const RERUN = { swarmRunId: "sr_1", journeyRefIds: ["journey-old"] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.models = [];
  mocks.requireOrgKeys = true;
  mocks.onManageOrgProviders = undefined;
  mocks.query.mockResolvedValue(plan(planned()));
  mocks.resolve.mockResolvedValue({ environmentIds: ["env-org"], skipped: [] });
});

it("checks every goal before allowing any launch and cancels without saving", async () => {
  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  let prepared: Promise<string[] | null>;
  await act(async () => {
    prepared = result.current.prepare(RERUN);
  });
  // The plan Run again launches, so the dialog checks exactly what launches.
  expect(mocks.query).toHaveBeenCalledWith(expect.anything(), {
    projectId: "project",
    source: { kind: "swarmRun", swarmRunId: "sr_1" },
  });
  render(result.current.dialog);
  expect(screen.getByText("Hosted Haiku")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByText("Cancel")));
  expect(await prepared!).toBeNull();
  expect(mocks.mutation).not.toHaveBeenCalled();
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("saves only an explicit pick and rechecks the persisted configuration", async () => {
  mocks.query
    .mockResolvedValueOnce(plan(planned()))
    .mockResolvedValueOnce(
      plan(planned({ goalId: "journey-repaired", modelProblems: [] })),
    );
  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  let prepared: Promise<string[] | null>;
  await act(async () => {
    prepared = result.current.prepare(RERUN);
  });
  render(result.current.dialog);
  expect(
    screen.getByRole("button", { name: "Save replacements" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByText("Choose organization target"));
  fireEvent.click(screen.getByRole("button", { name: "Save replacements" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith(expect.anything(), {
      runId: "run-old",
      journeyRefId: "journey-old",
      updatedAt: 1,
      environmentIds: ["env-org"],
    }),
  );
  expect(await prepared!).toEqual(["journey-repaired"]);
});

it("leaves already qualifying swarms on the normal launch path", async () => {
  mocks.query.mockResolvedValue(plan(planned({ modelProblems: [] })));
  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  expect(await result.current.prepare(RERUN)).toEqual(["journey-old"]);
  expect(mocks.mutation).not.toHaveBeenCalled();
  expect(result.current.dialog).toBeNull();
});

it("leaves a blocked goal that never got a run to the launch, which refuses it", async () => {
  // A replacement is saved against the goal's run, and this goal has none.
  mocks.query.mockResolvedValue(plan(planned({ sourceRunId: null })));
  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  expect(await result.current.prepare(RERUN)).toEqual(["journey-old"]);
  expect(result.current.dialog).toBeNull();
});

it("plans nothing for a swarm run from before swarm run ids", async () => {
  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  expect(
    await result.current.prepare({
      swarmRunId: null,
      journeyRefIds: ["journey-a", "journey-b"],
    }),
  ).toEqual(["journey-a", "journey-b"]);
  expect(mocks.query).not.toHaveBeenCalled();
});

it("keeps the repair open after a rejected save", async () => {
  mocks.mutation.mockRejectedValue(
    Object.assign(new Error("ConvexError"), {
      data: { message: "This connection is no longer available." },
    }),
  );
  const onDone = vi.fn();
  render(
    <SwarmRerunRepairDialog projectId="project" goal={goal} onDone={onDone} />,
  );
  fireEvent.click(screen.getByText("Choose organization target"));
  fireEvent.click(screen.getByRole("button", { name: "Save replacements" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This connection is no longer available.",
  );
  expect(onDone).not.toHaveBeenCalled();
});

it("lets the user pick the sole allowed simulated user model using the real ModelSelector", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  mocks.mutation.mockResolvedValue("repaired");
  const onDone = vi.fn();
  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={{
        ...goal,
        problems: [
          {
            dependency: "persona",
            label: "Simulated user",
            reason: "Choose an organization model.",
          },
        ],
      }}
      onDone={onDone}
    />,
  );
  const saveButton = screen.getByRole("button", { name: "Save replacements" });
  expect(saveButton).toBeDisabled();
  expect(screen.getByTestId("swarm-rerun-persona-model-trigger")).toHaveTextContent(
    "Choose a simulated user model",
  );

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByText("Connection A"));

  expect(saveButton).toBeEnabled();
  await user.click(saveButton);
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        personaSelection: expect.objectContaining({
          modelId: "openai/gpt-4o",
          connectionRef: { kind: "orgProvider", id: "connection-a" },
        }),
      }),
    ),
  );
  expect(onDone).toHaveBeenCalledWith(true);
});

it("lets the user pick the first of two allowed simulated user models using the real ModelSelector", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA, orgModelB];
  mocks.mutation.mockResolvedValue("repaired");
  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={{
        ...goal,
        problems: [
          {
            dependency: "persona",
            label: "Simulated user",
            reason: "Choose an organization model.",
          },
        ],
      }}
      onDone={vi.fn()}
    />,
  );
  const saveButton = screen.getByRole("button", { name: "Save replacements" });
  expect(saveButton).toBeDisabled();

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByText("Connection A"));

  expect(saveButton).toBeEnabled();
  await user.click(saveButton);
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        personaSelection: expect.objectContaining({
          modelId: "openai/gpt-4o",
          connectionRef: { kind: "orgProvider", id: "connection-a" },
        }),
      }),
    ),
  );
});

it("keeps Save disabled when only the judge is blocked until a replacement judge is picked", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  mocks.mutation.mockResolvedValue("repaired");
  const onDone = vi.fn();
  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={{
        ...goal,
        judgeConfig: {
          goalCompletion: {
            judgeModel: "anthropic/claude-haiku-4.5",
            threshold: 0.8,
            role: "required",
          },
          rubricChecks: { enabled: true },
        },
        problems: [
          {
            dependency: "judge",
            label: "The judge",
            reason: "Choose a judge model from an organization provider.",
          },
        ],
      }}
      onDone={onDone}
    />,
  );
  const saveButton = screen.getByRole("button", { name: "Save replacements" });
  expect(saveButton).toBeDisabled();

  await user.click(screen.getByTestId("new-swarm-judge-model-trigger"));
  await user.click(await screen.findByText("Connection A"));

  expect(saveButton).toBeEnabled();
  await user.click(saveButton);
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        judgeConfig: expect.objectContaining({
          rubricChecks: { enabled: true },
          goalCompletion: expect.objectContaining({
            judgeModel: "openai/gpt-4o",
            threshold: 0.8,
            role: "required",
            judgeSelection: expect.objectContaining({
              connectionRef: { kind: "orgProvider", id: "connection-a" },
            }),
          }),
        }),
      }),
    ),
  );
  expect(onDone).toHaveBeenCalledWith(true);
});

it("bulk applies only the picked models across goals, preserves per-goal judge settings, and continues after a partial failure", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  const problems = [
    {
      dependency: "persona",
      label: "Simulated user",
      reason: "Choose an organization model.",
    },
    {
      dependency: "judge",
      label: "The judge",
      reason: "Choose a judge model.",
    },
  ];
  const goal1 = planned({
    goalId: "journey-1",
    originalGoalId: "journey-1",
    sourceRunId: "run-1",
    name: "Goal 1",
    updatedAt: 10,
    judgeConfig: {
      goalCompletion: { threshold: 0.7, role: "required", autoRun: false },
      rubricChecks: { enabled: true },
    },
    modelProblems: problems,
  });
  const goal2 = planned({
    goalId: "journey-2",
    originalGoalId: "journey-2",
    sourceRunId: "run-2",
    name: "Goal 2",
    updatedAt: 20,
    judgeConfig: {
      goalCompletion: { threshold: 0.9, role: "advisory", autoRun: true },
      customJudges: { enabled: true },
    },
    modelProblems: problems,
  });
  const goal3 = planned({
    goalId: "journey-3",
    originalGoalId: "journey-3",
    sourceRunId: "run-3",
    name: "Goal 3",
    updatedAt: 30,
    judgeConfig: {
      goalCompletion: { threshold: 0.6 },
    },
    modelProblems: problems,
  });

  mocks.query
    .mockResolvedValueOnce(plan(goal1, goal2, goal3))
    .mockResolvedValueOnce(
      plan(
        { ...goal1, goalId: "journey-1-repaired", modelProblems: [] },
        goal2,
        { ...goal3, goalId: "journey-3-repaired", modelProblems: [] },
      ),
    )
    .mockResolvedValueOnce(
      plan(
        { ...goal1, goalId: "journey-1-repaired", modelProblems: [] },
        { ...goal2, goalId: "journey-2-repaired", modelProblems: [] },
        { ...goal3, goalId: "journey-3-repaired", modelProblems: [] },
      ),
    );

  mocks.mutation
    .mockResolvedValueOnce("journey-1-repaired")
    .mockRejectedValueOnce({ data: { message: "Goal 2 setup changed." } })
    .mockResolvedValueOnce("journey-3-repaired")
    .mockResolvedValueOnce("journey-2-repaired");

  const { result } = renderHook(() => useSwarmRerunRepair("project"));
  let prepared: Promise<string[] | null>;
  await act(async () => {
    prepared = result.current.prepare({
      swarmRunId: "sr_1",
      journeyRefIds: ["journey-1", "journey-2", "journey-3"],
    });
  });

  const view = render(result.current.dialog);
  expect(screen.getByText("Goal 1 of 3")).toBeTruthy();
  const checkbox = screen.getByRole("checkbox", {
    name: "Apply these choices to all 3 goals with the same blocked models",
  });
  expect(checkbox).not.toBeChecked();

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(screen.getByTestId("new-swarm-judge-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(checkbox);
  expect(checkbox).toBeChecked();

  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  // Goal 1 and Goal 3 saved with their own judge settings preserved; Goal 2 failed.
  await waitFor(() => expect(mocks.mutation).toHaveBeenCalledTimes(3));
  expect(mocks.mutation).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    expect.objectContaining({
      runId: "run-1",
      journeyRefId: "journey-1",
      judgeConfig: expect.objectContaining({
        rubricChecks: { enabled: true },
        goalCompletion: expect.objectContaining({
          threshold: 0.7,
          role: "required",
          autoRun: false,
          judgeModel: "openai/gpt-4o",
        }),
      }),
    }),
  );
  expect(mocks.mutation).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    expect.objectContaining({
      runId: "run-2",
      journeyRefId: "journey-2",
      judgeConfig: expect.objectContaining({
        customJudges: { enabled: true },
        goalCompletion: expect.objectContaining({
          threshold: 0.9,
          role: "advisory",
          autoRun: true,
          judgeModel: "openai/gpt-4o",
        }),
      }),
    }),
  );
  expect(mocks.mutation).toHaveBeenNthCalledWith(
    3,
    expect.anything(),
    expect.objectContaining({
      runId: "run-3",
      journeyRefId: "journey-3",
      judgeConfig: expect.objectContaining({
        goalCompletion: expect.objectContaining({
          threshold: 0.6,
          judgeModel: "openai/gpt-4o",
        }),
      }),
    }),
  );

  // Dialog advances to remaining Goal 2 with accurate progress ("Goal 3 of 3") and failure alert.
  await waitFor(() => expect(result.current.dialog).not.toBeNull());
  view.rerender(result.current.dialog);
  expect(screen.getByText("Goal 2")).toBeTruthy();
  expect(screen.getByText("Goal 3 of 3")).toBeTruthy();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Saved 2 goals. Couldn't save Goal 2. Try saving it again. Goal 2 setup changed.",
  );
  expect(
    screen.queryByRole("checkbox", { name: /Apply these choices/i }),
  ).toBeNull();

  // User completes Goal 2 and the rerun proceeds with all 3 repaired goals.
  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(screen.getByTestId("new-swarm-judge-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  expect(await prepared!).toEqual([
    "journey-1-repaired",
    "journey-2-repaired",
    "journey-3-repaired",
  ]);
});

it("shows each failed goal with its own reason when multiple bulk saves fail", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  const onDone = vi.fn();
  const makeGoal = (index: number): RerunGoal => ({
    ...goal,
    runId: `run-${index}`,
    journeyRefId: `journey-${index}`,
    name: `Goal ${index}`,
    updatedAt: index,
    problems: [
      {
        dependency: "persona",
        label: "Simulated user",
        reason: "Choose an organization model.",
      },
    ],
  });
  const goals = [makeGoal(1), makeGoal(2), makeGoal(3)];

  mocks.mutation.mockImplementation((_ref, args: { journeyRefId: string }) => {
    if (args.journeyRefId === "journey-2") {
      return Promise.reject(
        Object.assign(new Error("ConvexError"), {
          data: { message: "Goal 2 setup changed." },
        }),
      );
    }
    if (args.journeyRefId === "journey-3") {
      return Promise.reject(
        Object.assign(new Error("ConvexError"), {
          data: { message: "Goal 3 connection was removed." },
        }),
      );
    }
    return Promise.resolve({ journeyRefId: `${args.journeyRefId}-repaired` });
  });

  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={goals[0]}
      matchingGoals={goals}
      progress={{ current: 1, total: 3 }}
      onDone={onDone}
    />,
  );

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(
    screen.getByRole("checkbox", {
      name: "Apply these choices to all 3 goals with the same blocked models",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  await waitFor(() =>
    expect(onDone).toHaveBeenCalledWith(
      true,
      "Saved 1 goal. Couldn't save 2 goals. Try saving them again. Goal 2: Goal 2 setup changed. Goal 3: Goal 3 connection was removed.",
    ),
  );
});

it("falls back to generic text instead of raw error.message when an error has no data", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  const onDone = vi.fn();
  mocks.mutation.mockRejectedValueOnce(new Error("ECONNRESET: socket hang up"));

  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={{
        ...goal,
        problems: [
          {
            dependency: "persona",
            label: "Simulated user",
            reason: "Choose an organization model.",
          },
        ],
      }}
      onDone={onDone}
    />,
  );

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Couldn't save replacements. Try again.");
  expect(alert.textContent).not.toContain("ECONNRESET");
  expect(onDone).not.toHaveBeenCalled();
});

it("keeps ComposerResolveError recovery guidance when target resolution fails", async () => {
  const onDone = vi.fn();
  mocks.resolve.mockRejectedValueOnce(
    new ComposerResolveError(
      "NO_SERVER_GROUP",
      "Pick a server or group before continuing.",
    ),
  );

  render(
    <SwarmRerunRepairDialog projectId="project" goal={goal} onDone={onDone} />,
  );

  fireEvent.click(screen.getByText("Choose organization target"));
  fireEvent.click(screen.getByRole("button", { name: "Save replacements" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Pick a server or group before continuing.",
  );
  expect(onDone).not.toHaveBeenCalled();
});

it("uses generic text for a failed goal without backend data alongside one with a backend reason", async () => {
  const user = userEvent.setup();
  mocks.models = [orgModelA];
  const onDone = vi.fn();
  const makeGoal = (index: number): RerunGoal => ({
    ...goal,
    runId: `run-${index}`,
    journeyRefId: `journey-${index}`,
    name: `Goal ${index}`,
    updatedAt: index,
    problems: [
      {
        dependency: "persona",
        label: "Simulated user",
        reason: "Choose an organization model.",
      },
    ],
  });
  const goals = [makeGoal(1), makeGoal(2), makeGoal(3)];

  mocks.mutation.mockImplementation((_ref, args: { journeyRefId: string }) => {
    if (args.journeyRefId === "journey-2") {
      return Promise.reject(
        Object.assign(new Error("ConvexError"), {
          data: { message: "Goal 2 setup changed." },
        }),
      );
    }
    if (args.journeyRefId === "journey-3") {
      return Promise.reject(new Error("TypeError: raw transport failure"));
    }
    return Promise.resolve({ journeyRefId: `${args.journeyRefId}-repaired` });
  });

  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={goals[0]}
      matchingGoals={goals}
      progress={{ current: 1, total: 3 }}
      onDone={onDone}
    />,
  );

  await user.click(screen.getByTestId("swarm-rerun-persona-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /Connection A/ }));
  await user.click(
    screen.getByRole("checkbox", {
      name: "Apply these choices to all 3 goals with the same blocked models",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  await waitFor(() =>
    expect(onDone).toHaveBeenCalledWith(
      true,
      "Saved 1 goal. Couldn't save 2 goals. Try saving them again. Goal 2: Goal 2 setup changed. Goal 3: Couldn't save replacements. Try again.",
    ),
  );
  expect(onDone.mock.calls[0][1]).not.toContain("TypeError");
});

it("shows admin and non-admin empty states when no organization models are allowed", async () => {
  const user = userEvent.setup();
  const openProviders = vi.fn();
  mocks.models = [];
  mocks.onManageOrgProviders = openProviders;

  const blockedPersonaGoal: RerunGoal = {
    ...goal,
    problems: [
      {
        dependency: "persona",
        label: "Simulated user",
        reason: "Choose an organization model.",
      },
    ],
  };

  const view = render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={blockedPersonaGoal}
      onDone={vi.fn()}
    />,
  );
  expect(
    screen.getByText(
      "No organization models are available. Add a provider in Organization AI providers, then run again.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Save replacements" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Open organization AI providers" }),
  );
  expect(openProviders).toHaveBeenCalledTimes(1);

  mocks.onManageOrgProviders = undefined;
  view.rerender(
    <SwarmRerunRepairDialog
      key="non-admin"
      projectId="project"
      goal={blockedPersonaGoal}
      onDone={vi.fn()}
    />,
  );
  expect(
    screen.getByText(
      "No organization models are available. Ask an organization admin to add a provider, then run again.",
    ),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Open organization AI providers" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Save replacements" }),
  ).toBeDisabled();
});

describe("bulk replacement matching rules", () => {
  it("reuses targets only between goals with the same prior clients and servers", () => {
    const base: RerunGoal = {
      ...goal,
      hostIds: ["host-a", "host-b"],
      serverAttachmentId: "srv-1",
      environmentIds: ["env-1"],
    };
    expect(
      canShareRerunReplacement(base, {
        ...base,
        journeyRefId: "journey-2",
        hostIds: ["host-b", "host-a"],
      }),
    ).toBe(true);
    expect(
      canShareRerunReplacement(base, {
        ...base,
        journeyRefId: "journey-3",
        hostIds: ["host-a"],
      }),
    ).toBe(false);
    expect(
      canShareRerunReplacement(base, {
        ...base,
        journeyRefId: "journey-4",
        serverAttachmentId: "srv-2",
      }),
    ).toBe(false);
  });

  it("matches blocked persona and judge selections by source and connection while keeping legacy id fallback", () => {
    const blockedPersona: RerunGoal = {
      ...goal,
      config: {
        personaModel: "openai/gpt-4o",
        personaSelection: {
          modelId: "openai/gpt-4o",
          source: "org",
          connectionRef: { kind: "orgProvider", id: "conn-1" },
          fallback: { provider: "none", model: "none" },
        },
      },
      problems: [
        {
          dependency: "persona",
          label: "Simulated user",
          reason: "Choose an organization model.",
        },
      ],
    };

    // Same model ID on a different org connection must not match.
    expect(
      canShareRerunReplacement(blockedPersona, {
        ...blockedPersona,
        journeyRefId: "journey-other-conn",
        config: {
          personaModel: "openai/gpt-4o",
          personaSelection: {
            modelId: "openai/gpt-4o",
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn-2" },
            fallback: { provider: "none", model: "none" },
          },
        },
      }),
    ).toBe(false);

    // Same model ID on hosted vs org must not match.
    expect(
      canShareRerunReplacement(blockedPersona, {
        ...blockedPersona,
        journeyRefId: "journey-hosted",
        config: {
          personaModel: "openai/gpt-4o",
          personaSelection: {
            modelId: "openai/gpt-4o",
            source: "hosted",
            fallback: { provider: "none", model: "none" },
          },
        },
      }),
    ).toBe(false);

    // Same model ID and same org connection matches.
    expect(
      canShareRerunReplacement(blockedPersona, {
        ...blockedPersona,
        journeyRefId: "journey-same-conn",
      }),
    ).toBe(true);

    // Same check for blocked judge selections.
    const blockedJudge: RerunGoal = {
      ...goal,
      judgeConfig: {
        goalCompletion: {
          judgeModel: "openai/gpt-4o",
          judgeSelection: {
            modelId: "openai/gpt-4o",
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn-1" },
            fallback: { provider: "none", model: "none" },
          },
        },
      },
      problems: [
        {
          dependency: "judge",
          label: "Judge",
          reason: "Choose an organization model.",
        },
      ],
    };
    expect(
      canShareRerunReplacement(blockedJudge, {
        ...blockedJudge,
        journeyRefId: "journey-judge-other-conn",
        judgeConfig: {
          goalCompletion: {
            judgeModel: "openai/gpt-4o",
            judgeSelection: {
              modelId: "openai/gpt-4o",
              source: "org",
              connectionRef: { kind: "orgProvider", id: "conn-2" },
              fallback: { provider: "none", model: "none" },
            },
          },
        },
      }),
    ).toBe(false);
    expect(
      canShareRerunReplacement(blockedJudge, {
        ...blockedJudge,
        journeyRefId: "journey-judge-same-conn",
      }),
    ).toBe(true);

    // Legacy goals with only bare model IDs still match each other.
    const legacyPersona: RerunGoal = {
      ...blockedPersona,
      config: { personaModel: "openai/gpt-4o" },
    };
    expect(
      canShareRerunReplacement(legacyPersona, {
        ...legacyPersona,
        journeyRefId: "journey-legacy-2",
      }),
    ).toBe(true);
    expect(canShareRerunReplacement(blockedPersona, legacyPersona)).toBe(false);
  });

  it("preserves each destination goal's own supported reasoning effort on merge instead of copying the picked goal's effort", () => {
    const reasoningJudgeRow: ModelDefinition = {
      id: "openai/o3",
      name: "o3",
      provider: "openai",
      hosted: true,
      judgeEligible: true,
      supportedReasoningEfforts: ["low", "medium", "high"],
    };
    const pickedFromGoal1 = {
      goalCompletion: {
        judgeModel: "openai/o3",
        judgeSelection: {
          modelId: "openai/o3",
          source: "hosted" as const,
          settings: { reasoningEffort: "low" as const },
          fallback: { provider: "none" as const, model: "none" as const },
        },
      },
    };

    // Destination goal with "high" keeps "high" rather than inheriting Goal 1's "low".
    const highGoalMerged = mergeJudgeModelPick(
      {
        goalCompletion: {
          judgeModel: "anthropic/claude-sonnet-4.5",
          judgeSelection: {
            modelId: "anthropic/claude-sonnet-4.5",
            source: "hosted",
            settings: { reasoningEffort: "high" },
            fallback: { provider: "none", model: "none" },
          },
          threshold: 0.85,
        },
      },
      pickedFromGoal1,
      [reasoningJudgeRow],
    );
    expect(highGoalMerged.goalCompletion?.judgeSelection?.settings).toEqual({
      reasoningEffort: "high",
    });

    // Destination goal with no prior effort does not inherit Goal 1's "low".
    const noEffortMerged = mergeJudgeModelPick(
      {
        goalCompletion: {
          judgeModel: "anthropic/claude-sonnet-4.5",
          threshold: 0.7,
        },
      },
      pickedFromGoal1,
      [reasoningJudgeRow],
    );
    expect(
      noEffortMerged.goalCompletion?.judgeSelection?.settings,
    ).toBeUndefined();

    // Destination goal with an effort unsupported by the new judge drops it.
    const unsupportedEffortMerged = mergeJudgeModelPick(
      {
        goalCompletion: {
          judgeModel: "anthropic/claude-sonnet-4.5",
          judgeSelection: {
            modelId: "anthropic/claude-sonnet-4.5",
            source: "hosted",
            settings: { reasoningEffort: "max" },
            fallback: { provider: "none", model: "none" },
          },
        },
      },
      pickedFromGoal1,
      [reasoningJudgeRow],
    );
    expect(
      unsupportedEffortMerged.goalCompletion?.judgeSelection?.settings,
    ).toBeUndefined();
  });

  it("strips previous judge selection while keeping other judge settings on merge", () => {
    const merged = mergeJudgeModelPick(
      {
        goalCompletion: {
          judgeModel: "old/model",
          judgeSelection: {
            modelId: "old/model",
            source: "org",
            connectionRef: { kind: "orgProvider", id: "old-conn" },
            fallback: { provider: "none", model: "none" },
          },
          threshold: 0.85,
          role: "required",
        },
        rubricChecks: { enabled: true },
      },
      {
        goalCompletion: {
          judgeModel: "openai/gpt-4o",
          threshold: 0.5,
        },
      },
    );
    expect(merged).toEqual({
      goalCompletion: {
        judgeModel: "openai/gpt-4o",
        threshold: 0.85,
        role: "required",
      },
      rubricChecks: { enabled: true },
    });
  });
});

it("keeps each goal's own reasoning effort when bulk applying a judge replacement across two goals", async () => {
  const user = userEvent.setup();
  const reasoningJudge: ModelDefinition = {
    id: "openai/o3",
    name: "o3",
    provider: "openai",
    hosted: true,
    judgeEligible: true,
    supportedReasoningEfforts: ["low", "medium", "high"],
  };
  mocks.models = [reasoningJudge];
  mocks.requireOrgKeys = false;
  mocks.mutation.mockResolvedValue("repaired");
  const onDone = vi.fn();

  const makeJudgeGoal = (
    index: number,
    reasoningEffort: "low" | "high",
  ): RerunGoal => ({
    ...goal,
    runId: `run-${index}`,
    journeyRefId: `journey-${index}`,
    name: `Goal ${index}`,
    updatedAt: index,
    judgeConfig: {
      goalCompletion: {
        judgeModel: "anthropic/claude-sonnet-4.5",
        judgeSelection: {
          modelId: "anthropic/claude-sonnet-4.5",
          source: "hosted",
          settings: { reasoningEffort },
          fallback: { provider: "none", model: "none" },
        },
        threshold: index === 1 ? 0.8 : 0.9,
      },
    },
    problems: [
      {
        dependency: "judge",
        label: "Judge",
        reason: "Choose a replacement model.",
      },
    ],
  });

  const goals = [makeJudgeGoal(1, "low"), makeJudgeGoal(2, "high")];
  render(
    <SwarmRerunRepairDialog
      projectId="project"
      goal={goals[0]}
      matchingGoals={goals}
      progress={{ current: 1, total: 2 }}
      onDone={onDone}
    />,
  );

  await user.click(screen.getByTestId("new-swarm-judge-model-trigger"));
  await user.click(await screen.findByRole("option", { name: /o3/ }));
  await user.click(
    screen.getByRole("checkbox", {
      name: "Apply these choices to all 2 goals with the same blocked models",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save replacements" }));

  await waitFor(() => expect(mocks.mutation).toHaveBeenCalledTimes(2));
  expect(mocks.mutation).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    expect.objectContaining({
      journeyRefId: "journey-1",
      judgeConfig: expect.objectContaining({
        goalCompletion: expect.objectContaining({
          judgeModel: "openai/o3",
          threshold: 0.8,
          judgeSelection: expect.objectContaining({
            modelId: "openai/o3",
            settings: { reasoningEffort: "low" },
          }),
        }),
      }),
    }),
  );
  expect(mocks.mutation).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    expect.objectContaining({
      journeyRefId: "journey-2",
      judgeConfig: expect.objectContaining({
        goalCompletion: expect.objectContaining({
          judgeModel: "openai/o3",
          threshold: 0.9,
          judgeSelection: expect.objectContaining({
            modelId: "openai/o3",
            settings: { reasoningEffort: "high" },
          }),
        }),
      }),
    }),
  );
  expect(onDone).toHaveBeenCalledWith(true);
});
