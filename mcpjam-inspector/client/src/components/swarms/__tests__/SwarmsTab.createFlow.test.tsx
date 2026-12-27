/** Swarm creation preserves targets, billing gates, and partial launch progress. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Predicate } from "@/shared/eval-matching";
import type { ModelDefinition } from "@/shared/types";
import { SWARM_DESCRIPTION_MAX_CHARS } from "@/shared/swarm-description";
import {
  SwarmGenerateError,
  type LaunchSwarmRunArgs,
  type SwarmRunLaunchView,
} from "@/lib/swarm-api";
import type { LaunchRecordView } from "@/shared/swarm-launch";
import { WebApiError } from "@/lib/apis/web/base";

vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
/** What the judge picker on Confirm can offer; empty unless a case says so. */
const { availableModelsRef } = vi.hoisted(() => ({
  availableModelsRef: { current: [] as ModelDefinition[] },
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: availableModelsRef.current }),
}));

/** What `swarmRuns:getSwarmRun` answers; undefined is still loading. */
const { swarmRunViewRef } = vi.hoisted(() => ({
  swarmRunViewRef: {
    current: undefined as SwarmRunLaunchView | null | undefined,
  },
}));

/** Swarms and environments have separate flags; test both combinations. */
const { environmentsFlagRef } = vi.hoisted(() => ({
  environmentsFlagRef: { current: true as boolean | undefined },
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => environmentsFlagRef.current === true,
  useProjectEnvironmentsEnabledState: () => environmentsFlagRef.current,
}));

vi.mock("@/hooks/useSkillsEnabled", () => ({
  useSkillsEnabled: () => false,
  useSkillsEnabledState: () => false,
}));

vi.mock("@/hooks/useComputersEnabled", () => ({
  useComputersEnabled: () => false,
  useComputersEnabledState: () => false,
}));

vi.mock("@/hooks/useSandboxImages", () => ({
  useSandboxImages: () => [],
}));

/** Defaults omit serverCount: unknown enrollment must not read as zero. */
const { hostsRef, projectServersRef } = vi.hoisted(() => ({
  hostsRef: {
    current: [
      { hostId: "host-1", name: "Claude" },
      { hostId: "host-2", name: "Cursor" },
    ] as Array<{ hostId: string; name: string; serverCount?: number; runtime?: string }>,
  },
  projectServersRef: {
    current: [] as Array<{
      _id: string;
      name: string;
      command?: string;
      url?: string;
    }>,
  },
}));

vi.mock("@/hooks/useClients", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useClients")>()),
  useHost: () => ({ host: null, isLoading: false }),
  useHostList: () => ({
    hosts: hostsRef.current,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-previewed-client-id", () => ({
  usePreviewedHostId: () => [null, vi.fn()] as const,
}));

vi.mock("@/hooks/use-previewed-environment-id", () => ({
  usePreviewedEnvironmentId: () => [null, vi.fn()] as const,
}));

vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: () => <div data-testid="server-group-picker" />,
}));

vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="create-host-dialog" /> : null,
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
  useDbUserBootstrapStatus: () => ({
    isUserReady: true,
    isEnsuringUser: false,
  }),
}));

const { workOsUserRef } = vi.hoisted(() => ({
  workOsUserRef: {
    current: { id: "user-1", email: "user-1@example.com" } as {
      id: string;
      email: string;
    } | null,
  },
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    user: workOsUserRef.current,
  }),
}));

const {
  createEnvironmentMock,
  ensureAdhocEnvironmentsMock,
  environmentsRef,
  setInsightsTuningMock,
  insightsTuningRef,
} = vi.hoisted(() => ({
  createEnvironmentMock: vi.fn(),
  ensureAdhocEnvironmentsMock: vi.fn(),
  setInsightsTuningMock: vi.fn().mockResolvedValue(undefined),
  /** What `getSwarmInsightsTuning` returns; a ref so a case can re-point it. */
  insightsTuningRef: {
    current: {
      tuning: { maxClusters: 8, minSeparation: 0.15, linkThreshold: 0.78 },
      source: "defaults",
    } as { tuning: Record<string, number>; source: string } | undefined,
  },
  environmentsRef: {
    current: [] as Array<{
      environmentId: string;
      projectId: string;
      name: string;
      hostId: string;
      revision: number;
      serverAttachmentId?: string;
    }>,
  },
}));

vi.mock("@/hooks/useProjectEnvironments", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/useProjectEnvironments")>();
  return {
    ...actual,
    useCreateProjectEnvironment: () => createEnvironmentMock,
    useEnsureAdhocEnvironments: () => ensureAdhocEnvironmentsMock,
    // Honours `includeAdhoc` the way the real hook does: nameless rows are
    // ad-hoc and hidden unless a caller opts in. Ignoring the option let a
    // caller that NEEDS ad-hoc rows look correct in tests while getting none
    // of them in the app.
    useProjectEnvironments: (
      _projectId: unknown,
      options?: { includeAdhoc?: boolean },
    ) =>
      options?.includeAdhoc
        ? environmentsRef.current
        : environmentsRef.current.filter(
            (row: { name?: string }) => (row.name ?? "").trim().length > 0,
          ),
  };
});

let environments: typeof environmentsRef.current | undefined =
  environmentsRef.current;

let existingPersonas: Array<Record<string, unknown>> = [];
let personaJourneys: Array<Record<string, unknown>> = [];

vi.mock("@/components/swarms/use-journey-run-stream", () => ({
  useJourneyRunStream: () => ({
    sessions: {},
    cellStatus: {},
    runComplete: false,
    connected: false,
    error: null,
  }),
  liveSessionTrace: () => null,
  swarmCellKey: (targetKey: string, sessionIndex: number) =>
    `${targetKey}:${sessionIndex}`,
}));

vi.mock("convex/react", () => ({
  useQuery: (name: string | FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    if (typeof name !== "string") {
      return getFunctionName(name) === "swarmRuns:getSwarmRun"
        ? swarmRunViewRef.current
        : undefined;
    }
    switch (name) {
      case "personas:listPersonas":
        return existingPersonas;
      case "journeys:listJourneysByPersona":
        return personaJourneys;
      case "journeyRuns:getJourneyRun":
        // Running step resolves the launched run by id; undefined = loading.
        // Tests that need live cells can stub a concrete run here.
        return null;
      case "hosts:listHosts":
        return [
          { hostId: "host-1", name: "Claude" },
          { hostId: "host-2", name: "Cursor" },
        ];
      case "projectEnvironments:listEnvironments":
        return environments;
      case "chatSessions:getSwarmInsightsTuning":
        return insightsTuningRef.current;
      default:
        return undefined;
    }
  },
  useMutation: (name: string) => {
    if (name === "swarms:createSwarm") return createSwarmMock;
    if (name === "personas:createPersona") return createPersonaMock;
    if (name === "journeys:createJourney") return createJourneyMock;
    if (name === "journeys:updateJourney") return updateJourneyMock;
    if (name === "personas:updatePersona") return updatePersonaMock;
    if (name === "projectEnvironments:createEnvironment") {
      return createEnvironmentMock;
    }
    if (name === "chatSessions:setSwarmInsightsTuning") {
      return setInsightsTuningMock;
    }
    return vi.fn().mockResolvedValue(undefined);
  },
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
  useConvexAuth: () => ({ isAuthenticated: true }),
  useConvex: () => ({ query: convexQueryMock }),
  // The credit balance (Continue's out-of-credits gate): not loaded here.
  useQueries: () => ({}),
}));

vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: [
      { _id: "att-default", name: "Servers", serverIds: ["srv-1"] },
    ],
    isLoading: false,
  }),
  useProjectServers: () => ({
    servers: projectServersRef.current,
    isLoading: false,
  }),
  useDbUserReady: () => true,
}));

const generateSwarmPersonaBatchMock = vi.fn();
const launchSwarmRunMock = vi.fn();
const fundingPreviewMock = vi.fn();

vi.mock("@/lib/swarm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swarm-api")>();
  return {
    ...actual,
    launchSwarmRun: (...args: unknown[]) => launchSwarmRunMock(...args),
    fetchSwarmFundingPreview: (...args: unknown[]) =>
      fundingPreviewMock(...args),
    generateSwarmPersonaBatch: (...args: unknown[]) =>
      generateSwarmPersonaBatchMock(...args),
  };
});

vi.mock("@/components/swarms/SwarmsSessionsPanel", () => ({
  SwarmsSessionsPanel: () => <div data-testid="sessions-panel" />,
}));

vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: () => null,
}));

vi.mock("@/lib/scenario-session", () => ({
  getShareableAppOrigin: () => "https://app.test",
}));

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));
// The create flow is entered and left by NAVIGATION now (`/swarms/new`), not
// by in-page state, so the entry/exit assertions need the navigate call.
vi.mock("@/lib/app-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/app-navigation")>();
  return { ...actual, useAppNavigate: () => navigateMock };
});

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const createSwarmMock = vi.fn();
// The launch preflight (`projectEnvironments:resolveEnvironmentForLaunch`)
// goes through `useConvex().query`; resolves a runnable target by default.
const convexQueryMock = vi.fn();
const createPersonaMock = vi.fn();
const createJourneyMock = vi.fn();
const updateJourneyMock = vi.fn();
const updatePersonaMock = vi.fn();

import { SwarmsTab } from "../SwarmsTab";
import {
  readLastSwarmDescribeSetup,
  readNewSwarmFlowDraft,
  saveLastSwarmDescribeSetup,
} from "../new-swarm-flow-draft";
import { emptyComposerState } from "@/components/environment-composer/environment-stack";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";

/**
 * The create flow under the provider the app mounts it under: Confirm's judge
 * picker shows the chosen model's provider logo, which reads the theme.
 */
function createFlowTab(isAuthenticated = true) {
  return (
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      <SwarmsTab
        projectId="proj-1"
        isAuthenticated={isAuthenticated}
        createFlow
      />
    </PreferencesStoreProvider>
  );
}
// Real classes (the `swarm-api` mock spreads the original), so the
// `instanceof` branches the refusal handling turns on are the ones under test.
import { LaunchJourneyRunError, LaunchSwarmRunError } from "@/lib/swarm-api";
import { toast } from "@/lib/toast";
import {
  startedSwarmLaunch,
  swarmLaunchRecord,
  type TestLaunchGoal,
} from "./swarms-tab-test-helpers";

/**
 * Attach an existing persona.
 *
 * The list moved behind "Add existing personas" (BB-121), so the popover has to
 * be opened first. It stays open across a multi-select, hence the guard rather
 * than an unconditional click — a second click would close it.
 */
function pickExistingPersona(name: RegExp) {
  if (!screen.queryByRole("checkbox", { name })) {
    fireEvent.click(screen.getByTestId("new-swarm-add-existing-personas"));
  }
  fireEvent.click(screen.getByRole("checkbox", { name }));
}

// jsdom's File has no `text()`; browsers do. Give the fixtures one.
function textFile(content: string, name: string): File {
  return Object.assign(new File([content], name), {
    text: async () => content,
  });
}

let rendered: ReturnType<typeof render>;

function openDescribe() {
  // `/swarms/new` is what opens the flow — mount it the way the router does.
  rendered = render(createFlowTab());
}

/** The last request New Swarm sent to the server launch. */
function lastLaunch(): LaunchSwarmRunArgs {
  return launchSwarmRunMock.mock.calls.at(-1)![0] as LaunchSwarmRunArgs;
}

const launchedGoal = (goalId: string) =>
  lastLaunch().goals?.find((goal) => goal.goalId === goalId);

/** The server's launch as `swarmRuns:getSwarmRun` pushes it to the page. */
function pushSwarmRun(launch: LaunchRecordView) {
  swarmRunViewRef.current = { swarmRunId: launch.swarmRunId, launch };
  rendered.rerender(createFlowTab());
}

/** A 202 whose launch is still starting its goals. */
function launchingReply(goals: TestLaunchGoal[]) {
  return { swarmRunId: "sr_test", launch: swarmLaunchRecord(goals, "launching") };
}

/** A launch refused with nothing started, as the client throws it. */
function refusedLaunch(
  status: number,
  message: string,
  extra: {
    code?: string;
    details?: unknown;
    launch?: LaunchRecordView;
    limitDialogRaised?: boolean;
  } = {},
) {
  return new LaunchSwarmRunError(
    new LaunchJourneyRunError(
      status,
      message,
      extra.limitDialogRaised ?? false,
      extra.code,
      extra.details,
    ),
    extra.launch,
  );
}

function submitLaunchEnabled() {
  return !(screen.getByTestId("new-swarm-launch") as HTMLButtonElement)
    .disabled;
}

/**
 * A failed launch returns to a freshly mounted Confirm whose goals now exist,
 * so Start swarm stays disabled until that mount's funding preview lands. The
 * alert renders before the preview does, and a click in between hits a
 * disabled button and launches nothing.
 */
async function waitForRetryEnabled() {
  await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
}

function fillDescribe(text = "Support agents answering refunds") {
  fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
    target: { value: text },
  });
}

function editReviewedPersona(choice?: HTMLElement) {
  if (choice) fireEvent.click(choice);
  fireEvent.click(
    within(screen.getByTestId("new-swarm-persona-summary")).getByRole("button", {
      name: /^(edit|view) /i,
    }),
  );
}

function seedLastUsedEnvironments() {
  saveLastSwarmDescribeSetup("proj-1", "user-1", {
    description: "",
    reusedIds: [],
    targetState: {
      ...emptyComposerState(),
      environmentIds: environmentsRef.current.map((row) => row.environmentId),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  convexQueryMock.mockResolvedValue({
    effectiveModelId: "anthropic/claude-haiku-4.5",
    modelSource: "host",
  });
  environmentsFlagRef.current = true;
  workOsUserRef.current = { id: "user-1", email: "user-1@example.com" };
  availableModelsRef.current = [];
  // The flow now mirrors its resumable state into sessionStorage, so a leftover
  // draft would otherwise resume the previous case's slate.
  sessionStorage.clear();
  localStorage.clear();
  hostsRef.current = [
    { hostId: "host-1", name: "Claude" },
    { hostId: "host-2", name: "Cursor" },
  ];
  projectServersRef.current = [];
  existingPersonas = [];
  personaJourneys = [];
  // Ad-hoc rows carry NO name — the shape the flag-on path has to cope with.
  ensureAdhocEnvironmentsMock.mockImplementation(
    async (args: { stacks: Array<{ hostId: string }> }) =>
      args.stacks.map((stack) => ({
        environment: {
          environmentId: `adhoc-${stack.hostId}`,
          projectId: "proj-1",
          hostId: stack.hostId,
          origin: "adhoc",
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
        },
        created: true,
      })),
  );
  createEnvironmentMock.mockImplementation(
    async (args: { hostId: string; name: string }) => ({
      environmentId: `created-${args.hostId}`,
      projectId: "proj-1",
      name: args.name,
      hostId: args.hostId,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  environmentsRef.current = [
    {
      environmentId: "env-1",
      projectId: "proj-1",
      name: "Prod-like",
      hostId: "host-1",
      serverAttachmentId: "att-default",
      revision: 1,
    },
    {
      environmentId: "env-2",
      projectId: "proj-1",
      name: "Amazon",
      hostId: "host-2",
      serverAttachmentId: "att-default",
      revision: 1,
    },
  ];
  environments = environmentsRef.current;
  let personaSeq = 0;
  let journeySeq = 0;
  createSwarmMock.mockImplementation(async () => ({ _id: "swarm-1" }));
  createPersonaMock.mockImplementation(async () => ({
    _id: `persona-${++personaSeq}`,
  }));
  createJourneyMock.mockImplementation(async () => ({
    _id: `journey-${++journeySeq}`,
  }));
  launchSwarmRunMock.mockImplementation(async (request: LaunchSwarmRunArgs) =>
    startedSwarmLaunch(request),
  );
  swarmRunViewRef.current = undefined;
  // Sponsorship does not apply unless a case says so: every other case here is
  // the launch exactly as it was before sponsored conversations existed.
  fundingPreviewMock.mockReset().mockResolvedValue({
    supported: false,
    remaining: 0,
    granted: 0,
    runs: [],
  });
  updateJourneyMock.mockResolvedValue(undefined);
  updatePersonaMock.mockResolvedValue(undefined);
  generateSwarmPersonaBatchMock.mockResolvedValue({
    personas: [
      {
        persona: { name: "Refund Chaser", role: "Support agent", notes: "n1" },
        journeys: [{ name: "Refund a charge", goal: "Refund the charge" }],
      },
      {
        persona: { name: "Billing Dev", role: "Engineer wiring billing" },
        journeys: [{ goal: "Wire up the subscription webhook" }],
      },
    ],
  });
});

describe("SwarmsTab — New swarm create flow", () => {
  it("reaches the create flow by its own route, and Cancel leaves it with a confirming toast", () => {
    // A linkable route rather than in-page state, so the browser back button
    // exits the flow and a reload doesn't drop the user back on the list.
    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    // The empty state's own button, not the header's. This project has no
    // personas, and since REEV-6 the header offers creation only once the list
    // has something in it, so this is the button an empty project actually
    // shows. The assertion is unchanged: whichever button you press, creation
    // is a route, not an in-page state flip.
    fireEvent.click(
      within(screen.getByTestId("swarms-empty-hero")).getByRole("button", {
        name: /^create new swarm$/i,
      }),
    );
    expect(navigateMock).toHaveBeenCalledWith("/swarms/new");
    // Still on the list: navigation is what swaps the view, not a state flip.
    expect(
      screen.queryByTestId("new-swarm-create-flow"),
    ).not.toBeInTheDocument();

    cleanup();
    navigateMock.mockClear();
    openDescribe();

    expect(screen.getByTestId("new-swarm-create-flow")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Create a swarm",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("swarms-tab-header-chrome"),
    ).not.toBeInTheDocument();

    // Type something so there is a real draft to discard — the toast is gated
    // on that (the untouched-exit case is pinned in its own test below).
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));

    expect(navigateMock).toHaveBeenCalledWith("/swarms");
    // BB-64: leaving silently read as "did my click register?" — the toast is
    // the acknowledgement. It promises only the draft (info, not success). The
    // back-link exit is the other call site; the launch test pins that it never
    // fires when a run actually launches.
    expect(toast.info).toHaveBeenCalledWith("New swarm draft discarded");
  });

  it("says nothing when an untouched flow is cancelled — no draft, no discard notice", () => {
    openDescribe();
    // Straight to the exit, nothing typed or picked: there is no draft, so a
    // "discarded" notice would announce something that never happened. Same
    // dirtiness gate the sibling discard toast uses in new-swarm-confirm-step.
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));

    expect(navigateMock).toHaveBeenCalledWith("/swarms");
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("keeps the action disabled until there is something to act on, and says why", () => {
    openDescribe();
    const submit = screen.getByTestId("new-swarm-continue");
    expect(submit).toBeDisabled();
    expect(screen.getByText(/describe your users to continue/i)).toBeVisible();

    // Targets are auto-seeded; a description is the remaining gate for generate.
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveTextContent("Continue");
    expect(
      screen.queryByTestId("new-swarm-continue-hint"),
    ).not.toBeInTheDocument();
  });

  it("counts the description against its cap and blocks Continue past it", () => {
    openDescribe();
    const submit = screen.getByTestId("new-swarm-continue");
    const input = screen.getByTestId("new-swarm-describe-input");
    const count = screen.getByTestId("new-swarm-describe-count");
    const cap = SWARM_DESCRIPTION_MAX_CHARS.toLocaleString();
    expect(count).toHaveTextContent(`0 / ${cap}`);

    // Well past the old 2,000 — the multi-persona research this is sized for.
    fireEvent.change(input, {
      target: { value: "x".repeat(SWARM_DESCRIPTION_MAX_CHARS) },
    });
    expect(count).toHaveTextContent(`${cap} / ${cap}`);
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(submit).not.toBeDisabled();

    // One over, surrounding whitespace aside: trimmed like the route trims it.
    fireEvent.change(input, {
      target: { value: `  ${"x".repeat(SWARM_DESCRIPTION_MAX_CHARS + 1)}  ` },
    });
    expect(count).toHaveTextContent(
      `${(SWARM_DESCRIPTION_MAX_CHARS + 1).toLocaleString()} / ${cap}`,
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(submit).toBeDisabled();
    expect(screen.getByTestId("new-swarm-continue-hint")).toHaveTextContent(
      `Shorten the description to ${cap} characters to continue.`,
    );
  });

  it("attaches .txt and .md files from the picker, text area, and footer", async () => {
    openDescribe();
    const input = screen.getByTestId(
      "new-swarm-describe-input",
    ) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Typed first." } });

    fireEvent.change(screen.getByTestId("new-swarm-describe-file-input"), {
      target: { files: [textFile("Persona: Maya.", "research.md")] },
    });
    await waitFor(() =>
      expect(input.value).toBe("Typed first.\n\nPersona: Maya."),
    );

    fireEvent.drop(input, {
      dataTransfer: {
        types: ["Files"],
        files: [textFile("Persona: Dev.", "more.txt")],
      },
    });
    await waitFor(() =>
      expect(input.value).toBe(
        "Typed first.\n\nPersona: Maya.\n\nPersona: Dev.",
      ),
    );
    fireEvent.drop(screen.getByTestId("new-swarm-describe-count"), {
      dataTransfer: {
        types: ["Files"],
        files: [textFile("Persona: Alex.", "footer.txt")],
      },
    });
    await waitFor(() =>
      expect(input.value).toBe(
        "Typed first.\n\nPersona: Maya.\n\nPersona: Dev.\n\nPersona: Alex.",
      ),
    );
    expect(screen.queryByTestId("new-swarm-describe-attach-error")).toBeNull();
  });

  it("holds Continue until an attached file has been read", async () => {
    openDescribe();
    const submit = screen.getByTestId("new-swarm-continue");
    const input = screen.getByTestId(
      "new-swarm-describe-input",
    ) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Typed first." } });
    expect(submit).not.toBeDisabled();

    let finishRead!: (text: string) => void;
    const slowFile = Object.assign(new File(["x"], "slow.md"), {
      text: () => new Promise<string>((resolve) => (finishRead = resolve)),
    });
    fireEvent.change(screen.getByTestId("new-swarm-describe-file-input"), {
      target: { files: [slowFile] },
    });
    await waitFor(() => expect(submit).toBeDisabled());
    expect(screen.getByTestId("new-swarm-continue-hint")).toHaveTextContent(
      "Reading the attached file…",
    );

    finishRead("Persona: Maya.");
    await waitFor(() => expect(submit).not.toBeDisabled());
    expect(input.value).toBe("Typed first.\n\nPersona: Maya.");
  });

  it("refuses an unsupported file with an inline error and keeps the draft", async () => {
    openDescribe();
    const input = screen.getByTestId(
      "new-swarm-describe-input",
    ) as HTMLTextAreaElement;
    fireEvent.drop(input, {
      dataTransfer: {
        types: ["Files"],
        files: [textFile("binary", "research.docx")],
      },
    });
    expect(
      await screen.findByTestId("new-swarm-describe-attach-error"),
    ).toHaveTextContent("Only .txt and .md files are supported.");
    expect(input.value).toBe("");
  });

  it("auto-seeds the first named environment on open", () => {
    openDescribe();
    expect(screen.queryByTestId("new-swarm-environments-picker")).toBeNull();
    expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent(
      /claude/i,
    );
    expect(screen.queryByText(/grounded on/i)).not.toBeInTheDocument();
  });

  it("waits for named environment defaults before seeding or remembering a target", async () => {
    environmentsFlagRef.current = undefined;
    openDescribe();
    expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent(
      /no clients/i,
    );
    fillDescribe();
    expect(screen.getByTestId("new-swarm-continue")).toBeDisabled();

    environmentsFlagRef.current = true;
    rendered.rerender(createFlowTab());
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    expect(
      readLastSwarmDescribeSetup("proj-1", "user-1")?.targetState.environmentIds,
    ).toEqual(["env-1"]);
  });

  it("seeds the named default on a fresh visit after a reuse-only setup without a target", async () => {
    environmentsFlagRef.current = undefined;
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    fireEvent.click(screen.getByRole("button", { name: /^back to describe$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));

    rendered.unmount();
    environmentsFlagRef.current = true;
    openDescribe();
    expect(screen.getByTestId("new-swarm-attached-personas")).toHaveTextContent(
      "Ana",
    );
    expect(
      readNewSwarmFlowDraft("proj-1", "user-1")?.targetState.environmentIds,
    ).toEqual(["env-1"]);
  });

  it("keeps the remembered environment on Continue while the list loads", async () => {
    saveLastSwarmDescribeSetup("proj-1", "user-1", {
      description: "",
      reusedIds: [],
      targetState: { ...emptyComposerState(), environmentIds: ["env-2"] },
    });
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    environments = undefined;
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(
      readLastSwarmDescribeSetup("proj-1", "user-1")?.targetState.environmentIds,
    ).toEqual(["env-2"]);
    fireEvent.click(screen.getByRole("button", { name: /^back to describe$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    rendered.unmount();
    environments = environmentsRef.current;
    openDescribe();
    expect(
      readNewSwarmFlowDraft("proj-1", "user-1")?.targetState.environmentIds,
    ).toEqual(["env-2"]);
  });

  it("prefills the last Describe submission and resumes later edits from the draft", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    environmentsRef.current.reverse();
    openDescribe();
    fillDescribe("Shoppers checking their order status");
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-confirm-step");

    rendered.unmount();
    sessionStorage.clear();
    environmentsRef.current.reverse();
    environmentsFlagRef.current = undefined;
    openDescribe();
    expect(screen.getByRole("textbox", { name: "User description" })).toHaveValue(
      "Shoppers checking their order status",
    );
    expect(screen.getByTestId("new-swarm-attached-personas")).toHaveTextContent(
      "Ana",
    );
    expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent(
      /cursor/i,
    );
    expect(screen.queryByTestId("new-swarm-environments-picker")).toBeNull();
    expect(screen.getByTestId("new-swarm-continue")).toBeEnabled();
    environmentsFlagRef.current = true;
    rendered.rerender(createFlowTab());
    expect(
      readNewSwarmFlowDraft("proj-1", "user-1")?.targetState.environmentIds,
    ).toEqual(["env-2"]);
    expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent(
      /cursor/i,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove Ana" }));
    fillDescribe("");
    const picker = screen.getByTestId("new-swarm-clients-picker");
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    rendered.unmount();
    openDescribe();
    expect(screen.getByRole("textbox", { name: "User description" })).toHaveValue(
      "",
    );
    expect(
      screen.queryByTestId("new-swarm-attached-personas"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent(
      /no clients/i,
    );

    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    rendered.unmount();
    openDescribe();
    expect(screen.getByRole("textbox", { name: "User description" })).toHaveValue(
      "Shoppers checking their order status",
    );
  });

  // The two sources used to be labelled "Optional" each, so a user with an
  // untouched form faced a disabled Continue with nothing claiming to be
  // required. The pair is the choice; the button's blocker names itself.
  it("labels the two persona sources as one required choice, and points Continue at its blocker", () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();

    // One label covers both sources and carries the required marker, so an
    // untouched form no longer shows a disabled Continue with nothing on
    // screen claiming to be required.
    expect(
      screen.getByRole("heading", { name: /how do you want to add users/i }),
    ).toBeVisible();
    expect(screen.queryByText(/optional/i)).not.toBeInTheDocument();

    const submit = screen.getByTestId("new-swarm-continue");
    const hint = screen.getByTestId("new-swarm-continue-hint");
    expect(submit).toBeDisabled();
    expect(hint).toBeVisible();
    expect(hint).toHaveTextContent(/describe your users, or pick a persona/i);
    expect(submit).toHaveAttribute(
      "aria-describedby",
      "new-swarm-continue-hint",
    );
  });

  // Missing and unreachable selections must be rejected before any write.
  it("refuses to continue when the target has no servers, and names the reason", () => {
    hostsRef.current = [
      { hostId: "host-1", name: "Claude", serverCount: 0 },
      { hostId: "host-2", name: "Cursor", serverCount: 0 },
    ];
    environmentsRef.current = environmentsRef.current.map((env) => ({
      ...env,
      serverAttachmentId: undefined,
    }));
    environments = environmentsRef.current;
    openDescribe();
    fillDescribe();

    expect(screen.getByTestId("new-swarm-continue")).toBeDisabled();
    const block = screen.getByTestId("new-swarm-server-unreachable");
    expect(block).toHaveTextContent(/prod-like has no servers to run against/i);
    // BB-63 G1: nothing is attached yet, so this is a setup step — not an
    // alarm about something the user broke.
    expect(block).toHaveAttribute("data-tone", "guidance");
    // BB-63 G2: name what is missing instead of ordering a fix.
    expect(screen.getByText(/pick a server to continue/i)).toBeVisible();
    // BB-63: an empty project cannot be fixed on this screen, so the one
    // navigation that does fix it is a click rather than a sentence.
    expect(
      screen.getByRole("button", { name: /connect a server/i }),
    ).toBeVisible();
    expect(createSwarmMock).not.toHaveBeenCalled();
  });

  it("refuses to continue when the target's only server is local-only", () => {
    hostsRef.current = [
      { hostId: "host-1", name: "Claude", serverCount: 1 },
      { hostId: "host-2", name: "Cursor", serverCount: 1 },
    ];
    projectServersRef.current = [
      { _id: "srv-1", name: "Fetch", command: "uvx" },
    ];
    openDescribe();
    fillDescribe();

    expect(screen.getByTestId("new-swarm-continue")).toBeDisabled();
    const notice = screen.getByTestId("new-swarm-server-unreachable");
    expect(notice).toHaveTextContent(/has servers this run can't reach/i);
    expect(notice).toHaveTextContent(/Fetch/);
  });

  it("continues when the target's server is cloud-reachable", () => {
    hostsRef.current = [
      { hostId: "host-1", name: "Claude", serverCount: 1 },
      { hostId: "host-2", name: "Cursor", serverCount: 1 },
    ];
    projectServersRef.current = [
      { _id: "srv-1", name: "Notion", url: "https://mcp.notion.com/mcp" },
    ];
    openDescribe();
    fillDescribe();

    expect(screen.getByTestId("new-swarm-continue")).not.toBeDisabled();
    expect(
      screen.queryByTestId("new-swarm-server-unreachable"),
    ).not.toBeInTheDocument();
  });

  it("lets a returning user continue on personas alone — no description, no environment, no generation", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    openDescribe();

    const submit = screen.getByTestId("new-swarm-continue");
    expect(submit).toBeDisabled();
    expect(
      screen.getByText(/describe your users, or pick a persona/i),
    ).toBeVisible();
    expect(screen.getByTestId("new-swarm-describe-step")).toBeInTheDocument();

    pickExistingPersona(/include ana/i);
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveTextContent("Continue");
    expect(screen.getByText(/1 persona selected/i)).toBeVisible();

    fireEvent.click(submit);

    // Straight to Confirm with no model call and nothing to create.
    await screen.findByTestId("new-swarm-reused-personas");
    expect(generateSwarmPersonaBatchMock).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("new-swarm-proposed-personas"),
    ).not.toBeInTheDocument();

    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(createPersonaMock).not.toHaveBeenCalled();
    expect(createJourneyMock).not.toHaveBeenCalled();
    expect(lastLaunch().goals?.map((goal) => goal.goalId)).toEqual([
      "j-existing",
    ]);
    await screen.findByTestId("new-swarm-running-step");
  });

  it("returns to Describe when its stepper step is clicked from Confirm", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    fireEvent.click(
      screen.getByRole("button", { name: /^back to describe$/i }),
    );

    expect(screen.getByTestId("new-swarm-describe-step")).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-reused-personas"),
    ).not.toBeInTheDocument();
  });

  it("drops a failed launch's error when Back returns to Describe", async () => {
    // The error belongs to the attempt the user just left. Describe renders
    // `errorMessage` too, so keeping it makes the step the user landed on look
    // like it failed — and nothing on Describe can dismiss it.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    launchSwarmRunMock.mockRejectedValue(new Error("Launch was rejected"));
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no runs were launched/i,
    );

    fireEvent.click(screen.getByRole("button", { name: /^back$/i }));

    expect(screen.getByTestId("new-swarm-describe-step")).toBeInTheDocument();
    expect(
      screen.queryByText(/no runs were launched/i),
    ).not.toBeInTheDocument();
  });

  it("expands persona detail inline from a compact card", async () => {
    existingPersonas = [
      {
        _id: "p-1",
        personaId: "p1",
        name: "Ana",
        role: "Ops",
        notes: "Closes the books monthly.",
      },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(
      screen.queryByTestId("new-swarm-persona-detail"),
    ).not.toBeInTheDocument();

    editReviewedPersona();

    const detail = await screen.findByTestId("new-swarm-persona-detail");
    expect(within(detail).getByText(/use cases & context/i)).toBeVisible();
    // Every field is a control now (BB-122) — the goal and the context read
    // back as values, not as text nodes.
    expect(within(detail).getByLabelText("Goal")).toHaveValue("Reconcile");
    expect(
      within(detail).getByDisplayValue(/closes the books monthly/i),
    ).toBeVisible();
  });

  it("edits an existing persona's goal in place and saves it explicitly", async () => {
    existingPersonas = [
      {
        _id: "p-1",
        personaId: "p1",
        name: "Ana",
        role: "Ops",
        notes: "Closes the books monthly.",
      },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile every payout against the ledger and flag mismatches",
        hostIds: ["host-1"],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");

    // The field carried the journey's card label — its name, or a goal cut to
    // 48 characters — so editing a named journey wrote text derived from the
    // name into `goal` and the panel still showed the unchanged name: the edit
    // read as lost while the real goal was quietly replaced (UTSC-36).
    const goalField = within(detail).getByLabelText("Goal");
    expect(goalField).toHaveValue(
      "Reconcile every payout against the ledger and flag mismatches",
    );

    const save = within(detail).getByTestId("new-swarm-persona-save");
    fireEvent.change(goalField, {
      target: {
        value: "Reconcile every payout against the ledger and open a ticket",
      },
    });
    expect(navigateMock).not.toHaveBeenCalledWith("/swarms?persona=p-1");

    fireEvent.click(save);

    await vi.waitFor(() => {
      expect(updateJourneyMock).toHaveBeenCalled();
    });
    expect(updateJourneyMock.mock.calls[0][0]).toMatchObject({
      journeyRefId: "j-existing",
      goal: "Reconcile every payout against the ledger and open a ticket",
    });
    // The persona row itself did not change, so it is left alone.
    expect(updatePersonaMock).not.toHaveBeenCalled();
  });

  it("edits one goal of a multi-goal existing persona and leaves the other", async () => {
    // Every goal field carries the same `aria-label`, so the fields are only
    // ever told apart by their journey id. A persona carrying two named
    // journeys is what catches a `goalText` keyed off anything else: the
    // single-journey case passes either way.
    existingPersonas = [
      {
        _id: "p-1",
        personaId: "p1",
        name: "Ana",
        role: "Ops",
        notes: "Closes the books monthly.",
      },
    ];
    personaJourneys = [
      {
        _id: "j-first",
        name: "Reconcile payouts",
        goal: "Reconcile every payout against the ledger and flag mismatches",
        hostIds: ["host-1"],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
      {
        _id: "j-second",
        name: "Chase refunds",
        goal: "Chase every refund older than thirty days and escalate the rest",
        hostIds: ["host-1"],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");

    const goalFields = within(detail).getAllByLabelText("Goal");
    expect(goalFields).toHaveLength(2);
    expect(goalFields[0]).toHaveValue(
      "Reconcile every payout against the ledger and flag mismatches",
    );
    expect(goalFields[1]).toHaveValue(
      "Chase every refund older than thirty days and escalate the rest",
    );

    fireEvent.change(goalFields[1], {
      target: { value: "Chase every refund older than seven days" },
    });
    // Re-read: the first edit seeds a draft for EVERY goal at once, so this is
    // where a field reading the draft by anything but its own journey id shows
    // its neighbour's text back to the user.
    const edited = within(detail).getAllByLabelText("Goal");
    expect(edited[1]).toHaveValue("Chase every refund older than seven days");
    expect(edited[0]).toHaveValue(
      "Reconcile every payout against the ledger and flag mismatches",
    );

    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));

    await vi.waitFor(() => {
      expect(updateJourneyMock).toHaveBeenCalled();
    });
    // Only the edited journey is written — the other is not touched at all,
    // since it is shared with every other swarm reusing this persona.
    expect(updateJourneyMock).toHaveBeenCalledTimes(1);
    expect(updateJourneyMock.mock.calls[0][0]).toMatchObject({
      journeyRefId: "j-second",
      goal: "Chase every refund older than seven days",
    });
    expect(updatePersonaMock).not.toHaveBeenCalled();
  });

  it("writes nothing when Save is pressed on an untouched existing persona", async () => {
    // The row is shared with every other swarm reusing it, so a no-op Save
    // must not bump its updatedAt for all of them — it just closes.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        hostIds: ["host-1"],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");

    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
    expect(updatePersonaMock).not.toHaveBeenCalled();
    expect(updateJourneyMock).not.toHaveBeenCalled();
  });

  it("saves an existing persona's own fields, sending only what moved", async () => {
    existingPersonas = [
      {
        _id: "p-1",
        personaId: "p1",
        name: "Ana",
        role: "Ops",
        notes: "Closes the books monthly.",
      },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        hostIds: ["host-1"],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");

    fireEvent.change(within(detail).getByLabelText("Persona role"), {
      target: { value: "Finance ops" },
    });
    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));

    await vi.waitFor(() => {
      expect(updatePersonaMock).toHaveBeenCalled();
    });
    const patch = updatePersonaMock.mock.calls[0][0];
    expect(patch).toMatchObject({ personaRefId: "p-1", role: "Finance ops" });
    // Untouched fields stay off the wire entirely.
    expect(patch.name).toBeUndefined();
    expect(patch.notes).toBeUndefined();
    // The goal never moved, so no journey write either.
    expect(updateJourneyMock).not.toHaveBeenCalled();
  });

  it("can continue without a count when using both sources", () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();
    fillDescribe();
    pickExistingPersona(/include ana/i);

    expect(screen.getByTestId("new-swarm-continue")).toHaveTextContent(
      "Continue",
    );
    expect(
      screen.queryByTestId("new-swarm-continue-hint"),
    ).not.toBeInTheDocument();
  });

  it("puts the user setup before the environment and its server picker", () => {
    openDescribe();
    expect(
      screen.getByRole("heading", { name: /^environment/i }),
    ).toBeVisible();
    const environment = screen.getByRole("region", { name: /^environment/i });
    expect(
      within(environment).getByTestId("server-group-picker"),
    ).toBeVisible();
    const users = screen.getByRole("region", {
      name: /^how do you want to add users/i,
    });
    expect(users.compareDocumentPosition(environment)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("hides the existing-personas row when the project has none", () => {
    openDescribe();
    expect(
      screen.queryByTestId("new-swarm-existing-personas"),
    ).not.toBeInTheDocument();
  });

  it("passes selected existing personas as dedup hints", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();
    fillDescribe();

    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    await waitFor(() =>
      expect(generateSwarmPersonaBatchMock).toHaveBeenCalled(),
    );
    expect(generateSwarmPersonaBatchMock.mock.calls[0][0]).toMatchObject({
      projectId: "proj-1",
      environmentId: "env-1",
      personaCount: 3,
      journeyCount: 5,
      description: "Support agents answering refunds",
      existingPersonas: [{ name: "Ana", role: "Ops" }],
    });
  });

  it("refuses to generate or write goals when a target resolves to no model", async () => {
    // The launch contract, checked before any generation or durable write:
    // the environment inherits from a client that pins no model.
    convexQueryMock.mockRejectedValue(
      Object.assign(new Error("Server Error"), {
        data: {
          code: "ENV_MODEL_REQUIRED",
          message: 'Environment "Claude" has no model to run.',
          details: { hostId: "host-1" },
        },
      }),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    expect(
      (await screen.findAllByText(/Claude has no model/)).length,
    ).toBeGreaterThan(0);
    const [ref, args] = convexQueryMock.mock.calls.find(
      ([, args]) => args.serverSource === "swarm_explicit",
    )!;
    expect(getFunctionName(ref)).toBe(
      "projectEnvironments:resolveEnvironmentForLaunch",
    );
    expect(args).toEqual({
      projectId: "proj-1",
      environmentId: "env-1",
      serverSource: "swarm_explicit",
    });
    // Caught before the persona slate, so nothing costs credits or persists.
    expect(generateSwarmPersonaBatchMock).not.toHaveBeenCalled();
    expect(createSwarmMock).not.toHaveBeenCalled();
    expect(createPersonaMock).not.toHaveBeenCalled();
    expect(createJourneyMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Edit client" }),
    ).toBeInTheDocument();
  });

  it("opens the planned matrix before preparation, then follows the server's launch", async () => {
    let finishPreparation!: (value: { _id: string }) => void;
    let reply!: (value: unknown) => void;
    createSwarmMock.mockReturnValue(
      new Promise((resolve) => {
        finishPreparation = resolve;
      }),
    );
    launchSwarmRunMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByRole("button", { name: "Start swarm" }));

    expect(
      screen.queryByTestId("new-swarm-confirm-step"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
      "Starting swarm",
    );
    expect(within(screen.getByRole("region", { name: "Refund a charge" })).getByText("Queued")).toBeVisible();
    expect(launchSwarmRunMock).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("new-swarm-running-open-findings"),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Leave" })).toBeDisabled();

    finishPreparation({ _id: "swarm-1" });
    // One call for every goal, in Confirm's order.
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals?.map((goal) => goal.goalId)).toEqual([
      "journey-1",
      "journey-2",
    ]);

    // The server replies once the first goal started and starts the rest.
    reply(
      launchingReply([
        { goalId: "journey-1", status: "started", runId: "run-first" },
        { goalId: "journey-2", status: "starting" },
      ]),
    );
    const refundGoal = () =>
      within(screen.getByRole("region", { name: "Refund a charge" }));
    await waitFor(() =>
      expect(refundGoal().getAllByText("Pending").length).toBeGreaterThan(0),
    );
    expect(
      within(screen.getByRole("region", { name: "Wire up the subscription webhook" })).getByText("Starting"),
    ).toBeVisible();
    expect(screen.getByText("1 of 2 goals started")).toBeVisible();
    // The launch no longer needs this tab, so leaving is open.
    expect(
      screen.getByTestId("new-swarm-running-open-findings"),
    ).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Leave" })).not.toBeDisabled();

    // The rest of the launch arrives from the swarm run.
    pushSwarmRun(
      swarmLaunchRecord(
        [
          { goalId: "journey-1", status: "started", runId: "run-first" },
          {
            goalId: "journey-2",
            status: "failed",
            error: "Client connection failed",
          },
        ],
        "partial",
      ),
    );
    const failedGoal = within(
      screen.getByRole("region", { name: "Wire up the subscription webhook" }),
    );
    expect(await failedGoal.findByText("Failed")).toBeInTheDocument();
    expect(failedGoal.getByText("Client connection failed")).toBeInTheDocument();
    expect(
      screen.getByTestId("new-swarm-running-launch-notice"),
    ).toHaveTextContent(
      "Launched 1 of 2 runs. Part of this launch failed: Client connection failed.",
    );
    expect(refundGoal().getAllByText("Pending").length).toBeGreaterThan(0);
  });

  it("writes nothing until Launch, then creates personas, journeys, and launches them in one call", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    await screen.findByTestId("new-swarm-proposed-personas");
    // Generation alone must not touch the database.
    expect(createPersonaMock).not.toHaveBeenCalled();
    expect(createJourneyMock).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Refund Chaser" })).toBeInTheDocument();
    expect(screen.getByText(/Billing Dev/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(createSwarmMock).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ setupWrites: true }),
      }),
    );
    expect(createPersonaMock).toHaveBeenCalledTimes(2);
    expect(createPersonaMock.mock.calls[0][0]).toMatchObject({
      projectId: "proj-1",
      source: "generated",
      name: "Refund Chaser",
      role: "Support agent",
      notes: "n1",
    });
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    expect(createJourneyMock.mock.calls[0][0]).toMatchObject({
      projectId: "proj-1",
      personaRefId: "persona-1",
      name: "Refund a charge",
      goal: "Refund the charge",
      environmentIds: ["env-1"],
      config: { sessionsPerTarget: 1, maxTurns: 6, setupWrites: true },
    });
    // Untouched authoring omits overrides; the backend applies automatic grading defaults.
    expect(
      screen.queryByTestId("new-swarm-grading-toggle"),
    ).not.toBeInTheDocument();
    expect(createJourneyMock.mock.calls[0][0]).not.toHaveProperty("rubric");
    expect(createJourneyMock.mock.calls[0][0]).not.toHaveProperty(
      "judgeConfig",
    );

    // One launch for the swarm it made, its goals in order, keyed by the flow
    // so a retry replays it. Nothing was shown as sponsored: each run is still
    // held to the count the server's preview gives it.
    const flowId = createSwarmMock.mock.calls[0][0].idempotencyKey.split(":")[0];
    expect(lastLaunch()).toEqual({
      projectId: "proj-1",
      swarm: "swarm-1",
      goals: [{ goalId: "journey-1" }, { goalId: "journey-2" }],
      expectedSponsored: 0,
      idempotencyKey: expect.stringMatching(new RegExp(`^${flowId}:launch:`)),
    });
    // Launch stays in the wizard on the live matrix; Open findings hands
    // the user off to the swarm's own page (Findings is the default tab).
    await screen.findByTestId("new-swarm-running-step");
    const refundGoal = within(screen.getByRole("region", { name: "Refund a charge" }));
    // No run/session has arrived in this fixture yet; pending is evidence-based.
    expect(refundGoal.getAllByText("Pending").length).toBeGreaterThan(0);
    // The swarm run the server replied with is the launch's home.
    fireEvent.click(screen.getByTestId("new-swarm-running-open-findings"));
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith("/swarms/sr_test"),
    );
    // BB-64: a launched run leaves via onDone, and neither leaveFlow exit (the
    // Cancel button or the ← Swarms link) is rendered on Running. This guards
    // that the discard toast lives in leaveFlow, not in clearNewSwarmFlowDraft
    // or an unmount effect — either of which would fire it on this successful
    // exit.
    expect(toast.info).not.toHaveBeenCalledWith("New swarm draft discarded");
  });

  it("a judge model picked on Confirm is born onto the swarm and every created goal", async () => {
    availableModelsRef.current = [
      {
        id: "anthropic/claude-haiku-4.5",
        name: "Claude Haiku 4.5",
        provider: "anthropic",
        hosted: true,
      },
    ];
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Judge model" }));
    await user.click(screen.getByRole("option", { name: /Claude Haiku 4\.5/ }));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    const judgeConfig = {
      goalCompletion: expect.objectContaining({
        judgeModel: "anthropic/claude-haiku-4.5",
      }),
    };
    expect(createSwarmMock).toHaveBeenCalledWith(
      expect.objectContaining({ judgeConfig }),
    );
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    for (const [args] of createJourneyMock.mock.calls) {
      expect(args).toMatchObject({ judgeConfig });
    }
  });

  it("removing a persona on Confirm drops its journeys from the launch", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    fireEvent.click(screen.getByRole("button", { name: /billing dev/i }));
    fireEvent.click(
      screen.getByRole("button", { name: /remove persona billing dev/i }),
    );
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals).toHaveLength(1);
    expect(createPersonaMock).toHaveBeenCalledTimes(1);
    expect(createJourneyMock).toHaveBeenCalledTimes(1);
  });

  it("ignores generation-suggested tool checks — they are not shown or stamped", async () => {
    generateSwarmPersonaBatchMock.mockResolvedValue({
      personas: [
        {
          persona: {
            name: "Refund Chaser",
            role: "Support agent",
            notes: "n1",
          },
          journeys: [
            {
              name: "Refund a charge",
              goal: "Refund the charge",
              suggestedChecks: [
                { type: "toolCalledAtLeastOnce", toolName: "refund_charge" },
              ],
            },
          ],
        },
        {
          persona: { name: "Billing Dev", role: "Engineer wiring billing" },
          journeys: [{ goal: "Wire up the subscription webhook" }],
        },
      ],
    });
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    editReviewedPersona();
    expect(
      screen.queryByTestId("new-swarm-journey-check"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Calls refund_charge/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(createJourneyMock).toHaveBeenCalledTimes(2));

    const rubricByGoal = new Map(
      createJourneyMock.mock.calls.map((call) => [
        call[0].goal as string,
        call[0].rubric as Array<{
          label?: string;
          predicate: Predicate;
        }>,
      ]),
    );
    expect(rubricByGoal.get("Refund the charge")).toBeUndefined();
    expect(
      rubricByGoal.get("Wire up the subscription webhook"),
    ).toBeUndefined();
  });

  it("keeps journeys that landed when one write fails, and reports the failure", async () => {
    createJourneyMock
      .mockRejectedValueOnce(new Error("Journey rejected"))
      .mockResolvedValueOnce({ _id: "journey-2" });
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    // The surviving journey still launches — a failed sibling doesn't unwind it.
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals).toEqual([{ goalId: "journey-2" }]);
    expect(createPersonaMock).toHaveBeenCalledTimes(2);
  });

  it("says a credit limit stopped the launch, beside the runs that started", async () => {
    generateSwarmPersonaBatchMock.mockResolvedValue({
      personas: [
        {
          persona: { name: "Refund Chaser", role: "Support agent" },
          journeys: [{ goal: "Refund the charge" }],
        },
        {
          persona: { name: "Billing Dev", role: "Engineer wiring billing" },
          journeys: [{ goal: "Wire up the subscription webhook" }],
        },
        {
          persona: { name: "Ops Lead", role: "Runs the on-call rotation" },
          journeys: [{ goal: "Page the on-call engineer" }],
        },
      ],
    });
    launchSwarmRunMock.mockResolvedValue(
      launchingReply([
        { goalId: "journey-1", status: "started", runId: "run-1" },
        { goalId: "journey-2", status: "pending" },
        { goalId: "journey-3", status: "pending" },
      ]),
    );

    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    expect(within(await screen.findByRole("region", { name: "Wire up the subscription webhook" })).getByText("Queued")).toBeVisible();

    pushSwarmRun(
      swarmLaunchRecord(
        [
          { goalId: "journey-1", status: "started", runId: "run-1" },
          { goalId: "journey-2", status: "not_started" },
          { goalId: "journey-3", status: "not_started" },
        ],
        "stopped",
        {
          status: 402,
          code: "billing_limit_reached",
          message: "Your organization's credit limit was reached.",
        },
      ),
    );

    expect(
      await screen.findByTestId("new-swarm-running-launch-notice"),
    ).toHaveTextContent(
      "Launched 1 of 3 runs. Part of this launch failed: Your organization's credit limit was reached.",
    );
    expect(
      within(screen.getByRole("region", { name: "Wire up the subscription webhook" })).getByText("Not started"),
    ).toBeVisible();
  });

  it("stays on Confirm with an explanation when no run launches", async () => {
    launchSwarmRunMock.mockRejectedValue(new Error("Out of credits"));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no runs were launched/i,
    );
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("sessions-panel")).not.toBeInTheDocument();
  });

  it("retrying after a launch failure re-launches without re-creating rows", async () => {
    launchSwarmRunMock.mockRejectedValue(new Error("Out of credits"));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /2 goals were created/i,
    );
    expect(createJourneyMock).toHaveBeenCalledTimes(2);

    // The personas and journeys are real rows now. A retry that re-ran
    // creation would silently double every one of them.
    const firstKey = lastLaunch().idempotencyKey;
    launchSwarmRunMock.mockImplementation(async (request: LaunchSwarmRunArgs) =>
      startedSwarmLaunch(request),
    );
    await waitForRetryEnabled();
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    // The same launch, so the same key: the server replays it.
    expect(lastLaunch().idempotencyKey).toBe(firstKey);
    expect(createPersonaMock).toHaveBeenCalledTimes(2);
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    await screen.findByTestId("new-swarm-running-step");
  });

  it("surfaces a generation failure inline and stays on Describe", async () => {
    generateSwarmPersonaBatchMock.mockRejectedValue(
      new Error("You're out of credits"),
    );
    openDescribe();
    fillDescribe();

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /out of credits/i,
    );
    expect(
      screen.queryByTestId("new-swarm-proposed-personas"),
    ).not.toBeInTheDocument();
  });

  it("offers sign-in when the refusal arrives as the OTHER error type", async () => {
    // The proxy does not always raise `SwarmGenerateError`. `handleRoute`
    // backfills `normalized` on every route error, and that path throws
    // `WebApiError`. A consumer keyed on the class showed a guest the generic
    // card; `signInRemedyMessage` asks the error instead, reading the envelope
    // both classes carry, so both shapes land on the same remedy.
    generateSwarmPersonaBatchMock.mockRejectedValue(
      new WebApiError(
        401,
        "UNAUTHORIZED",
        "Sign in to generate personas and journeys.",
        undefined,
        { ok: false, code: "SIGN_IN_REQUIRED" },
      ),
    );
    openDescribe();
    fillDescribe();

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    expect(
      await screen.findByText("Sign in to generate personas and journeys."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Sign in$/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers sign-in for a guest refusal instead of carding it", async () => {
    // The backend refuses an anonymous caller at the door, and the proxy
    // forwards that envelope as `details` under an HTTP-shaped `FORBIDDEN` —
    // which is why the code is read from the envelope and not from the top
    // level. An `ErrorCard` would state the problem and offer
    // nothing; the remedy here is a control, so the surface renders
    // `GuestSignInMessage` and no card.
    generateSwarmPersonaBatchMock.mockRejectedValue(
      new SwarmGenerateError(
        403,
        "Sign in to generate personas and journeys.",
        false,
        "FORBIDDEN",
        { ok: false, code: "SIGN_IN_REQUIRED" },
      ),
    );
    openDescribe();
    fillDescribe();

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    expect(
      await screen.findByText("Sign in to generate personas and journeys."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Sign in$/i }),
    ).toBeInTheDocument();
    // The refusal gets ONE surface, not two saying the same thing.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-proposed-personas"),
    ).not.toBeInTheDocument();
  });

  it("leaves a model limit to its dialog instead of also carding it", async () => {
    let rejectGenerate: (err: unknown) => void = () => {};
    generateSwarmPersonaBatchMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectGenerate = reject;
        }),
    );
    openDescribe();
    fillDescribe();

    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-continue")).toHaveTextContent(
        /generating/i,
      ),
    );

    rejectGenerate(
      // `limitDialogRaised` is what `postGenerate` sets once the dialog has
      // taken the error over.
      new SwarmGenerateError(429, "Daily MCPJam model limit reached.", true),
    );

    // Back to idle, so the catch has run and had its chance to set a message.
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-continue")).toHaveTextContent(
        "Continue",
      ),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("launches a reused persona's journeys, re-stamped onto the selected environment", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    generateSwarmPersonaBatchMock.mockResolvedValue({
      personas: [
        {
          persona: { name: "Refund Chaser", role: "Support agent" },
          journeys: [{ goal: "Refund the charge" }],
        },
      ],
    });
    openDescribe();
    fillDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    // Launch stays held until the reused persona's journeys have resolved —
    // launching early would silently omit them.
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals).toHaveLength(2);
    // One new journey created; the reused one is launched by id, with the env
    // selection riding as a RUN parameter (it carried none of its own).
    expect(createJourneyMock).toHaveBeenCalledTimes(1);
    expect(launchedGoal("j-existing")?.environmentIds).toEqual(["env-1"]);
    // Its stored definition is NOT rewritten — only grading is ever patched.
    for (const call of updateJourneyMock.mock.calls) {
      expect("environmentIds" in call[0]).toBe(false);
      expect("hostIds" in call[0]).toBe(false);
    }
    await screen.findByTestId("new-swarm-running-step");
  });

  it("layers a judge picked on Confirm onto a reused goal's own judge settings", async () => {
    availableModelsRef.current = [
      {
        id: "anthropic/claude-haiku-4.5",
        name: "Claude Haiku 4.5",
        provider: "anthropic",
        hosted: true,
      },
    ];
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        judgeConfig: {
          goalCompletion: {
            enabled: false,
            threshold: 0.9,
            judgeModel: "openai/gpt-4o",
            judgeSelection: { source: "legacy", modelId: "openai/gpt-4o" },
            judgeSelectionOrigin: "backfill",
          },
        },
      },
    ];
    openDescribe();
    fillDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Judge model" }));
    await user.click(screen.getByRole("option", { name: /Claude Haiku 4\.5/ }));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(updateJourneyMock).toHaveBeenCalled());
    const reusedPatch = updateJourneyMock.mock.calls
      .map((call) => call[0])
      .find((arg) => arg.journeyRefId === "j-existing");
    // Grading stays off at the goal's own threshold; only the model moved,
    // and the old model's selection and marker went with it.
    expect(reusedPatch.judgeConfig).toEqual({
      goalCompletion: expect.objectContaining({
        enabled: false,
        threshold: 0.9,
        judgeModel: "anthropic/claude-haiku-4.5",
      }),
    });
    expect(reusedPatch.judgeConfig.goalCompletion.judgeSelection).not.toEqual({
      source: "legacy",
      modelId: "openai/gpt-4o",
    });
    expect(reusedPatch.judgeConfig.goalCompletion).not.toHaveProperty(
      "judgeSelectionOrigin",
    );
  });

  it("runs reused journeys on the restored multi-environment setup without rewriting them", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        environmentIds: ["env-1"],
      },
    ];
    seedLastUsedEnvironments();
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(launchedGoal("j-existing")?.environmentIds).toEqual([
      "env-1",
      "env-2",
    ]);
    // The journey's own stored fan-out is left exactly as its author set it.
    for (const call of updateJourneyMock.mock.calls) {
      expect("environmentIds" in call[0]).toBe(false);
    }
    expect(createJourneyMock).not.toHaveBeenCalled();
    await screen.findByTestId("new-swarm-running-step");
  });

  it("sends no override when the reused journey already matches the selection", async () => {
    // An override restating the journey's own config is noise on the wire.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        environmentIds: ["env-1"],
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    // Auto-seed already matches the journey's env-1 — no picker click needed.
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect("environmentIds" in launchedGoal("j-existing")!).toBe(false);
    // Empty swarm grading is not a patch — merging `[]` would replace the
    // journey's own rubric.
    expect(updateJourneyMock).not.toHaveBeenCalled();
    await screen.findByTestId("new-swarm-running-step");
  });

  it("writes ONE swarm row and stamps it onto every created journey", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(createSwarmMock).toHaveBeenCalledTimes(1);
    const swarmRefIds = createJourneyMock.mock.calls.map(
      (c) => c[0].swarmRefId,
    );
    expect(new Set(swarmRefIds).size).toBe(1);
    expect(swarmRefIds[0]).toBe("swarm-1");
    // The launch names it too, so the swarm run belongs to it.
    expect(lastLaunch().swarm).toBe("swarm-1");
  });

  it("derives stable idempotency keys so a retry replays instead of duplicating", async () => {
    // The keys are what stop a retry from creating a second persona and
    // journey per proposal — the create loop is client-side, so without them a
    // dropped response duplicates every row it already wrote.
    launchSwarmRunMock.mockRejectedValue(new Error("upstream unavailable"));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByRole("alert");

    const swarmKey = createSwarmMock.mock.calls[0][0].idempotencyKey;
    const personaKeys = createPersonaMock.mock.calls.map(
      (c) => c[0].idempotencyKey,
    );
    const journeyKeys = createJourneyMock.mock.calls.map(
      (c) => c[0].idempotencyKey,
    );
    expect(swarmKey).toBeTruthy();
    // Distinct per row, so replay resolves each to its own record.
    expect(new Set(personaKeys).size).toBe(personaKeys.length);
    expect(new Set(journeyKeys).size).toBe(journeyKeys.length);
    // All share the one flow prefix.
    const flowId = swarmKey.split(":")[0];
    for (const key of [...personaKeys, ...journeyKeys]) {
      expect(key.startsWith(`${flowId}:`)).toBe(true);
    }

    // Retry: the rows already landed, so the flow only re-launches — but the
    // swarm step sits outside that short-circuit and must NOT create a second.
    launchSwarmRunMock.mockImplementation(async (request: LaunchSwarmRunArgs) =>
      startedSwarmLaunch(request),
    );
    await waitForRetryEnabled();
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    expect(createSwarmMock).toHaveBeenCalledTimes(1);
  });

  it("launches even when the swarm record could not be written", async () => {
    // The container is provenance. Refusing to run the swarm the user asked
    // for because a bookkeeping row failed would be the wrong trade.
    createSwarmMock.mockRejectedValue(new Error("swarm write failed"));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect("swarmRefId" in createJourneyMock.mock.calls[0][0]).toBe(false);
    expect(lastLaunch()).not.toHaveProperty("swarm");
    await screen.findByTestId("new-swarm-running-step");
  });

  it("keeps the launch key on a retry, and changes it once the launch changes", async () => {
    // The same launch must replay what the server recorded rather than start
    // its goals twice; a changed one needs a key of its own, as the server
    // refuses a key sent again with a different launch.
    launchSwarmRunMock.mockRejectedValue(new Error("upstream unavailable"));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByRole("alert");
    const firstKey = lastLaunch().idempotencyKey;

    await waitForRetryEnabled();
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    expect(lastLaunch().idempotencyKey).toBe(firstKey);
    await screen.findByRole("alert");

    // The goals exist now; their iterations still change what launches.
    fireEvent.click(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    );
    await waitForRetryEnabled();
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(3));
    expect(launchedGoal("journey-1")?.iterations).toBe(2);
    expect(lastLaunch().idempotencyKey).not.toBe(firstKey);
  });

  it("counts reused journeys in the session estimate", async () => {
    // The estimate used to count only newly authored journeys, so a
    // reuse-heavy swarm under-reported the work it was about to do.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/1 conversation/i);
  });

  it("seeds a reused persona's counter from its saved sessions", async () => {
    // Supersedes SUTB-26, which had no counter here at all: launch does not
    // rewrite a shared journey's config, so the card offered no control.
    // It now sets the size for THIS run through an override, which leaves
    // the shared definition alone — and the counter starts at what the
    // goals already carry, so leaving it alone launches the size it
    // always did.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      {
        _id: "j-existing",
        name: "Reconcile payouts",
        goal: "Reconcile",
        config: { sessionsPerTarget: 3, maxTurns: 9 },
      },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/3 conversations/i);
    expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent(
      /1 goal × 3 = 3 conversations/i,
    );
    expect(screen.getByTestId("new-swarm-persona-iterations")).toHaveValue(3);

    fireEvent.click(
      screen.getByRole("button", { name: /^back to describe$/i }),
    );
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/3 conversations/i);
  });

  it("surfaces a rejected environment override as a failed launch", async () => {
    // This used to be "don't launch a journey whose env re-stamp failed": the
    // selection was written to the definition first, so a bad environment had
    // to be caught there or the run would quietly use the old fan-out. Now the
    // selection IS the launch, so the backend rejects the launch itself and
    // there is no window in which a wrong-shaped run can start.
    launchSwarmRunMock.mockRejectedValue(new Error("environment archived"));
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no runs were launched/i,
    );
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
  });

  it("holds Launch while a reused persona's journeys are still loading", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    // `undefined` is Convex's loading state — the card must not report an
    // empty target list for it.
    personaJourneys = undefined as never;
    generateSwarmPersonaBatchMock.mockResolvedValue({
      personas: [
        {
          persona: { name: "Refund Chaser", role: "Support agent" },
          journeys: [{ goal: "Refund the charge" }],
        },
      ],
    });
    openDescribe();
    fillDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(screen.getByTestId("new-swarm-launch")).toBeDisabled();
  });

  it("stamps every restored environment onto created journeys", async () => {
    seedLastUsedEnvironments();
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(createJourneyMock).toHaveBeenCalled());
    expect(createJourneyMock.mock.calls[0][0].environmentIds).toEqual([
      "env-1",
      "env-2",
    ]);
    expect(createJourneyMock.mock.calls[0][0].hostIds).toEqual([]);
  });

  it("lets the user add a draft persona on Confirm and launch it with a goal", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    fireEvent.click(screen.getByRole("button", { name: "Add persona" }));
    fireEvent.click(screen.getByRole("button", { name: "New persona" }));
    expect(screen.getByDisplayValue("New persona")).toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue("New persona"), {
      target: { value: "Manual Ops" },
    });
    fireEvent.change(screen.getByDisplayValue("Role"), {
      target: { value: "Operator" },
    });
    // New draft starts with one empty goal input.
    fireEvent.change(
      screen.getByPlaceholderText(/what should they try to do/i),
      {
        target: { value: "Resolve a stuck ticket" },
      },
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals).toHaveLength(3);
    expect(createPersonaMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Manual Ops",
        role: "Operator",
      }),
    );
    expect(createJourneyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        goal: "Resolve a stuck ticket",
      }),
    );
    await screen.findByTestId("new-swarm-running-step");
  });

  it("resolves composed clients into ad-hoc environments", async () => {
    environmentsRef.current = [];
    environments = environmentsRef.current;
    openDescribe();

    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    // No named envs → auto-seed picks Claude; add Cursor for a two-client fan-out.
    fireEvent.click(screen.getByTestId("new-swarm-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    await waitFor(() =>
      expect(ensureAdhocEnvironmentsMock).toHaveBeenCalledTimes(1),
    );
    // One batch call for both clients, and no NAMED row is minted — the whole
    // point of the change is that Describe text never becomes an environment.
    expect(ensureAdhocEnvironmentsMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      stacks: [
        { hostId: "host-1", serverAttachmentId: "att-default" },
        { hostId: "host-2", serverAttachmentId: "att-default" },
      ],
    });
    expect(createEnvironmentMock).not.toHaveBeenCalled();

    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(createJourneyMock).toHaveBeenCalled());
    expect(createJourneyMock.mock.calls[0][0].environmentIds).toEqual([
      "adhoc-host-1",
      "adhoc-host-2",
    ]);
  });

  it("mints ad-hoc rows for an org that has Swarms but not Environments", async () => {
    // THE regression. Ad-hoc rows are launch substrate and the backend leaves
    // them ungated; `createEnvironment` mints a NAMED row and is gated on
    // `project-environments-enabled`. Reading the flag here used to send
    // exactly the org that fails that gate down the naming path, so every
    // swarm launch died on "Environments is not currently available for your
    // organization" — with no saved environments to pick instead, the surface
    // was unusable rather than degraded.
    environmentsFlagRef.current = false;
    environmentsRef.current = [];
    environments = environmentsRef.current;
    openDescribe();

    // The describe box is a plain Textarea since BB-121; its accessible name is
    // the long visible label, so it is addressed by test id like the rest.
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    fireEvent.click(screen.getByTestId("new-swarm-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    await waitFor(() =>
      expect(ensureAdhocEnvironmentsMock).toHaveBeenCalledTimes(1),
    );
    expect(ensureAdhocEnvironmentsMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      stacks: [
        { hostId: "host-1", serverAttachmentId: "att-default" },
        { hostId: "host-2", serverAttachmentId: "att-default" },
      ],
    });
    expect(createEnvironmentMock).not.toHaveBeenCalled();

    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(createJourneyMock).toHaveBeenCalled());
    expect(createJourneyMock.mock.calls[0][0].environmentIds).toEqual([
      "adhoc-host-1",
      "adhoc-host-2",
    ]);
  });

  it("falls back to NAMING rows on a backend with no ad-hoc mutation", async () => {
    // A desktop build can meet an arbitrarily old self-hosted backend, and this
    // is the only signal Convex gives for a missing function. The launch must
    // still complete, by the path it used before ad-hoc rows existed.
    ensureAdhocEnvironmentsMock.mockRejectedValue(
      Object.assign(new Error("Could not find public function"), {
        data: "Could not find public function for 'projectEnvironments:ensureAdhocEnvironments'",
      }),
    );
    environmentsRef.current = [];
    environments = environmentsRef.current;
    openDescribe();

    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    // Auto-seed already has Claude; add Cursor.
    fireEvent.click(screen.getByTestId("new-swarm-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    await waitFor(() => expect(createEnvironmentMock).toHaveBeenCalledTimes(2));
    await screen.findByTestId("new-swarm-proposed-personas");
    expect(generateSwarmPersonaBatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "created-host-1",
      }),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(createJourneyMock).toHaveBeenCalled());
    expect(createJourneyMock.mock.calls[0][0].environmentIds).toEqual([
      "created-host-1",
      "created-host-2",
    ]);
    // Env-based journeys carry no derived host list.
    expect(createJourneyMock.mock.calls[0][0].hostIds).toEqual([]);
  });
});

/**
 * Insight grouping — the project-level clustering default, offered at the last
 * moment before the automatic post-run rebuild reads it.
 *
 * It sits in Shared setup but is NOT one of the target chips: those pin what
 * this swarm executes, while this reaches every swarm's insights in the
 * project. The copy has to say so, and the control has to save rather than
 * promise a rebuild that cannot happen yet.
 */
describe("SwarmsTab create flow — insight grouping", () => {
  it("is not offered on Describe — that page is users and targets only", () => {
    openDescribe();
    expect(
      screen.queryByTestId("new-swarm-insight-grouping"),
    ).not.toBeInTheDocument();
  });
});

/**
 * Surviving a remount.
 *
 * The flow is remounted for reasons the user never asked for: the Swarms route
 * re-enters its role-gate spinner whenever the members query re-resolves, which
 * a Convex websocket reconnect (returning to a backgrounded tab does one) makes
 * happen. `cleanup()` + a fresh `render` is exactly that — the same URL mounting
 * a new component tree — and it used to land back on an empty Describe step with
 * the generated slate gone.
 */
describe("SwarmsTab create flow — survives a remount", () => {
  /** Unmount and mount the same route again, as a route-level gate would. */
  function remount() {
    cleanup();
    rendered = render(createFlowTab());
  }

  it.each([false, true])(
    "restores signed-in setup once WorkOS resolves (has in-progress draft: %s)",
    (hasDraft) => {
      saveLastSwarmDescribeSetup("proj-1", "user-1", {
        description: "Last submitted setup",
        reusedIds: [],
        targetState: emptyComposerState(),
      });
      if (hasDraft) {
        openDescribe();
        fillDescribe("Unsaved research");
        rendered.unmount();
      }
      const storedDraft = readNewSwarmFlowDraft("proj-1", "user-1");
      workOsUserRef.current = null;
      rendered = render(createFlowTab(false));

      expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue("");
      expect(readNewSwarmFlowDraft("proj-1", "user-1")).toEqual(storedDraft);
      fillDescribe("Typing before sign-in");
      expect(readNewSwarmFlowDraft("proj-1", "user-1")).toEqual(storedDraft);

      workOsUserRef.current = { id: "user-1", email: "user-1@example.com" };
      rendered.rerender(createFlowTab());
      expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
        hasDraft ? "Unsaved research" : "Last submitted setup",
      );
    },
  );

  it("restores Confirm with a retry message if startup was interrupted before a run started", async () => {
    createSwarmMock.mockImplementation(() => new Promise(() => {}));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    expect(screen.getByTestId("new-swarm-running-title")).toHaveTextContent(
      "Starting swarm",
    );

    remount();
    await screen.findByTestId("new-swarm-confirm-step");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Swarm startup was interrupted. Press Start swarm to retry.",
    );
    expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled();
  });

  it("keeps a description-only edit, and keeps its draft, across repeated remounts", async () => {
    openDescribe();
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });

    remount();
    await screen.findByTestId("new-swarm-describe-step");
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
      "Support agents answering refunds",
    );

    remount();
    await screen.findByTestId("new-swarm-describe-step");
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
      "Support agents answering refunds",
    );
  });

  it("does not count an untouched Describe as a name edit", async () => {
    openDescribe();
    const untouched = JSON.parse(
      sessionStorage.getItem("mcp-new-swarm-flow-draft") ?? "{}",
    );
    expect(untouched.draft?.nameEdited).toBe(false);
  });

  it("comes back on Confirm with the generated personas, not on Describe", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    remount();

    await screen.findByTestId("new-swarm-proposed-personas");
    expect(screen.getByRole("heading", { name: "Refund Chaser" })).toBeInTheDocument();
    expect(screen.getByText(/Billing Dev/)).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-describe-step"),
    ).not.toBeInTheDocument();
    // The slate is the restored one — nothing was re-generated behind the user.
    expect(generateSwarmPersonaBatchMock).toHaveBeenCalledTimes(1);
  });

  it("launches the restored slate without creating the rows twice", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    remount();
    await screen.findByTestId("new-swarm-proposed-personas");
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().goals).toHaveLength(2);
    expect(createPersonaMock).toHaveBeenCalledTimes(2);
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
  });

  it("comes back on the live matrix once runs are launched", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");

    remount();

    await screen.findByTestId("new-swarm-running-step");
    expect(
      within(screen.getByRole("region", { name: "Refund a charge" })).getAllByText("Pending").length,
    ).toBeGreaterThan(0);
    // Restoring must not re-launch what is already running.
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);
  });

  it("shows a launch's progress from the server after a reload mid-launch", async () => {
    launchSwarmRunMock.mockResolvedValue(
      launchingReply([
        { goalId: "journey-1", status: "started", runId: "run-1" },
        { goalId: "journey-2", status: "pending" },
      ]),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    expect(within(await screen.findByRole("region", { name: "Wire up the subscription webhook" })).getByText("Queued")).toBeVisible();

    // The server kept launching while the page was gone.
    swarmRunViewRef.current = {
      swarmRunId: "sr_test",
      launch: swarmLaunchRecord(
        [
          { goalId: "journey-1", status: "started", runId: "run-1" },
          { goalId: "journey-2", status: "starting" },
        ],
        "launching",
      ),
    };
    remount();

    expect(
      await within(await screen.findByRole("region", { name: "Wire up the subscription webhook" })).findByText("Starting"),
    ).toBeVisible();
    expect(screen.getByText("1 of 2 goals started")).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Refund a charge" })).getAllByText("Pending").length).toBeGreaterThan(0);
    expect(screen.queryByText(/interrupted/i)).not.toBeInTheDocument();
    // Read from the swarm run, not launched again.
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);

    pushSwarmRun(
      swarmLaunchRecord([
        { goalId: "journey-1", status: "started", runId: "run-1" },
        { goalId: "journey-2", status: "started", runId: "run-2" },
      ]),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("1 of 2 goals started"),
      ).not.toBeInTheDocument(),
    );
    expect(
      within(screen.getByRole("region", { name: "Wire up the subscription webhook" })).getAllByText("Pending").length,
    ).toBeGreaterThan(0);
  });

  it("says a generation was interrupted instead of looking untouched", async () => {
    // A generation in flight at unmount cannot be resumed — its request died
    // with the component — so the restored step has to explain itself.
    generateSwarmPersonaBatchMock.mockImplementation(
      () => new Promise(() => {}),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-generate-progress")).toBeVisible(),
    );

    remount();

    expect(
      await screen.findByText(/persona generation was interrupted/i),
    ).toBeVisible();
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
      "Support agents answering refunds",
    );
  });

  it("says an attachment read was interrupted instead of dropping the file silently", async () => {
    // Like a generation, a file read dies with the unmounted component, so
    // the restored Describe step must ask for the file again.
    openDescribe();
    fillDescribe();
    const pending = Object.assign(new File(["x"], "research.md"), {
      text: () => new Promise<string>(() => {}),
    });
    fireEvent.change(screen.getByTestId("new-swarm-describe-file-input"), {
      target: { files: [pending] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-continue")).toBeDisabled(),
    );

    remount();

    expect(
      await screen.findByTestId("new-swarm-describe-attach-error"),
    ).toHaveTextContent(
      "Reading research.md was interrupted when this view reloaded. Attach it again.",
    );
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
      "Support agents answering refunds",
    );
    // The dead read no longer holds Continue.
    expect(screen.getByTestId("new-swarm-continue")).not.toBeDisabled();

    // The file is still missing, so the notice survives a second remount...
    remount();
    expect(
      await screen.findByTestId("new-swarm-describe-attach-error"),
    ).toHaveTextContent("Reading research.md was interrupted");

    // ...and goes away once a file is attached.
    fireEvent.change(screen.getByTestId("new-swarm-describe-file-input"), {
      target: { files: [textFile("Persona: Maya.", "research.md")] },
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId("new-swarm-describe-attach-error"),
      ).toBeNull(),
    );
    remount();
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
        "Support agents answering refunds\n\nPersona: Maya.",
      ),
    );
    expect(screen.queryByTestId("new-swarm-describe-attach-error")).toBeNull();
  });

  it("discards confirm details on cancel and remembers the submitted description", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    // Back to Describe, then Cancel out of the flow entirely.
    fireEvent.click(
      screen.getByRole("button", { name: /^back to describe$/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    remount();

    expect(screen.getByTestId("new-swarm-describe-step")).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-proposed-personas"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue(
      "Support agents answering refunds",
    );
  });

  it("compares edits with the setup submitted on Continue", async () => {
    saveLastSwarmDescribeSetup("proj-1", "user-1", {
      description: "Original description",
      reusedIds: [],
      targetState: emptyComposerState(),
    });
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();
    fillDescribe("");
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    fireEvent.click(screen.getByRole("button", { name: /^back to describe$/i }));

    fillDescribe("Original description");
    fireEvent.click(screen.getByRole("button", { name: "Remove Ana" }));
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(toast.info).toHaveBeenCalledWith("New swarm draft discarded");
    remount();
    expect(screen.getByTestId("new-swarm-describe-input")).toHaveValue("");
    expect(screen.getByTestId("new-swarm-attached-personas")).toHaveTextContent(
      "Ana",
    );
  });

  it("says what stage it is in while generation runs", async () => {
    generateSwarmPersonaBatchMock.mockImplementation(
      () => new Promise(() => {}),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    const progress = await screen.findByTestId("new-swarm-generate-progress");
    // Quick look = 3 personas × 5 goals; the line names the work, not a fake ETA.
    await waitFor(() =>
      expect(progress).toHaveTextContent(
        /writing 3 personas with up to 5 goals each/i,
      ),
    );
  });
});

// BB-121: the redesigned Describe step. These cover what the redesign ADDED —
// the stepper, the required name, the scope control's copy, and the attached-
// persona rows — rather than restating the gating the suite already covers.
describe("SwarmsTab — Describe step (Production Redesign)", () => {
  it("leads with the stepper, Describe current and nothing clickable behind it", () => {
    openDescribe();

    const stepper = screen.getByTestId("new-swarm-progress");
    expect(stepper).toHaveTextContent("Describe");
    expect(stepper).toHaveTextContent("Confirm details");
    expect(stepper).toHaveTextContent("Run swarm");
    expect(stepper).not.toHaveTextContent("Findings");
    expect(stepper).not.toHaveTextContent(/\bDone\b/);

    const current = within(stepper)
      .getAllByRole("listitem")
      .filter((item) => item.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent("Describe");
    // Step one: there is nothing completed to go back to.
    expect(within(stepper).queryAllByRole("button")).toHaveLength(0);
  });

  it("shows the redesigned title, subtitle and back link", () => {
    openDescribe();

    expect(
      screen.getByRole("heading", { name: "Create a swarm" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "See how simulated users complete tasks across clients.",
      ),
    ).toBeVisible();

    // A real draft so the discard toast is due on this exit too.
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    fireEvent.click(screen.getByTestId("new-swarm-back-to-swarms"));
    expect(navigateMock).toHaveBeenCalledWith("/swarms");
    // BB-64: the back link is leaveFlow's second exit, so it discards the
    // draft and acknowledges it just like Cancel does.
    expect(toast.info).toHaveBeenCalledWith("New swarm draft discarded");
  });

  it("disables Leave on the run screen while a launch is in flight", async () => {
    launchSwarmRunMock.mockImplementation(() => new Promise(() => {}));
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    const back = screen.getByRole("button", { name: "Leave" });
    await waitFor(() => expect(back).toBeDisabled());
    // A disabled control ignores the click: no discard toast over a live launch.
    fireEvent.click(back);
    expect(toast.info).not.toHaveBeenCalledWith("New swarm draft discarded");
  });

  it("blocks BOTH exits while generation is in flight, and neither fires a toast", async () => {
    // The footer Cancel and the ← Swarms link both run leaveFlow. Generation
    // awaits resolveTargets (which can mint rows) and then writes personas, so
    // leaving mid-generation would announce a discard over a live batch. Hold
    // generation open to sit in that window.
    generateSwarmPersonaBatchMock.mockImplementation(
      () => new Promise(() => {}),
    );
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-generate-progress");

    const cancel = screen.getByRole("button", { name: /^cancel$/i });
    const back = screen.getByTestId("new-swarm-back-to-swarms");
    expect(cancel).toBeDisabled();
    expect(back).toBeDisabled();
    // Even if a click slips past the disabled state, leaveFlow refuses while a
    // batch is running — no discard toast, no navigation away from the flow.
    fireEvent.click(cancel);
    fireEvent.click(back);
    expect(toast.info).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalledWith("/swarms");
  });

  it("re-enables the ← Swarms exit when the launch preflight fails", async () => {
    // Reused persona so Continue skips generation; the launch preflight is then
    // the resolveTargets call that fails. No saved env → the target is a client
    // (ad-hoc), so a generic ensureAdhoc rejection (not the "old backend"
    // adhoc-unavailable signal) throws all the way to the preflight catch.
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-existing", name: "Reconcile payouts", goal: "Reconcile" },
    ];
    environmentsRef.current = [];
    environments = environmentsRef.current;
    ensureAdhocEnvironmentsMock.mockRejectedValue(new Error("resolve failed"));
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    // Assert the COPY, not just "an alert": it states out loud that the failure
    // came through the resolveTargets throw (the mock's message), and would
    // fail if a later change skipped resolveTargets or routed to the other
    // bail-out. The ensureAdhoc call confirms the ad-hoc resolve path ran at all
    // rather than the preflight guard short-circuiting it.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "resolve failed",
    );
    expect(ensureAdhocEnvironmentsMock).toHaveBeenCalled();
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
    // The whole point of moving the latch ahead of the await: the finally
    // re-enabled the exit instead of stranding it disabled with no way out.
    expect(screen.getByTestId("new-swarm-back-to-swarms")).not.toBeDisabled();
  });

  it("names the swarm from the date suggestion, not from the description paragraph", async () => {
    openDescribe();
    fireEvent.change(screen.getByTestId("new-swarm-describe-input"), {
      target: { value: "Support agents answering refunds" },
    });
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await vi.waitFor(() => {
      expect(createSwarmMock).toHaveBeenCalled();
    });
    expect(createSwarmMock.mock.calls[0][0]).toMatchObject({
      description: "Support agents answering refunds",
    });
    expect(createSwarmMock.mock.calls[0][0].name).toMatch(/^Swarm · /);
  });

  it("does not ask for a name or scope on Describe", () => {
    openDescribe();
    expect(screen.queryByTestId("new-swarm-name")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-persona-iterations"),
    ).not.toBeInTheDocument();
  });

  it("shows each persona’s conversation count when selected on Confirm", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    for (const choice of screen.getAllByTestId("new-swarm-persona-compact")) {
      fireEvent.click(choice);
      expect(screen.getByRole("spinbutton", { name: "Conversations per goal" })).toHaveValue(1);
      expect(choice).toHaveAttribute("aria-current", "true");
    }
    expect(
      screen.getByTestId("new-swarm-conversation-personas"),
    ).toHaveTextContent(/^Across 2 personas$/);
  });

  it("keeps a usable count when the counter is cleared", async () => {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const counter = screen.getAllByTestId("new-swarm-persona-iterations")[0];
    fireEvent.change(counter, { target: { value: "" } });

    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/2 conversations/i);

    fireEvent.blur(counter);
    expect(counter).toHaveValue(1);
  });

  it("takes a typed count instead of appending it to the current one", async () => {
    // Clamping every keystroke turned the "1" already in the field plus a
    // typed "2" into 12, which snapped straight to the maximum.
    const user = userEvent.setup();
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const counter = screen.getAllByTestId("new-swarm-persona-iterations")[0];
    await user.click(counter);
    await user.keyboard("2");

    expect(counter).toHaveValue(2);
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/3 conversations/i);
  });

  it("keeps taking typed counts while the field stays focused", async () => {
    // The first keystroke replaces the selection, but the second lands next to
    // it: "2" then "3" read as 23, which used to settle on the maximum.
    const user = userEvent.setup();
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const counter = screen.getAllByTestId("new-swarm-persona-iterations")[0];
    await user.click(counter);
    await user.keyboard("2");
    await user.keyboard("3");

    expect(counter).toHaveValue(3);
    fireEvent.blur(counter);
    expect(counter).toHaveValue(3);
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/4 conversations/i);
  });

  it("takes the digit typed before the current one, not the one it displaced", async () => {
    // The caret does not have to sit at the end: Home then "2" over a 3 grows
    // the text to 23, where keeping the last character would drop the 2 and
    // silently leave the old count standing.
    const user = userEvent.setup();
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const counter = screen.getAllByTestId("new-swarm-persona-iterations")[0];
    await user.click(counter);
    await user.keyboard("3");
    fireEvent.change(counter, { target: { value: "23" } });

    expect(counter).toHaveValue(2);
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/3 conversations/i);
  });

  it("refuses a digit that no count can be, instead of showing it", async () => {
    // "1" then "0" is 10, out of range. The 0 must not sit in the field as
    // though the control accepted zero iterations.
    const user = userEvent.setup();
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");

    const counter = screen.getAllByTestId("new-swarm-persona-iterations")[0];
    await user.click(counter);
    await user.keyboard("0");

    expect(counter).toHaveValue(1);
    fireEvent.blur(counter);
    expect(counter).toHaveValue(1);
  });
  it("moves only the persona whose counter was touched", async () => {
    // The whole reason the control left the footer: two personas can carry
    // different goal counts, so one number cannot size both.
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/2 conversations/i);

    fireEvent.click(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    );

    expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent(
      /1 goal . 2 = 2 conversations/i,
    );
    fireEvent.click(screen.getAllByTestId("new-swarm-persona-compact")[1]);
    expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent(
      /1 goal . 1 = 1 conversation/i,
    );
    expect(
      screen.getByTestId("new-swarm-launch-session-estimate"),
    ).toHaveTextContent(/3 conversations/i);
  });

  it("lists attached personas as removable rows, not as a checklist", () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    openDescribe();

    const description = screen.getByTestId("new-swarm-describe-input");
    fireEvent.click(screen.getByRole("button", { name: /^Write a description/ }));
    expect(description).toHaveFocus();
    expect(
      screen.getByRole("button", { name: /^Use saved personas/ }),
    ).toBeVisible();

    // Nothing attached yet: the rows only exist once a persona is picked.
    expect(
      screen.queryByTestId("new-swarm-attached-personas"),
    ).not.toBeInTheDocument();

    pickExistingPersona(/include ana/i);
    const attached = screen.getByTestId("new-swarm-attached-personas");
    expect(attached).toHaveTextContent("Ana");
    expect(attached).toHaveTextContent("Ops");

    fireEvent.click(screen.getByRole("button", { name: /remove ana/i }));
    expect(
      screen.queryByTestId("new-swarm-attached-personas"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-continue")).toBeDisabled();
  });

  it("keeps the persona picker available with an empty state", () => {
    existingPersonas = [];
    openDescribe();

    fireEvent.click(screen.getByRole("button", { name: /^Use saved personas/ }));
    expect(
      screen.getByText("This project has no saved personas yet."),
    ).toBeVisible();
  });
});

// BB-122: Confirm personas. These cover what the redesign added — the shared
// header, the Edit affordance, adding existing personas from this step, and the
// renamed primary — plus the promise the task is built on: every field editable
// without leaving the page.
describe("SwarmsTab — Confirm personas (Production Redesign)", () => {
  async function reachConfirm() {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
  }

  it("carries the same header, with Describe done and Confirm current", async () => {
    await reachConfirm();

    const stepper = screen.getByTestId("new-swarm-progress");
    const current = within(stepper)
      .getAllByRole("listitem")
      .filter((item) => item.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent("Confirm details");

    // Describe is complete, so it is the one step offered as a way back.
    expect(
      within(stepper)
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-label")),
    ).toEqual(["Back to Describe"]);

    // The old chrome bar is Running's alone now.
    expect(screen.getByTestId("new-swarm-back-to-swarms")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^cancel$/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the redesigned title and the swarm total on Confirm", async () => {
    await reachConfirm();

    expect(
      screen.getByRole("heading", {
        name: "Review personas and goals",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Environment" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add persona" })).toBeVisible();
    expect(
      screen.getByTestId("new-swarm-conversation-total"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/run \d+ sessions? total in this swarm/i),
    ).not.toBeInTheDocument();
  });

  it("shows the persona name and role in the list", async () => {
    await reachConfirm();

    const card = screen.getAllByTestId("new-swarm-persona-compact")[0];
    expect(card).toHaveTextContent("Refund Chaser");
    expect(card).toHaveTextContent("Support agent");
  });

  it("puts Edit and Remove on the card, not behind an overflow menu", async () => {
    await reachConfirm();

    const card = screen.getByTestId("new-swarm-persona-summary");
    // Both are real, visible buttons — the whole point of the step is that the
    // slate is editable, and a hover-only affordance does not say so.
    const edit = within(card).getByRole("button", { name: /^edit persona /i });
    expect(edit).toBeVisible();
    expect(
      within(card).getByRole("button", { name: /^remove persona /i }),
    ).toBeVisible();

    fireEvent.click(edit);
    expect(
      await screen.findByTestId("new-swarm-persona-detail"),
    ).toBeInTheDocument();
  });

  it("shows the selected persona’s goals without opening the editor", async () => {
    await reachConfirm();

    const choices = screen.getAllByTestId("new-swarm-persona-compact");
    expect(choices[0]).toHaveAttribute("aria-current", "true");
    fireEvent.click(choices[1]);
    expect(choices[1]).toHaveAttribute("aria-current", "true");
    expect(choices[0]).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("new-swarm-persona-summary")).toBeVisible();
    expect(screen.queryByTestId("new-swarm-persona-detail")).toBeNull();
  });

  it("edits every field of a proposed persona in place, then closes on Save", async () => {
    await reachConfirm();
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");

    fireEvent.change(within(detail).getByLabelText("Persona name"), {
      target: { value: "Renamed persona" },
    });
    fireEvent.change(within(detail).getByLabelText("Persona role"), {
      target: { value: "Renamed role" },
    });
    fireEvent.change(within(detail).getByLabelText("Use cases and context"), {
      target: { value: "Fresh context" },
    });

    expect(
      within(detail).getByDisplayValue("Renamed persona"),
    ).toBeInTheDocument();
    expect(
      within(detail).getByDisplayValue("Renamed role"),
    ).toBeInTheDocument();
    expect(
      within(detail).getByDisplayValue("Fresh context"),
    ).toBeInTheDocument();

    // In-memory edits already landed, so Save is only "done here" — and it is
    // live regardless, because a dead button is not a way out of the editor.
    const save = within(detail).getByTestId("new-swarm-persona-save");
    expect(save).not.toBeDisabled();
    fireEvent.click(save);

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
    // The edit survived the collapse.
    expect(screen.getByTestId("new-swarm-proposed-personas")).toHaveTextContent(
      "Renamed persona",
    );
  });

  it.each([
    { label: "Persona name", max: 120, message: "Shorten this to 120 characters or fewer. It has 121 now." },
    { label: "Persona role", max: 120, message: "Shorten this to 120 characters or fewer. It has 121 now." },
    { label: "Use cases and context", max: 2_000, message: "Shorten this to 2,000 characters or fewer. It has 2,001 now." },
    { label: "Goal", max: 1_000, message: "Shorten this to 1,000 characters or fewer. It has 1,001 now." },
  ])("holds Save and Start swarm while a proposed $label is past its limit", async ({ label, max, message }) => {
    await reachConfirm();
    editReviewedPersona();
    const detail = await screen.findByTestId("new-swarm-persona-detail");
    const input = within(detail).getAllByLabelText(label)[0]!;
    const save = within(detail).getByTestId("new-swarm-persona-save");

    fireEvent.change(input, { target: { value: "x".repeat(max + 1) } });
    expect(input).toHaveAccessibleDescription(message);
    expect(save).toBeDisabled();

    // Escape closes the editor and keeps a proposed persona's text, so the
    // launch itself has to refuse it.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("new-swarm-persona-detail")).toBeNull();
    expect(screen.getByTestId("new-swarm-launch")).toBeDisabled();

    editReviewedPersona();
    const reopened = await screen.findByTestId("new-swarm-persona-detail");
    fireEvent.change(within(reopened).getAllByLabelText(label)[0]!, {
      target: { value: "x".repeat(max) },
    });
    expect(within(reopened).queryByRole("alert")).toBeNull();
    expect(within(reopened).getByTestId("new-swarm-persona-save")).toBeEnabled();
    expect(screen.getByTestId("new-swarm-launch")).toBeEnabled();
  });

  it("ignores long text in a persona with no goals, which the launch skips", async () => {
    await reachConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Add persona" }));
    fireEvent.click(screen.getByRole("button", { name: "New persona" }));
    const name = screen.getByDisplayValue("New persona");
    fireEvent.change(name, { target: { value: "x".repeat(121) } });
    fireEvent.keyDown(name, { key: "Escape" });

    expect(screen.getByTestId("new-swarm-launch")).toBeEnabled();
  });

  it("adds an existing persona from this step, and stops offering it once added", async () => {
    existingPersonas = [
      { _id: "p-9", personaId: "p9", name: "Zoe", role: "Support", notes: "" },
    ];
    await reachConfirm();

    const addPersona = screen.getByRole("button", { name: "Add persona" });
    fireEvent.click(addPersona);
    const picker = within(screen.getByRole("dialog"));
    expect(picker.getAllByRole("button")[0]).toHaveTextContent("New persona");
    fireEvent.click(screen.getByRole("button", { name: /^add zoe$/i }));

    const reused = await screen.findByTestId("new-swarm-reused-personas");
    expect(reused).toHaveTextContent("Zoe");
    expect(addPersona).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(addPersona);
    expect(screen.getByRole("button", { name: "New persona" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^add zoe$/i })).toBeNull();
  });

  it("names the primary Start swarm, with Back beside it", async () => {
    await reachConfirm();

    expect(screen.getByTestId("new-swarm-launch")).toHaveTextContent(
      "Start swarm",
    );
    expect(screen.getByRole("button", { name: /^back$/i })).toBeVisible();
  });
});

describe("SwarmsTab — expanded persona card is the editor, not the list row", () => {
  async function expandFirstPersona() {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
    editReviewedPersona();
    return screen.findByTestId("new-swarm-persona-detail");
  }

  it("carries no Remove and no close control — those belong to the collapsed card", async () => {
    const detail = await expandFirstPersona();

    expect(
      within(detail).queryByRole("button", { name: /^remove persona /i }),
    ).not.toBeInTheDocument();
    expect(
      within(detail).queryByRole("button", { name: /close persona detail/i }),
    ).not.toBeInTheDocument();
    // Save changes is the one control the header carries.
    expect(within(detail).getByTestId("new-swarm-persona-save")).toBeVisible();

    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));
    expect(screen.getByRole("button", { name: /^remove persona /i })).toBeVisible();
  });

  it("takes focus on open, so Escape has somewhere to fire from", async () => {
    // The Edit button that opens the panel unmounts on the same commit, so
    // without this focus falls to <body> and the keydown handler never sees
    // Escape. Firing keyDown at the panel element directly — which the first
    // version of this test did — passes either way and proves nothing.
    const detail = await expandFirstPersona();

    await vi.waitFor(() => {
      expect(document.activeElement).toBe(detail);
    });

    // Dispatched from wherever focus actually is, the way a user reaches it.
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
  });

  it("bubbles Escape out of a field the user is typing in", async () => {
    // Focus starts on the container but moves as soon as anyone edits, so the
    // handler has to catch the event on its way up too.
    const detail = await expandFirstPersona();
    const name = within(detail).getByLabelText("Persona name");
    name.focus();

    fireEvent.keyDown(name, { key: "Escape" });

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
  });
});

describe("SwarmsTab — a reused persona whose save fails", () => {
  const ANA = {
    _id: "p-1",
    personaId: "p1",
    name: "Ana",
    role: "Ops",
    notes: "Closes the books monthly.",
  };
  const JOURNEY = {
    _id: "j-existing",
    name: "Reconcile payouts",
    goal: "Reconcile",
    hostIds: ["host-1"],
    environmentIds: ["env-1"],
    config: { sessionsPerTarget: 1, maxTurns: 6 },
  };

  async function openReusedPersona() {
    existingPersonas = [ANA];
    personaJourneys = [JOURNEY];
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    editReviewedPersona();
    return screen.findByTestId("new-swarm-persona-detail");
  }

  // `saveReused` is invoked with `void`, so before this had a catch a rejected
  // write was an unhandled promise: no toast, no console, nothing on screen.
  it("reports a failed persona write and keeps the draft on screen", async () => {
    updatePersonaMock.mockRejectedValue(new Error("persona rejected"));
    const detail = await openReusedPersona();

    fireEvent.change(within(detail).getByLabelText("Persona role"), {
      target: { value: "Finance ops" },
    });
    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));

    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("persona rejected"),
      );
    });
    // ONCE. `savePersonaField` also toasts and rethrows, so routing Confirm's
    // save through it showed the same error twice; the flow gets the raw
    // mutation instead.
    expect(toast.error).toHaveBeenCalledTimes(1);
    // Still open, still holding the edit, so it can be retried.
    expect(screen.getByTestId("new-swarm-persona-detail")).toBeInTheDocument();
    expect(within(detail).getByLabelText("Persona role")).toHaveValue(
      "Finance ops",
    );
  });

  it("formats reused-persona save errors for ConvexError and plain server errors", async () => {
    const detail = await openReusedPersona();

    fireEvent.change(within(detail).getByLabelText("Persona role"), {
      target: { value: "Finance ops" },
    });

    updatePersonaMock.mockRejectedValueOnce(
      new ConvexError("This project has reached its persona limit"),
    );
    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "This project has reached its persona limit",
      );
    });

    vi.mocked(toast.error).mockClear();
    updatePersonaMock.mockRejectedValueOnce(
      new Error(
        "[CONVEX M(personas:updatePersona)] [Request ID: da0bbc6cf9261481] Server Error\n  Called by client",
      ),
    );
    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    const message = String(vi.mocked(toast.error).mock.calls[0]?.[0] ?? "");
    expect(message).not.toContain("[CONVEX");
    expect(message).not.toContain("Called by client");
    expect(message).not.toMatch(/\b[45]\d{2}\b/);
  });

  it("blocks an existing persona's goal past its limit and saves it at the limit", async () => {
    const detail = await openReusedPersona();
    const goal = within(detail).getByLabelText("Goal");
    const save = within(detail).getByTestId("new-swarm-persona-save");

    fireEvent.change(goal, { target: { value: "g".repeat(1_001) } });
    expect(goal).toHaveAccessibleDescription(
      "Shorten this to 1,000 characters or fewer. It has 1,001 now.",
    );
    fireEvent.click(save);
    expect(updateJourneyMock).not.toHaveBeenCalled();

    fireEvent.change(goal, { target: { value: "g".repeat(1_000) } });
    fireEvent.click(save);
    await vi.waitFor(() =>
      expect(updateJourneyMock).toHaveBeenCalledWith({
        journeyRefId: "j-existing",
        goal: "g".repeat(1_000),
      }),
    );
  });
  it("reports a failed goal write and keeps the draft on screen", async () => {
    updateJourneyMock.mockRejectedValue(new Error("goal rejected"));
    const detail = await openReusedPersona();

    fireEvent.change(within(detail).getByLabelText("Goal"), {
      target: { value: "Reconcile payouts weekly" },
    });
    fireEvent.click(within(detail).getByTestId("new-swarm-persona-save"));

    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("goal rejected"),
      );
    });
    expect(screen.getByTestId("new-swarm-persona-detail")).toBeInTheDocument();
    expect(within(detail).getByLabelText("Goal")).toHaveValue(
      "Reconcile payouts weekly",
    );
  });

  it("keeps a saved persona draft until the author confirms a switch", async () => {
    const user = userEvent.setup();
    existingPersonas = [ANA, { ...ANA, _id: "persona-bo", name: "Bo" }];
    personaJourneys = [JOURNEY];
    openDescribe();
    pickExistingPersona(/include ana/i);
    pickExistingPersona(/include bo/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    const personas = await screen.findByTestId("new-swarm-reused-personas");
    const ana = within(personas).getByRole("button", { name: /ana/i });
    const bo = within(personas).getByRole("button", { name: /bo/i });
    editReviewedPersona(ana);

    const role = screen.getByLabelText("Persona role");
    fireEvent.change(role, { target: { value: "Finance ops" } });
    fireEvent.click(ana);
    expect(role).toHaveValue("Finance ops");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    bo.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("alertdialog", {
      name: "Discard persona changes?",
    });
    expect(
      within(dialog).getByRole("button", { name: "Keep editing" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(role).toHaveValue("Finance ops");
    await waitFor(() => expect(bo).toHaveFocus());

    await user.keyboard("{Enter}");
    await user.tab();
    expect(screen.getByRole("button", { name: "Discard changes" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(bo).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(bo).toHaveFocus());
    expect(updatePersonaMock).not.toHaveBeenCalled();

    editReviewedPersona(ana);
    expect(screen.getByLabelText("Persona role")).toHaveValue("Ops");
  });

  /**
   * Escape is a CANCEL for a reused persona, not just a collapse.
   *
   * Keeping the draft instead would leave an edit that the collapsed card
   * doesn't show and the launch doesn't use: the swarm runs with the stored
   * values and the user only learns their typing did nothing afterwards.
   */
  it("discards a reused persona's unsaved edits on Escape, and says so", async () => {
    const detail = await openReusedPersona();

    fireEvent.change(within(detail).getByLabelText("Persona role"), {
      target: { value: "Finance ops" },
    });
    fireEvent.keyDown(within(detail).getByLabelText("Persona role"), {
      key: "Escape",
    });

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
    // Nothing reached the shared row.
    expect(updatePersonaMock).not.toHaveBeenCalled();
    // Silently dropping typed text is the other half of the same problem.
    expect(toast.info).toHaveBeenCalledWith(
      expect.stringContaining("Discarded unsaved changes to Ana"),
    );

    // Reopening shows the stored persona, not the abandoned draft.
    editReviewedPersona();
    const reopened = await screen.findByTestId("new-swarm-persona-detail");
    expect(within(reopened).getByLabelText("Persona role")).toHaveValue("Ops");
  });

  it("says nothing when Escape closes a panel nobody edited", async () => {
    const detail = await openReusedPersona();

    fireEvent.keyDown(detail, { key: "Escape" });

    await vi.waitFor(() => {
      expect(
        screen.queryByTestId("new-swarm-persona-detail"),
      ).not.toBeInTheDocument();
    });
    // A discard notice for a discard that didn't happen is just noise.
    expect(toast.info).not.toHaveBeenCalled();
    expect(updatePersonaMock).not.toHaveBeenCalled();
  });
});

describe("SwarmsTab — Confirm keeps reused personas in their cards", () => {
  function setEnvironments(rows: Array<Record<string, unknown>>) {
    environmentsRef.current = rows as typeof environmentsRef.current;
    environments = environmentsRef.current;
  }

  it.each([
    ["the selected environment", { environmentIds: ["env-1"] }, false],
    ["another environment", { environmentIds: ["env-2"] }, true],
    ["a legacy client", { hostIds: ["host-2"] }, true],
  ])(
    "does not repeat persona summaries for goals from %s",
    async (_label, origin, showsWarning) => {
      existingPersonas = [
        { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
      ];
      personaJourneys = [
        { _id: "j-1", name: "Reconcile payouts", goal: "Reconcile", ...origin },
      ];
      openDescribe();
      pickExistingPersona(/include ana/i);
      fireEvent.click(screen.getByTestId("new-swarm-continue"));
      const personas = await screen.findByTestId("new-swarm-reused-personas");
      await waitFor(() => expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent("1 goal"));

      expect(
        within(personas).getByTestId("new-swarm-persona-compact"),
      ).toHaveTextContent("Ana");
      expect(
        screen.queryByTestId("new-swarm-confirm-env-moves"),
      ).not.toBeInTheDocument();
      if (showsWarning) {
        const warning = await screen.findByTestId(
          "new-swarm-confirm-env-move-warning",
        );
        expect(warning).toHaveAttribute("role", "alert");
        expect(warning).toHaveTextContent(
          "Some existing goals were written for a different setup and will run against the one selected for this swarm.",
        );
        expect(warning).not.toHaveTextContent("Ana");
      } else {
        expect(
          screen.queryByTestId("new-swarm-confirm-env-move-warning"),
        ).not.toBeInTheDocument();
      }
      expect(screen.queryByText(/authored against/)).not.toBeInTheDocument();
      expect(
        screen.queryByText(/Different server group/),
      ).not.toBeInTheDocument();

      editReviewedPersona(within(personas).getByTestId("new-swarm-persona-compact"));
      const detail = await screen.findByTestId("new-swarm-persona-detail");
      expect(within(detail).getByLabelText("Goal")).toHaveValue("Reconcile");
    },
  );

  it("shows one warning for multiple personas with moved goals", async () => {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
      { _id: "p-2", personaId: "p2", name: "Ben", role: "Dev", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-1", goal: "Reconcile", environmentIds: ["env-2"] },
    ];
    openDescribe();
    pickExistingPersona(/include ana/i);
    pickExistingPersona(/include ben/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    const personas = await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent("1 goal"));
    for (const choice of within(personas).getAllByTestId("new-swarm-persona-compact")) {
      fireEvent.click(choice);
      expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent("1 goal");
    }
    expect(
      screen.getAllByTestId("new-swarm-confirm-env-move-warning"),
    ).toHaveLength(1);
    expect(
      screen.queryByTestId("new-swarm-confirm-env-moves"),
    ).not.toBeInTheDocument();
  });

  it("keeps saved web clients but not apps while the web flag loads", async () => {
    hostsRef.current = [
      { hostId: "web", name: "Browser", runtime: "claude-web" },
      { hostId: "app", name: "Native", runtime: "claude-ios-app" },
    ];
    const targetState = emptyComposerState();
    targetState.customized = true;
    targetState.stack.hostIds = ["web", "app"];
    saveLastSwarmDescribeSetup("proj-1", "user-1", {
      description: "",
      reusedIds: [],
      targetState,
    });
    setEnvironments([]);
    render(createFlowTab());
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent("Browser"),
    );
    expect(screen.getByTestId("new-swarm-clients-picker")).not.toHaveTextContent("Native");
  });

  it("skips an unavailable app when seeding the first client", async () => {
    hostsRef.current = [
      { hostId: "app", name: "Native", runtime: "claude-ios-app" },
      { hostId: "host-1", name: "Claude" },
    ];
    setEnvironments([]);
    render(createFlowTab());
    await waitFor(() =>
      expect(screen.getByTestId("new-swarm-clients-picker")).toHaveTextContent("Claude"),
    );
  });

  it("re-seeds the target once hosts and environments land", async () => {
    // The latch was set BEFORE the seed was checked, so a mount where both
    // queries were momentarily empty latched forever: the composer stayed
    // blank for the rest of the flow and the launch had no target.
    hostsRef.current = [];
    setEnvironments([]);
    const view = render(createFlowTab());
    expect(
      screen.getByTestId("new-swarm-clients-picker"),
    ).toHaveTextContent(/no clients/i);

    hostsRef.current = [{ hostId: "host-1", name: "Claude" }];
    setEnvironments([
      {
        environmentId: "env-1",
        projectId: "proj-1",
        name: "Prod-like",
        hostId: "host-1",
        revision: 1,
      },
    ]);
    // Both queries land. In the app that re-renders the flow on its own; here
    // the rerender is what delivers the same thing.
    view.rerender(createFlowTab());

    await waitFor(() =>
      expect(
        screen.getByTestId("new-swarm-clients-picker"),
      ).toHaveTextContent(/claude/i),
    );
  });
});

/**
 * Confirm with `project-environments-enabled` OFF.
 *
 * The live configuration for every project but one: the composer shows clients
 * and models, the launch target is an ad-hoc row minted from them, and the
 * environment ids do not exist until the flow resolves. Confirm used to reach
 * the user with an empty selection and therefore say nothing at all: no target,
 * no move, and a session quote that ignored the fan-out width.
 */
describe("SwarmsTab: Confirm with the environments flag off", () => {
  function reuseAna(journeys: Array<Record<string, unknown>>) {
    environmentsFlagRef.current = false;
    environmentsRef.current = [];
    environments = environmentsRef.current;
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = journeys;
    openDescribe();
    pickExistingPersona(/include ana/i);
  }

  it("keeps reused personas in their cards without a repeated summary", async () => {
    reuseAna([
      {
        _id: "j-1",
        name: "Reconcile payouts",
        goal: "Reconcile",
        environmentIds: ["adhoc-host-2"],
      },
    ]);
    // The row that goal points at: ad-hoc, so it carries no name and every
    // named-only list in the app hides it. The move notice is the one place
    // that has to see it.
    environmentsRef.current = [
      {
        environmentId: "adhoc-host-2",
        projectId: "proj-1",
        hostId: "host-2",
        origin: "adhoc",
        revision: 1,
      },
    ] as typeof environmentsRef.current;
    environments = environmentsRef.current;
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    expect(
      await screen.findByTestId("new-swarm-confirm-env-move-warning"),
    ).toHaveTextContent(
      "Some existing goals were written for a different setup",
    );
    const personas = screen.getByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent("1 goal"));
    expect(
      within(personas).getByTestId("new-swarm-persona-compact"),
    ).toHaveTextContent("Ana");
    expect(
      screen.queryByTestId("new-swarm-confirm-env-moves"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/authored against/)).not.toBeInTheDocument();
  });

  it("quotes the fan-out it will actually launch", async () => {
    // It used to quote one conversation and then launch two targets, because
    // the estimate multiplies by the environment count and the selection was
    // still empty on this screen.
    reuseAna([
      {
        _id: "j-1",
        name: "Reconcile payouts",
        goal: "Reconcile",
        environmentIds: ["adhoc-host-1"],
      },
    ]);
    fireEvent.click(screen.getByTestId("new-swarm-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");

    await waitFor(() =>
      expect(
        screen.getByTestId("new-swarm-launch-session-estimate"),
      ).toHaveTextContent(/2 conversations/i),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalled());
    // The quote and the launch agree.
    expect(launchedGoal("j-1")?.environmentIds).toEqual([
      "adhoc-host-1",
      "adhoc-host-2",
    ]);
  });

  it("still reaches Confirm when the target cannot be resolved", async () => {
    // Resolving early must never strand a returning user: their goals carry
    // their own target, and the launch is what reports a broken one.
    ensureAdhocEnvironmentsMock.mockRejectedValue(new Error("resolve failed"));
    reuseAna([{ _id: "j-1", name: "Reconcile payouts", goal: "Reconcile" }]);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));

    const personas = await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(screen.getByTestId("new-swarm-persona-subtotal")).toHaveTextContent("1 goal"));
    expect(
      screen.queryByTestId("new-swarm-confirm-env-move-warning"),
    ).not.toBeInTheDocument();
  });
});

describe("SwarmsTab — sponsored conversations in the launch", () => {
  const previewRun = (sponsored: number, credits: number) => ({
    sponsored,
    credits,
    total: sponsored + credits,
    targets: [] as Array<{
      targetId: string;
      eligible: boolean;
      reason?: string;
    }>,
  });
  const supported = (
    runs: ReturnType<typeof previewRun>[],
    extra: { remaining?: number } = {},
  ) => ({
    supported: true,
    remaining: extra.remaining ?? 500,
    granted: 500,
    runs,
  });

  /** Ana, one saved goal, picked alone: reused-only, so every run has an id. */
  async function openReusedConfirm(goals = 1) {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = Array.from({ length: goals }, (_, i) => ({
      _id: `j-${i + 1}`,
      name: `Goal ${i + 1}`,
      goal: `Goal text ${i + 1}`,
    }));
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
  }

  /** The 409 the server refuses a launch with when the sponsored split moved. */
  const funding409 = (
    counts: { expected: number; actual: number; total: number } | null,
    launch?: LaunchRecordView,
  ) =>
    refusedLaunch(409, "Sponsored conversations changed.", {
      code: "swarm_funding_changed",
      details: {
        code: "swarm_funding_changed",
        ...(counts
          ? {
              expectedSponsored: counts.expected,
              actualSponsored: counts.actual,
              totalConversations: counts.total,
            }
          : {}),
      },
      ...(launch ? { launch } : {}),
    });
  /** The launch's first run was refused (409): its record says nothing started. */
  const firstRunRefused = (goals: TestLaunchGoal[]) =>
    funding409(
      { expected: 1, actual: 0, total: 1 },
      swarmLaunchRecord(goals, "stopped", {
        status: 409,
        code: "swarm_funding_changed",
        message: "Sponsored conversations changed.",
      }),
    );
  const notStarted = (...goalIds: string[]): TestLaunchGoal[] =>
    goalIds.map((goalId) => ({ goalId, status: "not_started" }));
  /** A launch stopped partway because the split moved under its next run. */
  const fundingStop = (goals: TestLaunchGoal[]) =>
    swarmLaunchRecord(goals, "stopped", {
      status: 409,
      code: "swarm_funding_changed",
      message: "Sponsored conversations changed.",
    });

  it("shows how many conversations MCPJam covers in the conversation total", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 1)], { remaining: 1 }),
    );
    await openReusedConfirm();

    const totals = screen.getByTestId("new-swarm-conversation-total");
    expect(
      await within(totals).findByTestId("new-swarm-sponsored-coverage"),
    ).toHaveTextContent(/^1 Covered by MCPJam$/);
    // The preview asked about exactly the run the launch will create, as the
    // swarm the launch makes it (a one-conversation goal would otherwise preview
    // as user testing, never sponsored, and launch sponsored).
    expect(fundingPreviewMock.mock.calls[0]![0]).toBe("proj-1");
    expect(fundingPreviewMock.mock.calls[0]![1]).toEqual([
      expect.objectContaining({ journeyRefId: "j-1", kind: "swarm" }),
    ]);
  });

  it("omits the coverage pill for a credit-funded target with zero sponsorship", async () => {
    fundingPreviewMock.mockResolvedValue({
      supported: true,
      remaining: 500,
      granted: 500,
      runs: [
        {
          sponsored: 0,
          credits: 2,
          total: 2,
          targets: [
            { targetId: "t1", eligible: false, reason: "harness_target" },
          ],
        },
      ],
    });
    await openReusedConfirm();

    await waitFor(() => expect(fundingPreviewMock).toHaveBeenCalled());
    expect(screen.queryByTestId("new-swarm-sponsored-coverage"))
      .not.toBeInTheDocument();
  });

  it("shows nothing when sponsorship does not apply, and holds each run to the server's preview", async () => {
    await openReusedConfirm();
    expect(
      screen.queryByTestId("new-swarm-sponsored-coverage"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    // Nothing shown is held as zero: the launch as a whole is not checked,
    // but each run keeps the count the server's preview gives it.
    expect(lastLaunch().expectedSponsored).toBe(0);
  });

  it("sends the sponsored count it showed with the launch", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(0, 1)]),
    );
    await openReusedConfirm(2);
    await screen.findByTestId("new-swarm-sponsored-coverage");

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(lastLaunch().expectedSponsored).toBe(1);
    expect(lastLaunch().goals?.map((goal) => goal.goalId)).toEqual([
      "j-1",
      "j-2",
    ]);
  });

  it("goes back to Confirm when the split moved before anything started, and launches again on the new one", async () => {
    fundingPreviewMock.mockResolvedValueOnce(supported([previewRun(1, 0)]));
    await openReusedConfirm();
    await screen.findByTestId("new-swarm-sponsored-coverage");

    // By the time the person launches, the allowance is gone.
    fundingPreviewMock.mockResolvedValue(supported([previewRun(0, 1)]));
    launchSwarmRunMock.mockRejectedValueOnce(
      funding409({ expected: 1, actual: 0, total: 1 }),
    );
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(
      /1 conversation will now use org credits[\s\S]*select start swarm to launch/i,
    );
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/no runs were launched/i)).not.toBeInTheDocument();
    // The notice explains the new funding and launching again goes ahead.
    expect(
      screen.queryByTestId("new-swarm-sponsored-coverage"),
    ).not.toBeInTheDocument();
    const refusedKey = lastLaunch().idempotencyKey;
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    expect(lastLaunch().expectedSponsored).toBe(0);
    // Planned and priced again, under a key of its own.
    expect(lastLaunch().idempotencyKey).not.toBe(refusedKey);
    await screen.findByTestId("new-swarm-running-step");
  });

  it("says it couldn't confirm the split when the launch could not be priced", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 0)]));
    await openReusedConfirm();
    await screen.findByTestId("new-swarm-sponsored-coverage");
    launchSwarmRunMock.mockRejectedValueOnce(funding409(null));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(
      /couldn't confirm how many conversations MCPJam covers[\s\S]*swarm hasn’t started/i,
    );
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
  });

  it("launches brand-new goals in one click", async () => {
    // New goals have no id until launch, so no split is on screen for them;
    // the server prices them and holds each run to its count.
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await openNewGoalsConfirm();
    expect(
      screen.queryByTestId("new-swarm-sponsored-coverage"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(1));
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    expect(lastLaunch().expectedSponsored).toBe(0);
    await screen.findByTestId("new-swarm-running-step");
    expect(
      screen.queryByTestId("new-swarm-funding-notice"),
    ).not.toBeInTheDocument();
  });

  async function openMixedConfirm() {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = [
      { _id: "j-1", name: "Saved goal", goal: "Existing goal text" },
    ];
    await openNewGoalsConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Add persona" }));
    fireEvent.click(screen.getByRole("button", { name: /^add ana$/i }));
    expect(
      await screen.findByTestId("new-swarm-sponsored-coverage"),
    ).toHaveTextContent(/^1 Covered by MCPJam$/);
    expect(screen.queryByText("Coverage for saved goals")).not.toBeInTheDocument();
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
  }

  it("a mixed swarm sends the count shown for its existing goals, in one click", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 1)]));
    await openMixedConfirm();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await screen.findByTestId("new-swarm-running-step");
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);
    expect(lastLaunch().goals).toHaveLength(3);
    expect(lastLaunch().expectedSponsored).toBe(1);
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
  });

  it("an unconfirmed split still says a goal could not be created", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 0)]));
    createJourneyMock.mockReset();
    createJourneyMock
      .mockRejectedValueOnce(new Error("Goal service unavailable"))
      .mockResolvedValueOnce({ _id: "journey-2" });
    await openMixedConfirm();
    launchSwarmRunMock.mockRejectedValueOnce(funding409(null));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(/couldn't confirm how many conversations MCPJam covers/i);
    await waitFor(() =>
      expect(alertText()).toMatch(/Goal service unavailable/),
    );
  });

  it("on a 409 for the first run: keeps the goals, refreshes the split and explains", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 0)]));
    await openReusedConfirm();
    await screen.findByTestId("new-swarm-sponsored-coverage");
    launchSwarmRunMock.mockRejectedValueOnce(firstRunRefused(notStarted("j-1")));
    const readsBefore = fundingPreviewMock.mock.calls.length;

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(
      /nothing was launched and nothing was moved to org credits/i,
    );
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
    // The split was re-read so the next launch is the one on screen.
    await waitFor(() =>
      expect(fundingPreviewMock.mock.calls.length).toBeGreaterThan(
        readsBefore,
      ),
    );
    expect(
      screen.queryByText(/no runs were launched/i),
    ).not.toBeInTheDocument();
  });

  // A goal that fails without taking its sponsored share moves the next run's
  // split. Hiding that failure behind "review the split" looped forever.
  it("names a goal that failed before the first run's 409", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await openReusedConfirm(2);
    await screen.findByTestId("new-swarm-sponsored-coverage");
    launchSwarmRunMock.mockRejectedValueOnce(
      firstRunRefused([
        { goalId: "j-1", status: "failed", error: "Network down" },
        { goalId: "j-2", status: "not_started" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(/changed before this launch started/i);
    await waitFor(() => expect(alertText()).toMatch(/Network down/));
  });

  it("on a 409 after some runs started: keeps them, stops the rest, and names the goals left", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await openReusedConfirm(2);
    await screen.findByTestId("new-swarm-sponsored-coverage");
    launchSwarmRunMock.mockResolvedValueOnce(
      launchingReply([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "pending" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");
    pushSwarmRun(
      fundingStop([
        { goalId: "j-1", status: "started", runId: "run-1" },
        ...notStarted("j-2"),
      ]),
    );

    const notice = await screen.findByTestId(
      "new-swarm-running-launch-notice",
    );
    expect(notice).toHaveTextContent(
      /Launched 1 of 2 runs[\s\S]*Review the split in New swarm before launching the rest/i,
    );
    expect(notice).toHaveTextContent(/Not started: Ana · /);
  });

  /** Two generated goals, both brand new: the first launch creates them. */
  async function openNewGoalsConfirm() {
    openDescribe();
    fillDescribe();
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-proposed-personas");
  }
  /**
   * Gets brand-new goals created and then stops on Confirm: the first run is
   * refused (409), so the goals exist and nothing launched.
   */
  async function refuseFirstLaunchOfNewGoals() {
    launchSwarmRunMock.mockRejectedValueOnce(
      firstRunRefused(notStarted("journey-1", "journey-2")),
    );
    await openNewGoalsConfirm();
    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-funding-notice");
  }
  const alertText = () =>
    screen
      .queryAllByRole("alert")
      .map((node) => node.textContent ?? "")
      .join(" ");

  it("keeps the partial-launch explanation on the Running screen, with any earlier failure, until dismissed", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0), previewRun(1, 0)]),
    );
    await openReusedConfirm(3);
    await screen.findByTestId("new-swarm-sponsored-coverage");
    launchSwarmRunMock.mockResolvedValueOnce(
      launchingReply([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "pending" },
        { goalId: "j-3", status: "pending" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");
    pushSwarmRun(
      fundingStop([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "failed", error: "Network down" },
        ...notStarted("j-3"),
      ]),
    );

    const notice = await screen.findByTestId(
      "new-swarm-running-launch-notice",
    );
    expect(notice).toHaveTextContent(
      /Launched 1 of 3 runs[\s\S]*Review the split in New swarm before launching the rest/i,
    );
    expect(notice).toHaveTextContent(/Network down/);
    fireEvent.click(within(notice).getByRole("button", { name: /dismiss/i }));
    expect(
      screen.queryByTestId("new-swarm-running-launch-notice"),
    ).not.toBeInTheDocument();
  });

  // The goals are real after the first launch attempt, and Confirm stays
  // editable. Lowering or raising a persona's iterations (the natural reaction
  // to "review the split") changed the estimate on screen but neither the split
  // that was previewed nor what launched, because both read the frozen targets.
  it("applies iterations changed after a launch stop to the preview and to the launch", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await refuseFirstLaunchOfNewGoals();
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    );

    // The split is asked about the run as it will now launch.
    await waitFor(() =>
      expect(
        fundingPreviewMock.mock.calls.some(
          (call) =>
            (call[1] as Array<{ sessionsPerTarget?: number }>)[0]
              ?.sessionsPerTarget === 2,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    // The goals were created once and stay created.
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
    expect(lastLaunch().goals).toEqual([
      { goalId: "journey-1", iterations: 2 },
      { goalId: "journey-2" },
    ]);
  });

  it("sends no iterations override for a goal whose counter was never changed", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await refuseFirstLaunchOfNewGoals();
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    for (const goal of lastLaunch().goals ?? []) {
      expect(goal).not.toHaveProperty("iterations");
    }
  });

  // After the first launch attempt the goals exist, and a retry or the launch
  // that follows a review stop runs THOSE goals. A persona removed here still
  // launched (spending allowance, or credits once it ran out) while the list and
  // the estimate said it was gone, and one added here was counted but never
  // created. Who is in the swarm is settled once its goals are.
  it("locks who is in the swarm once its goals exist, so the list, the estimate and the launch agree", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    launchSwarmRunMock.mockRejectedValueOnce(
      firstRunRefused(notStarted("journey-1", "journey-2")),
    );
    await openNewGoalsConfirm();
    // Before any goal exists the set is editable.
    for (const choice of screen.getAllByTestId("new-swarm-persona-compact")) {
      fireEvent.click(choice);
      expect(screen.getByRole("button", { name: /^remove persona/i })).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", { name: /^refund chaser/i }));
    expect(screen.getByRole("button", { name: "Add persona" })).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-confirm-locked"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-funding-notice");
    expect(createJourneyMock).toHaveBeenCalledTimes(2);

    expect(
      screen.queryByRole("button", { name: /^remove persona/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add persona" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-confirm-locked")).toHaveTextContent(
      /goals are already set/i,
    );
    // The counters stay live: they reach the preview and the launch.
    expect(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    ).toBeEnabled();

    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    // What launched is what was shown: both goals, none created twice.
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    expect(lastLaunch().goals).toHaveLength(2);
    expect(createJourneyMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a created persona's goals readable but not editable", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await refuseFirstLaunchOfNewGoals();

    fireEvent.click(
      screen.getByRole("button", { name: /^view persona refund chaser/i }),
    );

    const detail = await screen.findByTestId("new-swarm-persona-detail");
    expect(within(detail).getByLabelText("Persona name")).toHaveAttribute(
      "readonly",
    );
    expect(
      within(detail).queryByTestId("new-swarm-add-goal"),
    ).not.toBeInTheDocument();
    expect(
      within(detail).queryByRole("button", { name: /^remove goal/i }),
    ).not.toBeInTheDocument();
    // The goal reads as text, not as a field.
    expect(within(detail).queryByLabelText("Goal")).not.toBeInTheDocument();
  });

  // The failure was said on the stop, then cleared by the next click: the launch
  // that followed ran only what was created and ended in a plain success, so a
  // goal that never existed vanished without a word.
  it("still says a goal could not be created when the launch goes ahead after a launch stop", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 0)]));
    createJourneyMock.mockReset();
    createJourneyMock
      .mockRejectedValueOnce(new Error("Goal service unavailable"))
      .mockResolvedValueOnce({ _id: "journey-2" });
    await refuseFirstLaunchOfNewGoals();
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await screen.findByTestId("new-swarm-running-step");
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByTestId("new-swarm-running-launch-notice"),
    ).toHaveTextContent(
      "Launched 1 run. Part of this launch failed: Goal service unavailable.",
    );
  });

  it("keeps the reason a launch stopped partway on the Running screen", async () => {
    await openReusedConfirm(2);
    launchSwarmRunMock.mockResolvedValueOnce(
      launchingReply([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "starting" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");
    pushSwarmRun(
      swarmLaunchRecord(
        [
          { goalId: "j-1", status: "started", runId: "run-1" },
          { goalId: "j-2", status: "failed", error: "Network down" },
        ],
        "partial",
      ),
    );

    expect(
      await screen.findByTestId("new-swarm-running-launch-notice"),
    ).toHaveTextContent(/Launched 1 of 2 runs\.[\s\S]*Network down/);
  });

  it("keeps a usage-limit stop on the Running screen, with the limit's own next step", async () => {
    await openReusedConfirm(2);
    launchSwarmRunMock.mockResolvedValueOnce(
      launchingReply([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "pending" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");
    pushSwarmRun(
      swarmLaunchRecord(
        [
          { goalId: "j-1", status: "started", runId: "run-1" },
          ...notStarted("j-2"),
        ],
        "stopped",
        {
          status: 429,
          code: "user_rate_limit",
          message:
            "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
        },
      ),
    );

    expect(
      await screen.findByTestId("new-swarm-running-launch-notice"),
    ).toHaveTextContent(
      /Launched 1 of 2 runs\.[\s\S]*Use BYOK or try again tomorrow/,
    );
  });

  it("says nothing more when the launch was stopped on purpose", async () => {
    await openReusedConfirm(2);
    launchSwarmRunMock.mockResolvedValueOnce(
      launchingReply([
        { goalId: "j-1", status: "started", runId: "run-1" },
        { goalId: "j-2", status: "pending" },
      ]),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));
    await screen.findByTestId("new-swarm-running-step");
    pushSwarmRun(
      swarmLaunchRecord(
        [
          { goalId: "j-1", status: "started", runId: "run-1" },
          ...notStarted("j-2"),
        ],
        "stopped",
        { code: "STOPPED_BY_USER", message: "Stopped by a project member." },
      ),
    );

    expect(within(await screen.findByRole("region", { name: "Goal 2" })).getByText("Not started")).toBeVisible();
    expect(
      screen.queryByTestId("new-swarm-running-launch-notice"),
    ).not.toBeInTheDocument();
  });

  // The notice quotes the split as it was when the launch stopped. Changing a
  // counter refreshes the split above it, and a notice left behind would then
  // contradict the numbers it sits under.
  it("clears the stop notice when a counter changes, since the split it quoted is gone", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await refuseFirstLaunchOfNewGoals();

    fireEvent.click(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("new-swarm-funding-notice"),
      ).not.toBeInTheDocument(),
    );
  });

  // `shownSponsored` is null while the preview is not ready, so a click in that
  // window sent null and the launch stopped again with the first-review wording.
  it("holds Continue while the split is being re-read after a counter changed", async () => {
    fundingPreviewMock.mockResolvedValue(
      supported([previewRun(1, 0), previewRun(1, 0)]),
    );
    await refuseFirstLaunchOfNewGoals();
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));

    let release!: () => void;
    fundingPreviewMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve(supported([previewRun(2, 0), previewRun(1, 0)]));
        }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /more conversations per goal for refund chaser/i,
      }),
    );

    await waitFor(() => expect(submitLaunchEnabled()).toBe(false));
    expect(launchSwarmRunMock).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
  });

  it("locks a reused-only swarm the same way once its first launch attempt stopped", async () => {
    fundingPreviewMock.mockResolvedValue(supported([previewRun(1, 0)]));
    await openReusedConfirm(1);
    await screen.findByTestId("new-swarm-sponsored-coverage");
    expect(
      screen.getByRole("button", { name: /remove ana from this swarm/i }),
    ).toBeInTheDocument();
    launchSwarmRunMock.mockRejectedValueOnce(firstRunRefused(notStarted("j-1")));

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(
      await screen.findByTestId("new-swarm-funding-notice"),
    ).toHaveTextContent(/changed before this launch started/i);
    expect(
      screen.queryByRole("button", { name: /remove ana from this swarm/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add persona" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("new-swarm-confirm-locked")).toBeInTheDocument();
  });
});

describe("SwarmsTab — a New swarm launch the server refuses", () => {
  async function openReused(goals: Array<{ _id: string; name: string }>) {
    existingPersonas = [
      { _id: "p-1", personaId: "p1", name: "Ana", role: "Ops", notes: "" },
    ];
    personaJourneys = goals.map((goal) => ({ ...goal, goal: goal.name }));
    openDescribe();
    pickExistingPersona(/include ana/i);
    fireEvent.click(screen.getByTestId("new-swarm-continue"));
    await screen.findByTestId("new-swarm-reused-personas");
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
  }

  it("leaves a usage limit to its dialog and stays on Confirm", async () => {
    await openReused([{ _id: "j-1", name: "Reconcile payouts" }]);
    launchSwarmRunMock.mockRejectedValueOnce(
      refusedLaunch(429, "Daily MCPJam model limit reached.", {
        limitDialogRaised: true,
        launch: swarmLaunchRecord(
          [{ goalId: "j-1", status: "not_started" }],
          "stopped",
        ),
      }),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    await screen.findByTestId("new-swarm-confirm-step");
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    // The dialog carries the sentence and the actions that clear it.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
  });

  it("lists every problem the plan found on Confirm", async () => {
    await openReused([
      { _id: "j-1", name: "Reconcile payouts" },
      { _id: "j-2", name: "Close the month" },
    ]);
    launchSwarmRunMock.mockRejectedValueOnce(
      refusedLaunch(400, 'Goal "Reconcile payouts" is archived. 1 more problem blocks this launch.', {
        code: "VALIDATION_ERROR",
        details: {
          problems: [
            {
              goalId: "j-1",
              code: "archived",
              message:
                'Goal "Reconcile payouts" is archived. Remove it from the launch.',
            },
            {
              goalId: "j-2",
              code: "model_policy",
              message:
                "Goal \"Close the month\" can't run under this organization's model policy. Pick a model from an organization provider.",
            },
          ],
        },
      }),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^No runs were launched\./);
    expect(alert).toHaveTextContent(
      'Goal "Reconcile payouts" is archived. Remove it from the launch.',
    );
    expect(alert).toHaveTextContent(
      "Goal \"Close the month\" can't run under this organization's model policy.",
    );
    expect(
      screen.queryByTestId("new-swarm-running-step"),
    ).not.toBeInTheDocument();
  });

  it("starts a new launch after one in which every goal failed", async () => {
    await openReused([{ _id: "j-1", name: "Reconcile payouts" }]);
    launchSwarmRunMock.mockRejectedValueOnce(
      refusedLaunch(422, "This goal has no environments to run on. Add one, then launch again.", {
        launch: swarmLaunchRecord(
          [
            {
              goalId: "j-1",
              status: "failed",
              error:
                "This goal has no environments to run on. Add one, then launch again.",
            },
          ],
          "failed",
        ),
      }),
    );

    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No runs were launched. This goal has no environments to run on.",
    );
    const failedKey = lastLaunch().idempotencyKey;
    await waitFor(() => expect(submitLaunchEnabled()).toBe(true));
    fireEvent.click(screen.getByTestId("new-swarm-launch"));

    // Replaying that key would only answer with the failed launch again.
    await waitFor(() => expect(launchSwarmRunMock).toHaveBeenCalledTimes(2));
    expect(lastLaunch().idempotencyKey).not.toBe(failedKey);
    await screen.findByTestId("new-swarm-running-step");
  });
});
