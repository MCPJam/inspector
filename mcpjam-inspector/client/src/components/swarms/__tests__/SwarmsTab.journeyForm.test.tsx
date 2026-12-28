/** Manual goals inherit validated targets or resolve explicit replacements. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
// The harness × model picker locks read each host's config; these tests mock
// convex/react without that query, so the reads answer "not known yet".
vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));

const persona = {
  _id: "persona-1",
  personaId: "p1",
  name: "Persona One",
  role: "tester",
  notes: "",
};
const secondPersona = { ...persona, _id: "persona-2", personaId: "p2", name: "Persona Two" };
const host = {
  hostId: "host-1",
  name: "Host One",
  modelId: "openai/gpt-4o-mini",
  ownerScope: { type: "journeys" },
  serverCount: 2,
};
/** Same client with nothing enrolled, so the composed default cannot run. */
const hostWithoutServers = { ...host, serverCount: 0 };
// Carries a server group, so the composed default (client, no group) does not
// match it — the resolver reuses an equivalent row when there is one.
const environments = [
  {
    environmentId: "env-1",
    projectId: "proj-1",
    name: "Prod-like",
    hostId: "host-1",
    serverAttachmentId: "att-env-1",
    revision: 1,
  },
  // The ad-hoc row the persona's existing goals point at, so an inherited
  // target resolves as live.
  {
    environmentId: "env-sibling",
    projectId: "proj-1",
    hostId: "host-1",
    origin: "adhoc" as const,
    pluginVersionIds: ["plugin-pin"],
    revision: 1,
  },
];

/** The row the backend mints for the composed client + server group. */
const ADHOC = {
  environmentId: "env-adhoc-1",
  projectId: "proj-1",
  hostId: "host-1",
  origin: "adhoc" as const,
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
};

const {
  createJourneyMutation,
  ensureAdhocMock,
  environmentsEnabled,
  siblingGoals,
  hostRows,
} = vi.hoisted(() => ({
  createJourneyMutation: vi.fn(),
  ensureAdhocMock: vi.fn(),
  environmentsEnabled: { value: false },
  siblingGoals: { value: [] as unknown },
  hostRows: { value: [] as unknown[] },
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => environmentsEnabled.value,
  useProjectEnvironmentsEnabledState: () => environmentsEnabled.value,
}));

const swarmPreflight = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const attachmentRows = vi.hoisted(() => ({
  value: [] as Array<{ _id: string; name: string; serverIds: string[] }>,
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: swarmPreflight }),
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    switch (name) {
      case "personas:listPersonas":
        return [persona, secondPersona];
      case "journeys:listJourneysByPersona":
        return siblingGoals.value;
      case "hosts:listHosts":
        return hostRows.value;
      case "projectEnvironments:listEnvironments":
        return environments;
      default:
        return undefined;
    }
  },
  useMutation: (name: string) => {
    if (name === "journeys:createJourney") return createJourneyMutation;
    if (name === "projectEnvironments:ensureAdhocEnvironments")
      return ensureAdhocMock;
    return vi.fn().mockResolvedValue(undefined);
  },
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
  useConvexAuth: () => ({ isAuthenticated: true }),
}));

vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: attachmentRows.value,
    isLoading: false,
  }),
  useProjectServers: () => ({ servers: [], isLoading: false }),
  useDbUserReady: () => true,
}));

vi.mock("@/lib/swarm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swarm-api")>();
  return { ...actual, launchJourneyRun: vi.fn() };
});

vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: () => null,
}));
vi.mock("@/lib/scenario-session", () => ({
  getShareableAppOrigin: () => "https://app.test",
}));
vi.mock("@/components/swarms/SwarmsSessionsPanel", () => ({
  SwarmsSessionsPanel: () => null,
}));
vi.mock("@/components/environment-composer/environment-composer", () => ({
  SWARM_COMPOSER_SLOTS: {},
  EnvironmentComposer: () => <div>Unexpected target picker</div>,
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { SwarmsTab } from "../SwarmsTab";
import { openPersonasTab } from "./swarms-tab-test-helpers";

beforeEach(() => {
  vi.clearAllMocks();
  swarmPreflight.mockResolvedValue({});
  environmentsEnabled.value = false;
  siblingGoals.value = [];
  hostRows.value = [host];
  attachmentRows.value = [
    { _id: "att-manual", name: "Servers", serverIds: ["srv-1"] },
  ];
  createJourneyMutation.mockResolvedValue({ _id: "journey-new" });
  ensureAdhocMock.mockResolvedValue([{ environment: ADHOC, created: true }]);
});

async function openGoalForm(): Promise<void> {
  render(<SwarmsTab projectId="proj-1" isAuthenticated />);
  openPersonasTab();
  fireEvent.click(await screen.findByRole("button", { name: /new goal/i }));
  await screen.findByLabelText("Goal");
}

async function createGoal(text: string): Promise<void> {
  fireEvent.change(screen.getByLabelText("Goal"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: /create goal/i }));
}

describe("SwarmsTab — new goal form", () => {
  it("offers a goal and target without extra run settings", async () => {
    await openGoalForm();

    expect(screen.queryByTestId("journey-environments-picker")).toBeNull();
    expect(screen.queryByLabelText("Sessions")).toBeNull();
    expect(screen.queryByLabelText("Turns")).toBeNull();
    expect(screen.queryByRole("button", { name: /advanced/i })).toBeNull();
    expect(screen.queryByText(/add check/i)).toBeNull();
  });

  it("requires goal text once the default target is ready", async () => {
    await openGoalForm();
    const create = screen.getByRole("button", { name: /create goal/i });
    expect(create).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "buy a plan" },
    });
    expect(create).not.toBeDisabled();
  });

  it("blocks a goal past its limit and creates one at the limit", async () => {
    await openGoalForm();
    const goal = screen.getByLabelText("Goal");
    await createGoal("g".repeat(1_001));
    expect(goal).toHaveAccessibleDescription(
      "Shorten this to 1,000 characters or fewer. It has 1,001 now.",
    );
    expect(screen.getByRole("button", { name: /create goal/i })).toBeDisabled();
    expect(createJourneyMutation).not.toHaveBeenCalled();

    await createGoal("g".repeat(1_000));
    await waitFor(() =>
      expect(createJourneyMutation).toHaveBeenCalledWith(
        expect.objectContaining({ goal: "g".repeat(1_000) }),
      ),
    );
  });

  it("runs the goal against the composed default", async () => {
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(ensureAdhocMock).toHaveBeenCalledWith(
        expect.objectContaining({
          stacks: [{ hostId: "host-1", serverAttachmentId: "att-manual" }],
        }),
      );
    });
    const payload = createJourneyMutation.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(payload.environmentIds).toEqual(["env-adhoc-1"]);
    // The environments are the source of truth for what runs.
    expect(payload.hostIds).toEqual([]);
    expect("serverAttachmentId" in payload).toBe(false);
  });

  it("stamps the same run config the generated goals get", async () => {
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    expect(
      (createJourneyMutation.mock.calls[0]![0] as Record<string, unknown>)
        .config,
    ).toEqual({ sessionsPerTarget: 1, maxTurns: 6 });
  });

  it.each(["switching personas", "canceling"])(
    "preserves a reopened goal draft after %s while the first save is pending",
    async (action) => {
      const pending = Promise.withResolvers<{ _id: string }>();
      createJourneyMutation.mockReturnValueOnce(pending.promise);
      await openGoalForm();
      await createGoal("First draft");
      await waitFor(() => expect(createJourneyMutation).toHaveBeenCalledWith(
        expect.objectContaining({ personaRefId: persona._id, goal: "First draft" }),
      ));

      if (action === "switching personas") {
        fireEvent.keyDown(screen.getByRole("button", { name: "Switch persona: Persona One" }), { key: "Enter" });
        fireEvent.click(await screen.findByRole("menuitemradio", { name: "Persona Two" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      }
      fireEvent.click(screen.getByRole("button", { name: "New goal" }));
      fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Newer draft" } });
      pending.resolve({ _id: "first-goal" });
      await pending.promise;
      await screen.findByRole("button", { name: "Create goal" });

      expect(screen.getByLabelText("Goal")).toHaveValue("Newer draft");
      fireEvent.click(screen.getByRole("button", { name: "Create goal" }));
      await waitFor(() => expect(createJourneyMutation).toHaveBeenLastCalledWith(
        expect.objectContaining({
          personaRefId: action === "switching personas" ? secondPersona._id : persona._id,
          goal: "Newer draft",
        }),
      ));
      expect(await screen.findByRole("button", { name: "New goal" })).toBeVisible();
    },
  );

  it("leaves a new goal ungraded, to be scored from its card", async () => {
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    const payload = createJourneyMutation.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect("judgeConfig" in payload).toBe(false);
    expect("rubric" in payload).toBe(false);
  });

  it("prefers a saved environment when Environments is available", async () => {
    environmentsEnabled.value = true;
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    expect(
      (createJourneyMutation.mock.calls[0]![0] as Record<string, unknown>)
        .environmentIds,
    ).toEqual(["env-1"]);
    expect(ensureAdhocMock).not.toHaveBeenCalled();
  });

  it("says so when the goal cannot be saved, instead of failing silently", async () => {
    createJourneyMutation.mockRejectedValue(new Error("backend said no"));
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/backend said no/i);
    });
    // The text survives so the user can retry without retyping it.
    expect((screen.getByLabelText("Goal") as HTMLTextAreaElement).value).toBe(
      "buy a plan",
    );
  });

  it("surfaces a target that cannot be resolved", async () => {
    ensureAdhocMock.mockRejectedValue(new Error("no setup for that"));
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/no setup for that/i);
    });
    expect(createJourneyMutation).not.toHaveBeenCalled();
  });

  it("waits for the persona's goals before deciding where to run", async () => {
    // `undefined` is the goals query still loading, which is not the same as a
    // persona with none — guessing here sends the goal to the wrong target.
    siblingGoals.value = undefined;
    await openGoalForm();

    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "buy a plan" },
    });
    expect(screen.getByRole("button", { name: /create goal/i })).toBeDisabled();
  });

  it("runs a new goal where the persona's existing goals run", async () => {
    const sibling = (id: string) => ({
      _id: id,
      goal: "an existing goal",
      hostIds: [],
      environmentIds: ["env-sibling"],
      config: { sessionsPerTarget: 1, maxTurns: 6 },
    });
    siblingGoals.value = [sibling("j-1"), sibling("j-2")];
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    expect(
      (createJourneyMutation.mock.calls[0]![0] as Record<string, unknown>)
        .environmentIds,
    ).toEqual(["env-sibling"]);
    expect(ensureAdhocMock).not.toHaveBeenCalled();
  });

  it("drops the error once the goal is edited", async () => {
    createJourneyMutation.mockRejectedValue(new Error("backend said no"));
    await openGoalForm();
    await createGoal("buy a plan");
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });

    // The message described the submit that failed, not what is on screen now.
    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "buy a plan, carefully" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("validates a sibling target before copying it into a new goal", async () => {
    siblingGoals.value = [
      {
        _id: "old-goal",
        goal: "Existing",
        hostIds: [],
        environmentIds: ["env-sibling"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    swarmPreflight.mockRejectedValue({
      data: {
        code: "ENV_NO_SERVERS",
        message: "Pick a server or group before running this swarm.",
      },
    });
    await openGoalForm();
    await createGoal("buy a plan");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /server setup is missing or invalid/i,
    );
    expect(createJourneyMutation).not.toHaveBeenCalled();
    expect(ensureAdhocMock).not.toHaveBeenCalled();
  });

  it("keeps inherited ad-hoc targets distinct without target controls", async () => {
    siblingGoals.value = [
      {
        _id: "old-goal",
        goal: "Existing",
        hostIds: [],
        environmentIds: ["env-sibling", "env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    await openGoalForm();
    expect(screen.queryByRole("button", { name: "Replace targets" })).toBeNull();
    expect(screen.queryByText("Unexpected target picker")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Pick a server or group" }),
    ).toBeNull();
    await createGoal("keep both targets");
    await waitFor(() =>
      expect(createJourneyMutation).toHaveBeenCalledWith(
        expect.objectContaining({ environmentIds: ["env-sibling", "env-1"] }),
      ),
    );
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(
      swarmPreflight.mock.calls
        .filter((call) => call[1].serverSource === "swarm_explicit")
        .map((call) => call[1].environmentId),
    ).toEqual(["env-sibling", "env-1"]);
  });

  it("rejects a missing inherited environment without switching to the default", async () => {
    siblingGoals.value = [
      {
        _id: "old-goal",
        goal: "Existing",
        hostIds: [],
        environmentIds: ["missing-env"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    swarmPreflight.mockRejectedValue({
      data: { code: "ENV_NOT_FOUND", message: "Environment not found." },
    });
    await openGoalForm();
    await createGoal("keep the selected setup");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This goal’s server setup is missing or invalid. Make sure its servers still exist and are explicitly selected.",
    );
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(createJourneyMutation).not.toHaveBeenCalled();
  });

  it("does not use configured client servers when no group is selected", async () => {
    attachmentRows.value = [];
    await openGoalForm();
    await createGoal("buy a plan");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This goal’s server setup is missing or invalid. Make sure its servers still exist and are explicitly selected.",
    );
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(createJourneyMutation).not.toHaveBeenCalled();
  });

  it("creates against the siblings even when the default cannot run", async () => {
    // The branch the whole inheritance path exists for: this client has no
    // servers of its own, so the composed default is blocked — but the goals
    // already on this persona name a target that works.
    hostRows.value = [hostWithoutServers];
    siblingGoals.value = [
      {
        _id: "j-1",
        goal: "an existing goal",
        hostIds: [],
        environmentIds: ["env-sibling"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    await openGoalForm();
    await createGoal("buy a plan");

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    expect(
      (createJourneyMutation.mock.calls[0]![0] as Record<string, unknown>)
        .environmentIds,
    ).toEqual(["env-sibling"]);
  });
  it("keeps an older goal's clients and group without extra UI", async () => {
    siblingGoals.value = [
      {
        _id: "old",
        goal: "Existing",
        hostIds: ["host-2", "host-1"],
        serverAttachmentId: "att-legacy",
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    await openGoalForm();
    expect(
      screen.queryByRole("button", { name: "Replace targets" }),
    ).toBeNull();
    await createGoal("same servers");
    await waitFor(() =>
      expect(createJourneyMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          hostIds: ["host-2", "host-1"],
          serverAttachmentId: "att-legacy",
        }),
      ),
    );
    expect(createJourneyMutation.mock.calls[0][0]).not.toHaveProperty(
      "environmentIds",
    );
    expect(swarmPreflight).toHaveBeenCalledWith(expect.anything(), {
      projectId: "proj-1",
      hostIds: ["host-2", "host-1"],
      serverAttachmentId: "att-legacy",
    });
    expect(ensureAdhocMock).not.toHaveBeenCalled();
  });

  it.each(["ENV_NO_SERVERS", "ENV_SERVERS_UNRESOLVED"])(
    "rejects an invalid older setup (%s) without defaulting",
    async (code) => {
      siblingGoals.value = [
        {
          _id: "old",
          goal: "Existing",
          hostIds: ["host-1"],
          config: { sessionsPerTarget: 1, maxTurns: 6 },
        },
      ];
      swarmPreflight.mockRejectedValue({
        data: { code, message: "Invalid selection" },
      });
      await openGoalForm();
      await createGoal("same servers");
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /server setup is missing or invalid/i,
      );
      expect(createJourneyMutation).not.toHaveBeenCalled();
      expect(ensureAdhocMock).not.toHaveBeenCalled();
    },
  );

});
