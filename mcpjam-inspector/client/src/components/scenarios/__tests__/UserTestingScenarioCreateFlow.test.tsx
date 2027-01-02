/**
 * `/user-testing/new`, environment-first and TWO steps (BB-176).
 *
 * What this pins:
 *  - nothing is written until Create study — Continue only moves the stepper —
 *    and the publish is ONE call carrying the name and the access mode (so a
 *    scenario is never briefly live in a mode nobody asked for);
 *  - step 1 arrives ANSWERED: a client is preselected and the name is
 *    suggested as the project's next "Study N", so Continue is pressable
 *    without typing, and an empty name is not a wall;
 *  - a name the project already uses is flagged while typing, and Continue
 *    will not carry it;
 *  - the access default is the least-exposed option;
 *  - step 2 authors the tester's task list, and Create study carries it — with
 *    ratings — in a single second write;
 *  - an already-published environment is reported as such rather than as a
 *    failure, and keeps its own ratings and tasks;
 *  - the flow never CREATES an environment — it hands off to the Environments
 *    editor with the typed name seeded.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import type { HostListItem } from "@/hooks/useClients";

const {
  environmentsState,
  flagState,
  hostListState,
  projectRoleState,
  saveSeedMock,
  toastSuccess,
  toastError,
  ensureAdhocMock,
  scenarioListState,
} = vi.hoisted(() => ({
  environmentsState: {
    value: undefined as ProjectEnvironmentView[] | undefined,
  },
  flagState: { environments: true },
  // The backend's `canManageProjectMembers`, which is what publishing a study
  // takes. Admin by default: every pre-existing case here is about the form,
  // not about the role.
  projectRoleState: { canManageMembers: true, isLoading: false },
  hostListState: {
    hosts: [] as Array<Partial<HostListItem>>,
    isLoading: false,
  },
  saveSeedMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  ensureAdhocMock: vi.fn(),
  // The project's existing studies — what the suggested name counts past and
  // a typed name is checked against. Empty by default: a first study.
  scenarioListState: {
    scenarios: [] as Array<{ name: string; environmentId?: string | null }>,
    isLoading: false,
  },
}));

// The harness × model picker locks read each host's config; these tests mock
// convex/react without that query, so the reads answer "not known yet".
vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
// The resolver reads the project's secrets (a Cursor client's key); these tests
// have none, which is what a project with no Cursor client looks like.
vi.mock("@/hooks/useProjectSecrets", () => ({
  useProjectSecrets: () => [],
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => environmentsState.value,
  useEnsureAdhocEnvironments: () => ensureAdhocMock,
}));

// The composer's own slots. `project-environments-enabled` defaults on so its
// saved-env row renders; the flag-off suite at the bottom flips it, because
// this flow is now the ONLY create flow and has to work either way. The other
// two stay off, keeping the strip to clients + server group.
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => flagState.environments,
}));
vi.mock("@/hooks/useSkillsEnabled", () => ({
  useSkillsEnabled: () => false,
}));
vi.mock("@/hooks/useComputersEnabled", () => ({
  useComputersEnabled: () => false,
}));
vi.mock("@/hooks/useScenarios", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useScenarios")>()),
  useScenarioList: () => ({
    scenarios: scenarioListState.scenarios,
    isLoading: scenarioListState.isLoading,
  }),
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => hostListState,
}));
// Partial: the composer's model-matrix hook imports `shouldQueryProjectId`
// from this same module, so a full replacement takes out the strip.
vi.mock("@/hooks/useProjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProjects")>()),
  useProjectMembers: () => projectRoleState,
}));
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: () => <div data-testid="server-group-picker" />,
}));
vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="create-host-dialog" /> : null,
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ signUp: vi.fn(), signIn: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const sharePolicyState = vi.hoisted(() => ({
  policy: undefined as
    | {
        maxShareMode: "project_members" | "invited_only" | "anyone_with_link";
        inviteAudience: "anyone" | "org_members";
        updatedAt: number | null;
      }
    | undefined,
}));

vi.mock("@/hooks/useOrgSharePolicy", () => ({
  useEffectiveSharePolicy: () => ({
    policy: sharePolicyState.policy,
    isLoading: false,
  }),
}));
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: vi.fn(),
  routePaths: { hosts: "/hosts", environments: "/environments" },
}));

vi.mock("@/lib/environment-draft-seed", () => ({
  saveEnvironmentDraftSeed: saveSeedMock,
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

// Pure presentation in the real thing; stubbed to a plain select so the test
// drives selection without Radix portals.
vi.mock("@/components/project-environments/environment-picker", () => ({
  EnvironmentPicker: ({
    value,
    onChange,
  }: {
    value: string | null;
    onChange: (next: string | null) => void;
  }) => (
    <select
      data-testid="user-testing-create-environment"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">none</option>
      <option value="env-1">Checkout flow</option>
      <option value="env-2">Onboarding</option>
    </select>
  ),
}));

import {
  UserTestingScenarioCreateFlow,
  composedSetupHasServers,
  isStudyNameTakenError,
  nextStudyName,
  pickDefaultCreateClient,
  takenStudyNames,
} from "@/components/scenarios/UserTestingScenarioCreateFlow";

const env = (over: Partial<ProjectEnvironmentView>): ProjectEnvironmentView =>
  ({
    environmentId: "env-1",
    projectId: "p1",
    name: "Checkout flow",
    hostId: "host-1",
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  }) as ProjectEnvironmentView;

function renderFlow(
  onCreateScenario = vi.fn().mockResolvedValue({
    scenarioId: "cb-1",
    created: true,
  }),
  onCreateEnvironment = vi.fn(),
  onApplyStudySurfaces = vi.fn().mockResolvedValue(undefined),
) {
  render(
    <UserTestingScenarioCreateFlow
      projectId="p1"
      onCancel={vi.fn()}
      onCreateEnvironment={onCreateEnvironment}
      onCreateScenario={onCreateScenario}
      onApplyStudySurfaces={onApplyStudySurfaces}
    />,
  );
  return { onCreateScenario, onCreateEnvironment, onApplyStudySurfaces };
}

/** Step 1 → step 2. Every write lives behind this. */
function goToTasks() {
  fireEvent.click(screen.getByTestId("user-testing-create-continue"));
}

/** Step 2 is on screen — the only proof that a Continue press actually carried. */
function onTasksStep() {
  return screen.queryByTestId("user-testing-create-save") !== null;
}

/** Step 1 → step 2 → publish, for the tests that are not about the stepper. */
function createStudy() {
  goToTasks();
  fireEvent.click(screen.getByTestId("user-testing-create-save"));
}

beforeEach(() => {
  vi.clearAllMocks();
  sharePolicyState.policy = undefined;
  flagState.environments = true;
  // `serverCount` matters: a client with none composes an environment that
  // resolves to zero servers, which the screen now refuses to publish.
  hostListState.hosts = [
    { hostId: "host-1", name: "Claude", serverCount: 2 },
    { hostId: "host-2", name: "Cursor", serverCount: 1 },
  ];
  hostListState.isLoading = false;
  scenarioListState.scenarios = [];
  scenarioListState.isLoading = false;
  projectRoleState.canManageMembers = true;
  projectRoleState.isLoading = false;
  ensureAdhocMock.mockImplementation(
    async (args: { stacks: Array<{ hostId: string }> }) =>
      args.stacks.map((stack) => ({
        // Nameless, like every ad-hoc row.
        environment: env({
          environmentId: `adhoc-${stack.hostId}`,
          name: undefined,
          origin: "adhoc",
          hostId: stack.hostId,
        }),
        created: true,
      })),
  );
  environmentsState.value = [
    env({}),
    env({ environmentId: "env-2", name: "Onboarding" }),
  ];
});

describe("pickDefaultCreateClient", () => {
  it("prefers MCPJam's own client", () => {
    // The one host every project is guaranteed to be able to run.
    const picked = pickDefaultCreateClient([
      { hostId: "a", name: "Claude", updatedAt: 99 } as HostListItem,
      {
        hostId: "b",
        name: "MCPJam",
        hostStyle: "mcpjam",
        updatedAt: 1,
      } as HostListItem,
    ]);
    expect(picked?.hostId).toBe("b");
  });

  it("falls back to the most recently touched client", () => {
    const picked = pickDefaultCreateClient([
      { hostId: "a", name: "Claude", updatedAt: 5 } as HostListItem,
      { hostId: "b", name: "Cursor", updatedAt: 50 } as HostListItem,
    ]);
    expect(picked?.hostId).toBe("b");
  });

  it("has nothing to pick in a project with no clients", () => {
    expect(pickDefaultCreateClient([])).toBeNull();
  });
});

describe("UserTestingScenarioCreateFlow", () => {
  beforeEach(() => {
    sharePolicyState.policy = undefined;
  });

  it("writes nothing until Create study, then publishes in ONE call", async () => {
    const { onCreateScenario } = renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    expect(onCreateScenario).not.toHaveBeenCalled();

    // Continue only moves the stepper — leaving from step 2 must leave nothing
    // behind, which is the whole reason this is not a two-write flow.
    goToTasks();
    expect(onCreateScenario).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("user-testing-create-save"));

    await waitFor(() => {
      expect(onCreateScenario).toHaveBeenCalledTimes(1);
    });
    expect(onCreateScenario).toHaveBeenCalledWith({
      environmentId: "env-1",
      name: "Study 1",
      // Least-exposed default, carried in the same call as the publish.
      mode: "invited_only",
    });
  });

  it("presses through to nothing without an environment, and says why", () => {
    // No clients to default to, so nothing answers the required field. The
    // button is live — it has to be pressed to find that out.
    hostListState.hosts = [];
    renderFlow();

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(
      screen.getByTestId("user-testing-create-environment-required"),
    ).toBeInTheDocument();
  });

  /**
   * The gate is old; SAYING so is the fix. It was reported as "I can create a
   * scenario without an environment" precisely because the only sign was an
   * inert button — so the press names what is missing, and the message drops
   * away the moment the field is satisfied rather than standing over a form
   * that no longer has a problem.
   */
  it("says the environment is required only once asked, and stops saying it once one is picked", () => {
    hostListState.hosts = [];
    renderFlow();

    // Nothing is nagged before the ask. The marked label is what carries the
    // requirement until then — an asterisk is what a scanning user reads as
    // "required" before they try Continue.
    expect(
      screen.queryByTestId("user-testing-create-environment-required"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("(required)").length).toBeGreaterThan(0);

    goToTasks();

    expect(
      screen.getByTestId("user-testing-create-environment-required"),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });

    // Cleared by the fix itself, with no second press needed.
    expect(
      screen.queryByTestId("user-testing-create-environment-required"),
    ).not.toBeInTheDocument();

    goToTasks();
    expect(onTasksStep()).toBe(true);
  });

  it("waits for the environment list before claiming anything is missing, even on a press", () => {
    // `undefined` is "we haven't looked yet" — the loading line is the honest
    // answer there, and telling the creator they forgot something would be a
    // claim about them rather than about the query.
    environmentsState.value = undefined;
    hostListState.hosts = [];
    renderFlow();

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(
      screen.queryByTestId("user-testing-create-environment-required"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("user-testing-create-environments-loading"),
    ).toBeInTheDocument();
  });

  it("keeps the suggested name when the environment changes", () => {
    // Names are unique per project, so a name taken from the pick arrived
    // already refused from the second study on that pick onward.
    renderFlow();
    const picker = screen.getByTestId("user-testing-create-environment");

    fireEvent.change(picker, { target: { value: "env-1" } });
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );

    fireEvent.change(picker, { target: { value: "env-2" } });
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );

    // ...and a typed name is never overwritten.
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Round 2 with real users" },
    });
    fireEvent.change(picker, { target: { value: "env-1" } });
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Round 2 with real users",
    );
  });

  it("refuses a setup that already has a study, rather than calling it created", async () => {
    const onCreateScenario = vi
      .fn()
      .mockResolvedValue({ scenarioId: "cb-9", created: false });
    renderFlow(onCreateScenario);

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        expect.stringMatching(/already have a study/i),
      );
    });
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("surfaces the backend's message verbatim when publishing is refused", async () => {
    // Publishing is project-admin gated: "you need admin" and "it broke" send
    // the user to different places.
    const onCreateScenario = vi
      .fn()
      .mockRejectedValue(
        new Error("Publishing an environment scenario requires project admin."),
      );
    renderFlow(onCreateScenario);

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Publishing an environment scenario requires project admin.",
      );
    });
    // Recoverable — the form is usable again rather than stuck mid-save.
    expect(screen.getByTestId("user-testing-create-save")).not.toBeDisabled();
  });

  it("reads the refusal off `data`, the only field a production deployment keeps", async () => {
    // THE PRODUCTION SHAPE, and the reason the case above passed while the
    // screen shipped broken. Convex redacts the `message` of every throw on a
    // production deployment — `ConvexError` included — to the request-id
    // banner, and forwards the payload on `data`. A test that rejects with a
    // readable `message` is therefore vacuous for this bug: it asserts copy
    // that only a dev deployment produces.
    const refusal = Object.assign(
      new Error(
        "[CONVEX M(scenarios:publishEnvironmentScenario)] " +
          "[Request ID: 837e8ce9409d0385] Server Error",
      ),
      {
        data: {
          code: "FORBIDDEN",
          message:
            "Publishing an environment scenario requires project admin (shared execution config).",
        },
      },
    );
    renderFlow(vi.fn().mockRejectedValue(refusal));

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Publishing an environment scenario requires project admin (shared execution config).",
      );
    });
    expect(toastError).not.toHaveBeenCalledWith(
      expect.stringContaining("Server Error"),
    );
  });

  it("says up front that publishing needs admin, instead of after the task list", () => {
    // The refusal is knowable on arrival and no control here can change it, so
    // it is not held back for a press the way "no client picked" is.
    projectRoleState.canManageMembers = false;
    renderFlow();

    expect(
      screen.getByTestId("user-testing-create-admin-required"),
    ).toBeInTheDocument();

    // And step 1 does not carry: the whole point is not to collect a study
    // nobody is allowed to create.
    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    goToTasks();
    expect(onTasksStep()).toBe(false);
  });

  it("does not call an admin a non-admin while the role is in flight", () => {
    projectRoleState.canManageMembers = false;
    projectRoleState.isLoading = true;
    renderFlow();

    expect(
      screen.queryByTestId("user-testing-create-admin-required"),
    ).toBeNull();
    // Still fails closed: nothing advances until the answer lands.
    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    goToTasks();
    expect(onTasksStep()).toBe(false);
  });

  it("hands off to the Environments editor instead of creating one here", () => {
    const { onCreateEnvironment } = renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Checkout, take three" },
    });
    fireEvent.click(screen.getByTestId("user-testing-create-new-environment"));

    // Scenario surfaces select environments; only Swarms materializes them.
    // The typed name rides along so the round trip doesn't cost it.
    expect(saveSeedMock).toHaveBeenCalledWith("p1", {
      name: "Checkout, take three",
      hostId: null,
      serverAttachmentId: null,
      skillSelection: null,
    });
    expect(onCreateEnvironment).toHaveBeenCalled();
  });

  it("does not name the new environment after the study suggestion", () => {
    // "Study 1" names a study. An environment seeded with it would read as a
    // study's name in every picker it later appears in.
    renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-new-environment"));

    expect(saveSeedMock).toHaveBeenCalledWith("p1", {
      hostId: null,
      serverAttachmentId: null,
      skillSelection: null,
    });
  });

  it("is not a dead end when the project has no environments", () => {
    environmentsState.value = [];
    renderFlow();

    // The old blocking "no environments yet" card is gone: an empty project can
    // compose the environment it needs right here.
    expect(
      screen.queryByTestId("user-testing-create-no-environments"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("user-testing-create-clients-picker"),
    ).toBeInTheDocument();
    // Curating a named one is still one click away.
    expect(
      screen.getByTestId("user-testing-create-new-environment"),
    ).toBeInTheDocument();
  });
});

/**
 * BB-176: step 1 answers itself.
 *
 * Research watched someone stall on naming a study, and again on an empty
 * client picker — "People block when you're making them name things", "Here
 * you don't have a default client picked", "Don't put that in my way".
 */
/**
 * A study whose environment resolves to no servers is created fine and then
 * refuses to open — the creator gets "This scenario can't be opened right
 * now", the tester gets "This link isn't available right now", and neither
 * names the cause. Publish is the last place that can still prevent it.
 */
describe("UserTestingScenarioCreateFlow — a setup with no servers", () => {
  it("prefers a client that has servers when defaulting", () => {
    // A default that walks the creator into an unopenable study is worse than
    // no default at all.
    const picked = pickDefaultCreateClient([
      {
        hostId: "a",
        name: "Empty",
        serverCount: 0,
        updatedAt: 99,
      } as HostListItem,
      {
        hostId: "b",
        name: "Loaded",
        serverCount: 1,
        updatedAt: 1,
      } as HostListItem,
    ]);
    expect(picked?.hostId).toBe("b");
  });

  it("prefers MCPJam only among clients that can run", () => {
    const picked = pickDefaultCreateClient([
      {
        hostId: "a",
        name: "MCPJam",
        hostStyle: "mcpjam",
        serverCount: 0,
        updatedAt: 1,
      } as HostListItem,
      {
        hostId: "b",
        name: "Cursor",
        serverCount: 3,
        updatedAt: 2,
      } as HostListItem,
    ]);
    expect(picked?.hostId).toBe("b");
  });

  it("still fills the strip when NO client has servers", () => {
    // The gate on the screen explains what is missing; returning null here
    // would leave the creator with an empty form and no reason given.
    const picked = pickDefaultCreateClient([
      {
        hostId: "a",
        name: "Empty",
        serverCount: 0,
        updatedAt: 1,
      } as HostListItem,
    ]);
    expect(picked?.hostId).toBe("a");
  });

  it("distinguishes 'no servers' from 'do not know yet'", () => {
    const hosts = [
      { hostId: "host-1", name: "Empty", serverCount: 0 } as HostListItem,
      { hostId: "host-2", name: "Loaded", serverCount: 2 } as HostListItem,
    ];
    const ask = (
      over: Partial<Parameters<typeof composedSetupHasServers>[0]>,
    ) =>
      composedSetupHasServers({
        serverAttachmentId: null,
        hostId: "host-1",
        hosts,
        hostsLoading: false,
        ...over,
      });

    expect(ask({})).toBe(false);
    expect(ask({ hostId: "host-2" })).toBe(true);
    // A server group carries its own servers, whatever the client has.
    expect(ask({ serverAttachmentId: "att_1" })).toBe(true);
    // Unknown, not broken: nothing picked, still loading, or a client the
    // list has not caught up with.
    expect(ask({ hostId: null })).toBeNull();
    expect(ask({ hostsLoading: true })).toBeNull();
    expect(ask({ hostId: "host-unknown" })).toBeNull();
  });

  it("refuses to carry a client with no servers, and says what is missing", () => {
    hostListState.hosts = [
      { hostId: "host-1", name: "Claude", serverCount: 0 },
    ];
    renderFlow();

    // Silent until asked: a client picked FOR them is not something the
    // creator did wrong until they try to move on with it.
    expect(
      screen.queryByTestId("user-testing-create-servers-required"),
    ).not.toBeInTheDocument();

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(
      screen.getByTestId("user-testing-create-servers-required"),
    ).toHaveTextContent(/no server picked/i);
  });

  it("says nothing while the host list has not settled, and lets nothing through", () => {
    // An unknown answer must not render as a problem — but it must not open
    // the gate either. The server question answers `null` during the load
    // window, and a fast creator could otherwise walk straight through it.
    hostListState.hosts = [];
    hostListState.isLoading = true;
    renderFlow();

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(
      screen.queryByTestId("user-testing-create-servers-required"),
    ).not.toBeInTheDocument();
  });

  it("never defaults to a newer app client without a driver", () => {
    hostListState.hosts = [
      { hostId: "app", name: "Native", runtime: "claude-ios-app", serverCount: 2, updatedAt: 99 },
      { hostId: "host-2", name: "Loaded", serverCount: 2, updatedAt: 1 },
    ];
    renderFlow();
    expect(screen.getByTestId("user-testing-create-clients-picker")).toHaveTextContent("Loaded");
  });

  it("never lands the default on the broken client when a runnable one exists", () => {
    // The end-to-end shape of the fix: in a mixed project the creator never
    // sees the problem, because the default skips the client that cannot run.
    hostListState.hosts = [
      { hostId: "host-1", name: "Empty", serverCount: 0, updatedAt: 99 },
      { hostId: "host-2", name: "Loaded", serverCount: 2, updatedAt: 1 },
    ];
    renderFlow();

    expect(
      screen.getByTestId("user-testing-create-clients-picker"),
    ).toHaveTextContent("Loaded");
    goToTasks();

    expect(onTasksStep()).toBe(true);
    expect(
      screen.queryByTestId("user-testing-create-servers-required"),
    ).not.toBeInTheDocument();
  });

  it("blocks a picked client that cannot run, even in a mixed project", () => {
    hostListState.hosts = [
      { hostId: "host-1", name: "Empty", serverCount: 0 },
      { hostId: "host-2", name: "Loaded", serverCount: 2 },
    ];
    renderFlow();

    // Deliberately switching TO the empty one: the gate follows the pick, not
    // just the default.
    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^empty$/i }));

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(
      screen.getByTestId("user-testing-create-servers-required"),
    ).toBeInTheDocument();
  });
});

describe("UserTestingScenarioCreateFlow — defaults", () => {
  it("preselects a client and suggests a name, so Continue carries on arrival", () => {
    renderFlow();

    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );
    expect(
      screen.queryByTestId("user-testing-create-environment-required"),
    ).not.toBeInTheDocument();

    goToTasks();
    expect(onTasksStep()).toBe(true);
  });

  it("waits for the host list to settle before deciding there is nothing to default to", () => {
    // Mid-load the list reads as empty; defaulting off that would pick nothing
    // and then never try again.
    hostListState.hosts = [];
    hostListState.isLoading = true;
    const { onCreateScenario } = renderFlow();

    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(onCreateScenario).not.toHaveBeenCalled();
  });

  it("does not fight a creator who picked something else", () => {
    renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-2" },
    });

    expect(screen.getByTestId("user-testing-create-environment")).toHaveValue(
      "env-2",
    );
  });

  it("selects the suggested name on first focus, so typing replaces it", () => {
    // The prefill is real text, not a placeholder. Without this the creator has
    // to clear it before writing their own name — the thing that made the old
    // prefill read as junk.
    renderFlow();
    const field = screen.getByTestId(
      "user-testing-create-name",
    ) as HTMLInputElement;
    const select = vi.spyOn(field, "select");

    fireEvent.focus(field);
    expect(select).toHaveBeenCalledTimes(1);

    // Only the FIRST focus: someone who came back to fix a typo must not lose
    // their work on the next keypress.
    fireEvent.change(field, { target: { value: "My own name" } });
    fireEvent.focus(field);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("treats an emptied name as the suggestion, not as a wall", async () => {
    const { onCreateScenario } = renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "" },
    });

    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    // Never an empty name in the database: the field may be empty, the study
    // may not.
    expect(onCreateScenario.mock.calls[0][0].name).toBe("Study 1");
  });
});

/**
 * BB-176 step 2: the "what to try" list a tester sees in their own header.
 * A LIST, not a wizard — empty is fine, and Create study is the way past it.
 */
describe("UserTestingScenarioCreateFlow — tasks step", () => {
  it("moves between the two steps without losing step 1", () => {
    renderFlow();

    goToTasks();
    expect(
      screen.getByRole("heading", { name: /what should they try/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("user-testing-create-name"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("user-testing-create-back-step"));
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );
  });

  it("carries the authored tasks and the ratings choice in one second write", async () => {
    const { onApplyStudySurfaces } = renderFlow();

    goToTasks();
    fireEvent.change(screen.getByTestId("user-testing-create-task-title-0"), {
      target: { value: "  Find last month's unpaid invoices  " },
    });
    fireEvent.change(screen.getByTestId("user-testing-create-task-hint-0"), {
      target: { value: "Any customer" },
    });
    fireEvent.click(screen.getByTestId("user-testing-create-task-add"));
    fireEvent.change(screen.getByTestId("user-testing-create-task-title-1"), {
      target: { value: "Draft a reminder" },
    });
    fireEvent.click(screen.getByTestId("user-testing-create-save"));

    await waitFor(() => expect(onApplyStudySurfaces).toHaveBeenCalledTimes(1));
    const [scenarioId, surfaces] = onApplyStudySurfaces.mock.calls[0];
    expect(scenarioId).toBe("cb-1");
    expect(surfaces.perTurnFeedback).toEqual({
      enabled: true,
      style: "stars",
    });
    expect(surfaces.tasks.items.map((t: { title: string }) => t.title)).toEqual(
      ["Find last month's unpaid invoices", "Draft a reminder"],
    );
    expect(surfaces.tasks.items[0].hint).toBe("Any customer");
  });

  it("skipping the step persists no tasks rather than an empty row", async () => {
    // The step opens on one empty row so it reads as a list you add to; an
    // untouched row is not a task.
    const { onApplyStudySurfaces } = renderFlow();

    createStudy();

    await waitFor(() => expect(onApplyStudySurfaces).toHaveBeenCalled());
    expect(onApplyStudySurfaces.mock.calls[0][1].tasks).toEqual({ items: [] });
  });

  it("caps the list and says why, rather than silently dropping rows", () => {
    renderFlow();
    goToTasks();

    for (let i = 0; i < 4; i += 1) {
      fireEvent.change(
        screen.getByTestId(`user-testing-create-task-title-${i}`),
        { target: { value: `Task ${i}` } },
      );
      fireEvent.click(screen.getByTestId("user-testing-create-task-add"));
    }
    fireEvent.change(screen.getByTestId("user-testing-create-task-title-4"), {
      target: { value: "Task 4" },
    });

    expect(
      screen.queryByTestId("user-testing-create-task-add"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("user-testing-create-task-limit"),
    ).toBeInTheDocument();
  });

  it("removes a row without disturbing the others", () => {
    renderFlow();
    goToTasks();

    fireEvent.change(screen.getByTestId("user-testing-create-task-title-0"), {
      target: { value: "Keep me" },
    });
    fireEvent.click(screen.getByTestId("user-testing-create-task-add"));
    fireEvent.change(screen.getByTestId("user-testing-create-task-title-1"), {
      target: { value: "Drop me" },
    });

    fireEvent.click(screen.getByTestId("user-testing-create-task-remove-1"));

    expect(screen.getByTestId("user-testing-create-task-title-0")).toHaveValue(
      "Keep me",
    );
    expect(
      screen.queryByTestId("user-testing-create-task-title-1"),
    ).not.toBeInTheDocument();
  });

  it("offers the detail field only once a task has a title", () => {
    // A detail with nothing to detail is noise.
    renderFlow();
    goToTasks();

    expect(
      screen.queryByTestId("user-testing-create-task-hint-0"),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId("user-testing-create-task-title-0"), {
      target: { value: "Try search" },
    });

    expect(
      screen.getByTestId("user-testing-create-task-hint-0"),
    ).toBeInTheDocument();
  });
});

/**
 * Compose mode: the scenario's environment can be built here instead of picked,
 * which is what makes "publish this same setup on another client" one click.
 */
describe("UserTestingScenarioCreateFlow — composing a setup", () => {
  it("resolves the composed client into a row, then publishes THAT", async () => {
    const { onCreateScenario } = renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Cursor checkout" },
    });

    createStudy();

    await waitFor(() => expect(ensureAdhocMock).toHaveBeenCalledTimes(1));
    expect(ensureAdhocMock).toHaveBeenCalledWith({
      projectId: "p1",
      stacks: [{ hostId: "host-2" }],
    });
    expect(onCreateScenario).toHaveBeenCalledWith({
      environmentId: "adhoc-host-2",
      name: "Cursor checkout",
      mode: "invited_only",
    });
  });

  it("is a single-target surface: picking a client replaces the last one", async () => {
    renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Cursor checkout" },
    });
    createStudy();

    // A scenario runs in exactly one environment — never two stacks.
    await waitFor(() => expect(ensureAdhocMock).toHaveBeenCalledTimes(1));
    expect(ensureAdhocMock).toHaveBeenCalledWith({
      projectId: "p1",
      stacks: [{ hostId: "host-2" }],
    });
  });

  /**
   * A flag-off project composes, and still arrives with a name filled in —
   * the suggestion, which does not move with the client pick.
   */
  it("keeps the suggested name when the client changes, and a typed one too", () => {
    renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Round 2 with real users" },
    });
    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Round 2 with real users",
    );
  });

  it("lets an empty project compose instead of dead-ending on the handoff", () => {
    environmentsState.value = [];
    renderFlow();

    expect(
      screen.queryByTestId("user-testing-create-no-environments"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("user-testing-create-clients-picker"),
    ).toBeInTheDocument();
  });

  it("reuses a curated environment the composed setup already matches", async () => {
    const { onCreateScenario } = renderFlow();

    // Claude IS env-1's client, with the same (empty) shared slots — publishing
    // an unnamed twin beside it would strand the scenario on a nameless row.
    // It is also the preselected default, so this is the ordinary path.
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Reuse me" },
    });
    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(onCreateScenario.mock.calls[0][0].environmentId).toBe("env-1");
  });

  it("refuses an identical composed setup instead of opening the study it has", async () => {
    const alreadyPublished = vi
      .fn()
      .mockResolvedValue({ scenarioId: "cb-9", created: false });
    renderFlow(alreadyPublished);

    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Another go" },
    });
    createStudy();

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // The typed name never reached a study, so the screen must not suggest one
    // was made with it — and "Another go" stays in the field to be retried on a
    // different setup.
    expect(toastError.mock.calls[0][0]).toMatch(/already have a study/i);
    expect(screen.getByTestId("user-testing-create-save")).toBeInTheDocument();
  });

  it("degrades to the saved-environment path on a backend without ad-hoc rows", async () => {
    ensureAdhocMock.mockRejectedValue(
      Object.assign(new Error("Could not find public function"), {
        data: "Could not find public function for 'projectEnvironments:ensureAdhocEnvironments'",
      }),
    );
    const { onCreateScenario } = renderFlow();

    // Cursor has no curated environment to fall back on, so this genuinely
    // needs the mutation the old backend lacks.
    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Cursor checkout" },
    });
    createStudy();

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // Never a named row behind the user's back, and never a half-made scenario.
    expect(onCreateScenario).not.toHaveBeenCalled();
    expect(toastError.mock.calls[0][0]).toMatch(/pick a saved environment/i);
    // Still retryable — the button is not left spinning.
    expect(screen.getByTestId("user-testing-create-save")).not.toBeDisabled();
  });
});

/**
 * Flag-off, this is still the create flow — there is no other one any more.
 *
 * The composer only gates its SAVED-environment picker on
 * `project-environments-enabled`; clients and the server group are what a
 * flag-off project has always seen in Swarms. That is the whole point of
 * deleting the single-server form: a scenario can now reach a group of servers,
 * and its setup stays editable afterwards.
 */
describe("UserTestingScenarioCreateFlow — without Project Environments", () => {
  beforeEach(() => {
    flagState.environments = false;
  });

  it("composes a scenario from a client and publishes the row it resolves to", async () => {
    const { onCreateScenario } = renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    // Suggested, so Continue is reachable without typing.
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 1",
    );
    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalledTimes(1));
    expect(ensureAdhocMock).toHaveBeenCalledWith({
      projectId: "p1",
      stacks: [{ hostId: "host-2" }],
    });
    expect(onCreateScenario).toHaveBeenCalledWith({
      environmentId: "adhoc-host-2",
      name: "Study 1",
      mode: "invited_only",
    });
  });

  it("offers the server group — the reason this replaced the one-server form", () => {
    renderFlow();
    expect(screen.getByTestId("server-group-picker")).toBeInTheDocument();
  });

  it("hides the parts of the surface a flag-off project cannot reach", () => {
    renderFlow();

    // No saved-environment picker...
    expect(
      screen.queryByTestId("user-testing-create-environment"),
    ).not.toBeInTheDocument();
    // ...and no handoff to `/environments`, which the route guard bounces. A
    // link to nowhere is worse than no link.
    expect(
      screen.queryByTestId("user-testing-create-new-environment"),
    ).not.toBeInTheDocument();
  });

  it("asks for a client rather than for an environment nobody can pick", () => {
    hostListState.hosts = [];
    renderFlow();

    goToTasks();

    expect(
      screen.getByTestId("user-testing-create-environment-required"),
    ).toHaveTextContent(/no client picked/i);
  });
});

/**
 * BB-126: create-study copy, and the per-turn ratings choice moved forward from
 * post-create settings into the screen that publishes the study.
 */
describe("UserTestingScenarioCreateFlow — create study (Production Redesign)", () => {
  it("uses the frame's chrome and study language", () => {
    renderFlow();

    expect(
      screen.getByRole("heading", { name: /create a new study/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /users try your server in chatgpt, claude, or another client/i,
      ),
    ).toBeVisible();
    const back = screen.getByTestId("user-testing-create-back");
    expect(back).toHaveTextContent("User Testing");
    // The chevron the Swarms create flow uses, not an arrow. Asserted because
    // the whole point of the glyph is that the two flows match.
    expect(back.querySelector("svg.lucide-chevron-left")).not.toBeNull();
    // Labelled, but NOT announced as required: the field accepts empty and
    // falls back to the suggestion, so a required marker would contradict the
    // behaviour for anyone who hears it rather than sees the asterisk.
    const nameField = screen.getByLabelText(/^study name$/i);
    expect(nameField).toBeInTheDocument();
    expect(nameField).not.toHaveAttribute("aria-required");
    expect(
      screen.getByTestId("user-testing-create-continue"),
    ).toHaveTextContent("Continue");
  });

  it("wears Swarm's stepper, naming both steps", () => {
    // Two sibling create flows reached the same way should not disagree about
    // what "you are here" looks like.
    renderFlow();

    const stepper = screen.getByTestId("user-testing-create-progress");
    expect(stepper).toHaveTextContent("Set up study");
    expect(stepper).toHaveTextContent("Create tasks");
  });

  it("names the target strip for the choice, flag on or off", () => {
    // It used to read "Environment" flag-on and "Where it runs" flag-off, which
    // made one control two different things depending on a flag.
    renderFlow();
    expect(
      screen.getByText(/choose the client and servers your users will/i),
    ).toBeVisible();

    flagState.environments = false;
    render(
      <UserTestingScenarioCreateFlow
        projectId="p1"
        onCancel={vi.fn()}
        onCreateEnvironment={vi.fn()}
        onCreateScenario={vi.fn()}
        onApplyStudySurfaces={vi.fn()}
      />,
    );
    expect(
      screen.getAllByText(/choose the client and servers your users will/i),
    ).toHaveLength(2);
  });

  it("offers per-turn ratings on by default, with stars selected", () => {
    renderFlow();

    const toggle = screen.getByTestId("user-testing-create-ratings");
    expect(toggle).toBeChecked();
    expect(
      screen.getByText(/testers will be able to rate each response/i),
    ).toBeVisible();
    expect(
      screen.getByRole("radio", { name: "1-5 Star Ratings" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("radio", { name: "Thumbs-Up/Down Ratings" }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("hides the style choice while ratings are off", () => {
    // A widget style is a question about a widget nobody is being shown.
    renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-ratings"));
    expect(
      screen.queryByTestId("user-testing-create-rating-style"),
    ).not.toBeInTheDocument();
  });

  it("marks the selected rating style with more than a background tint", () => {
    // Reported from research: in dark mode the selected pill was a ~2%
    // lightness difference with no outline, so nobody could tell which style
    // was picked. The signal must not rest on the fill alone.
    renderFlow();

    const selected = screen.getByRole("radio", { name: "1-5 Star Ratings" });
    expect(selected.className).toMatch(/\bborder-border\b/);
    expect(selected.className).toMatch(/\bfont-semibold\b/);
    expect(
      screen.getByTestId("user-testing-create-rating-style").className,
    ).toMatch(/\bbg-muted\b/);
  });

  it("applies the ratings choice to the study it just created", async () => {
    const { onApplyStudySurfaces } = renderFlow();

    fireEvent.click(screen.getByRole("radio", { name: /thumbs/i }));
    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(onApplyStudySurfaces).toHaveBeenCalledWith("cb-1", {
        perTurnFeedback: { enabled: true, style: "thumbs" },
        tasks: { items: [] },
      });
    });
  });

  it("leaves an already-published study's ratings and tasks alone", async () => {
    // Publishing is idempotent per environment, so the id that comes back is
    // another study's — rewriting its rating widget or replacing its task list
    // from here would reconfigure it.
    const { onApplyStudySurfaces } = renderFlow(
      vi.fn().mockResolvedValue({ scenarioId: "cb-existing", created: false }),
    );

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    expect(onApplyStudySurfaces).not.toHaveBeenCalled();
  });

  it("keeps the study when only the settings write fails, and says which half", async () => {
    const { onApplyStudySurfaces } = renderFlow(
      undefined,
      undefined,
      vi.fn().mockRejectedValue(new Error("nope")),
    );

    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(onApplyStudySurfaces).toHaveBeenCalled();
    });
    // The study exists, so this is not reported as a failed creation.
    expect(toastError).toHaveBeenCalledWith(
      expect.stringMatching(/study created, but its ratings and task list/i),
    );
    // And it is not ALSO reported as a plain success: that error already opens
    // with "Study created", so a success toast beside it would make the screen
    // say two things about one outcome.
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("UserTestingScenarioCreateFlow — ratings turned off", () => {
  it("persists the disabled setting rather than leaving it to the backend default", async () => {
    // The backend default is already `false`, but writing it explicitly is what
    // makes the study's setting a statement the creator made, not an absence.
    const { onApplyStudySurfaces } = renderFlow();

    fireEvent.click(screen.getByTestId("user-testing-create-ratings"));
    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(onApplyStudySurfaces).toHaveBeenCalledWith("cb-1", {
        perTurnFeedback: { enabled: false, style: "stars" },
        tasks: { items: [] },
      });
    });
  });
});

describe("UserTestingScenarioCreateFlow — org share ceiling", () => {
  it("snaps the access preset down to the org ceiling and greys over-ceiling options", async () => {
    const user = userEvent.setup();
    sharePolicyState.policy = {
      maxShareMode: "project_members",
      inviteAudience: "anyone",
      updatedAt: 1,
    };
    const { onCreateScenario } = renderFlow();

    expect(
      screen.getByText("Your organization limits sharing to team members."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("user-testing-create-access")).toHaveTextContent(
      "Team members",
    );

    await user.click(screen.getByTestId("user-testing-create-access"));
    expect(
      await screen.findByRole("menuitemradio", {
        name: "Anyone with the link who is signed in",
      }),
    ).toHaveAttribute("data-disabled");
    expect(
      screen.getByRole("menuitemradio", { name: "Invited users only" }),
    ).toHaveAttribute("data-disabled");

    await user.keyboard("{Escape}");
    fireEvent.change(screen.getByTestId("user-testing-create-environment"), {
      target: { value: "env-1" },
    });
    createStudy();

    await waitFor(() => {
      expect(onCreateScenario).toHaveBeenCalledWith({
        environmentId: "env-1",
        name: "Study 1",
        mode: "project_members",
      });
    });
  });
});

/**
 * Reported: "I create a second study with the same client and server and it
 * replaces the first — I get 'already published' and it redirects me to the
 * original." Publishing is idempotent per environment, so nothing was created;
 * the screen used to call that a success and walk the creator into the other
 * study. Until the backend can carry two studies on one setup, the honest
 * answer is to refuse and stay put.
 */
describe("UserTestingScenarioCreateFlow — a setup that already has a study", () => {
  const publishedAlready = () =>
    vi.fn().mockResolvedValue({ scenarioId: "existing-1", created: false });

  it("reports the refusal as an error, not as a created study", async () => {
    const { onCreateScenario } = renderFlow(publishedAlready());

    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringMatching(/already have a study/i),
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("keeps the creator on their draft", async () => {
    // Navigation is the caller's job and it is told `created: false`; what this
    // screen owes is not disappearing out from under the draft.
    const onCreateScenario = publishedAlready();
    renderFlow(onCreateScenario);

    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    expect(screen.getByTestId("user-testing-create-save")).toBeInTheDocument();
  });

  it("does not write ratings or tasks onto the study that already exists", async () => {
    // The draft on screen belongs to a study that was never created. Applying
    // it would reconfigure someone else's live study.
    const onApplyStudySurfaces = vi.fn().mockResolvedValue(undefined);
    const onCreateScenario = publishedAlready();
    renderFlow(onCreateScenario, vi.fn(), onApplyStudySurfaces);

    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    expect(onApplyStudySurfaces).not.toHaveBeenCalled();
  });

  it("lets them try again once the setup changes", async () => {
    // The refusal releases the button; a stuck "Creating…" would make the
    // screen a dead end.
    const onCreateScenario = publishedAlready();
    renderFlow(onCreateScenario);

    createStudy();
    await waitFor(() => expect(onCreateScenario).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("user-testing-create-save"));
    await waitFor(() => expect(onCreateScenario).toHaveBeenCalledTimes(2));
  });
});

/**
 * A setup may back as many studies as you like; what a project cannot hold
 * twice is a study NAME. The backend refuses a taken one with
 * `{code: 'CONFLICT', field: 'name'}` — named field and all — so this screen
 * can put the correction on the input rather than in a toast the reader then
 * has to act on from memory.
 */
describe("UserTestingScenarioCreateFlow — a name the project already uses", () => {
  const nameTaken = () =>
    vi.fn().mockRejectedValue(
      Object.assign(
        new Error('A study named "Checkout flow" already exists.'),
        {
          data: { code: "CONFLICT", field: "name" },
        },
      ),
    );

  it("puts the refusal on the name field and keeps the draft", async () => {
    const onCreateScenario = nameTaken();
    renderFlow(onCreateScenario);

    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalled());
    const message = await screen.findByTestId("user-testing-create-name-taken");
    expect(message).toHaveTextContent(/already exists in this project/i);
    // Back on the step that holds the field — a correction on a screen you
    // cannot reach is not a correction.
    expect(screen.getByTestId("user-testing-create-name")).toBeInTheDocument();
  });

  it("clears the refusal as soon as the name changes", async () => {
    renderFlow(nameTaken());

    createStudy();
    await screen.findByTestId("user-testing-create-name-taken");

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Checkout flow, round 2" },
    });

    expect(
      screen.queryByTestId("user-testing-create-name-taken"),
    ).not.toBeInTheDocument();
  });

  it("lets the creator submit again once the name changes", async () => {
    const onCreateScenario = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("taken"), {
          data: { code: "CONFLICT", field: "name" },
        }),
      )
      .mockResolvedValueOnce({ scenarioId: "cb-2", created: true });
    renderFlow(onCreateScenario);

    createStudy();
    await screen.findByTestId("user-testing-create-name-taken");

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Checkout flow, round 2" },
    });
    createStudy();

    await waitFor(() => expect(onCreateScenario).toHaveBeenCalledTimes(2));
    expect(onCreateScenario.mock.calls[1][0].name).toBe(
      "Checkout flow, round 2",
    );
  });

  it("puts the refused fallback name into the field so it can be edited", async () => {
    // The field may be empty: the study is then published under the
    // placeholder, and a refusal that quotes a name the field does not hold
    // leaves nothing to correct. Pressing Create again would resubmit the same
    // name and fail the same way, which is a dead end, not a correction.
    const onCreateScenario = nameTaken();
    renderFlow(onCreateScenario);

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "" },
    });
    createStudy();

    await screen.findByTestId("user-testing-create-name-taken");
    const refused = onCreateScenario.mock.calls[0][0].name as string;
    expect(refused).toBeTruthy();
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(refused);
  });

  it("leaves any other failure in the toast, verbatim", async () => {
    // "You need admin" is a different problem than "that name is taken", and
    // it is not the name field's to explain.
    const onCreateScenario = vi
      .fn()
      .mockRejectedValue(new Error("Publishing requires project admin."));
    renderFlow(onCreateScenario);

    createStudy();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Publishing requires project admin.",
      ),
    );
    expect(
      screen.queryByTestId("user-testing-create-name-taken"),
    ).not.toBeInTheDocument();
  });
});

describe("isStudyNameTakenError", () => {
  it("matches the backend's shape, not its wording", () => {
    // The sentence is the backend's to improve; a client that greps it breaks
    // the next time someone does.
    expect(
      isStudyNameTakenError({ data: { code: "CONFLICT", field: "name" } }),
    ).toBe(true);
  });

  it("is not fooled by another conflict", () => {
    expect(
      isStudyNameTakenError({
        data: { code: "CONFLICT", field: "scenarioId" },
      }),
    ).toBe(false);
    expect(
      isStudyNameTakenError(new Error("A study named X already exists")),
    ).toBe(false);
    expect(isStudyNameTakenError(null)).toBe(false);
  });
});

describe("guest publishing", () => {
  it("prompts for signup and leaves the creation draft available to retry", async () => {
    const onCreateScenario = vi.fn().mockRejectedValue({
      data: {
        code: "guest_sharing_requires_sign_in",
        message: "Sign up to share",
      },
    });
    const onApplyStudySurfaces = vi.fn();
    renderFlow(onCreateScenario, vi.fn(), onApplyStudySurfaces);
    createStudy();
    expect(
      await screen.findByRole("dialog", { name: "Sign up to share" }),
    ).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
    expect(onApplyStudySurfaces).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByTestId("user-testing-create-save")).toBeEnabled();
    fireEvent.click(screen.getByTestId("user-testing-create-save"));
    await waitFor(() => expect(onCreateScenario).toHaveBeenCalledTimes(2));
    expect(onCreateScenario.mock.calls[1]).toEqual(
      onCreateScenario.mock.calls[0],
    );
  });
});

describe("nextStudyName", () => {
  it("starts at Study 1 in a project with no studies", () => {
    expect(nextStudyName([])).toBe("Study 1");
  });

  it("counts past the highest N, not into a gap", () => {
    expect(
      nextStudyName([
        { name: "Study 1", environmentId: "env-1" },
        { name: "study 4", environmentId: "env-1" },
        { name: "Checkout flow", environmentId: "env-2" },
      ]),
    ).toBe("Study 5");
  });

  it("reads a Study N the way the backend folds names", () => {
    // Surrounding space and case are what `normalizeStudyName` folds, so the
    // counter has to see "  STUDY 2  " as 2 — or it would suggest a name the
    // backend refuses.
    expect(
      nextStudyName([
        { name: "Study 1", environmentId: "env-1" },
        { name: "  STUDY 2  ", environmentId: "env-1" },
      ]),
    ).toBe("Study 3");
  });

  it("skips an N too large to count past, instead of hanging", () => {
    // Past MAX_SAFE_INTEGER, N + 1 rounds back to N: a loop looking for a free
    // "Study N" froze the create page there.
    expect(
      nextStudyName([
        { name: "Study 3", environmentId: "env-1" },
        { name: "Study 9007199254740992", environmentId: "env-1" },
        { name: "Study 10000000000000000", environmentId: "env-1" },
      ]),
    ).toBe("Study 4");
  });
});

describe("takenStudyNames", () => {
  it("reserves only environment-backed names, compared the backend's way", () => {
    const taken = takenStudyNames([
      { name: "  MCPJam ", environmentId: "env-1" },
      { name: "Legacy", environmentId: null },
    ]);
    expect(taken.has("mcpjam")).toBe(true);
    // Host-backed rows are not in the backend's uniqueness check.
    expect(taken.has("legacy")).toBe(false);
  });
});

/**
 * The backend refuses a taken name only at Create — after the creator has
 * pressed Continue and written the task list. The project's study list is
 * already on the client, so the same answer is given while they type.
 */
describe("UserTestingScenarioCreateFlow — a taken name, said while typing", () => {
  beforeEach(() => {
    scenarioListState.scenarios = [
      { name: "MCPJam", environmentId: "env-1" },
      { name: "Study 1", environmentId: "env-1" },
    ];
  });

  it("suggests a name the project does not use yet", () => {
    renderFlow();

    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Study 2",
    );
    expect(
      screen.queryByTestId("user-testing-create-name-taken"),
    ).not.toBeInTheDocument();
  });

  it("flags a taken name as soon as it is typed, ignoring case and spaces", () => {
    renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "  mcpjam " },
    });

    expect(
      screen.getByTestId("user-testing-create-name-taken"),
    ).toHaveTextContent(/already exists in this project/i);
    expect(screen.getByTestId("user-testing-create-name")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("clears the flag once the name is free again", () => {
    renderFlow();
    const field = screen.getByTestId("user-testing-create-name");

    fireEvent.change(field, { target: { value: "MCPJam" } });
    fireEvent.change(field, { target: { value: "MCPJam round 2" } });

    expect(
      screen.queryByTestId("user-testing-create-name-taken"),
    ).not.toBeInTheDocument();
  });

  it("waits for the study list before Continue carries a name", () => {
    // Until the list answers, a taken name reads as free.
    scenarioListState.isLoading = true;
    renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "MCPJam" },
    });
    goToTasks();

    expect(onTasksStep()).toBe(false);
  });

  it("rechecks the name at Create, against the list as it stands then", async () => {
    // Free at Continue, taken by the time Create is pressed.
    scenarioListState.scenarios = [];
    const onCreateScenario = vi.fn();
    const { rerender } = render(
      <UserTestingScenarioCreateFlow
        projectId="p1"
        onCancel={vi.fn()}
        onCreateEnvironment={vi.fn()}
        onCreateScenario={onCreateScenario}
        onApplyStudySurfaces={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "Pricing study" },
    });
    goToTasks();
    expect(onTasksStep()).toBe(true);

    scenarioListState.scenarios = [
      { name: "Pricing study", environmentId: "env-9" },
    ];
    rerender(
      <UserTestingScenarioCreateFlow
        projectId="p1"
        onCancel={vi.fn()}
        onCreateEnvironment={vi.fn()}
        onCreateScenario={onCreateScenario}
        onApplyStudySurfaces={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("user-testing-create-save"));

    expect(onCreateScenario).not.toHaveBeenCalled();
    expect(
      await screen.findByTestId("user-testing-create-name-taken"),
    ).toHaveTextContent(/already exists in this project/i);
    expect(screen.getByTestId("user-testing-create-name")).toHaveValue(
      "Pricing study",
    );
  });

  it("will not carry a taken name past Continue", () => {
    const { onCreateScenario } = renderFlow();

    fireEvent.change(screen.getByTestId("user-testing-create-name"), {
      target: { value: "MCPJam" },
    });
    goToTasks();

    expect(onTasksStep()).toBe(false);
    expect(onCreateScenario).not.toHaveBeenCalled();
  });
});
