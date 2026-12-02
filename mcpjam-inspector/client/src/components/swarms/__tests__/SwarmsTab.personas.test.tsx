/**
 * Personas configuration, roster navigation and conversation review.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProjectLinkTarget } from "@/components/sharing/project-link-share";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";

// NewJourneyButton's Advanced → Judge section pulls the model catalog via
// useAvailableModels (AppStateProvider-coupled); these tests render SwarmsTab
// without providers, so stub it to an empty catalog.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));

const persona = {
  _id: "persona-1",
  personaId: "p1",
  name: "Persona One",
  role: "tester",
  notes: "curious and impatient",
};

const {
  createPersonaMutation,
  updatePersonaMutation,
  deletePersonaMutation,
  updateJourneyMutation,
  runningPersonaRefIds,
  personaRows,
  journeyRows,
  sessionRows,
} = vi.hoisted(() => ({
  createPersonaMutation: vi.fn(),
  updatePersonaMutation: vi.fn(),
  deletePersonaMutation: vi.fn(),
  updateJourneyMutation: vi.fn().mockResolvedValue(undefined),
  runningPersonaRefIds: { current: [] as string[] },
  personaRows: {
    current: [] as {
      _id: string;
      personaId: string;
      name: string;
      role: string;
      notes: string;
    }[] | undefined,
  },
  journeyRows: { current: [] as Record<string, unknown>[] },
  sessionRows: { current: [] as Record<string, unknown>[] },
}));

const convex = { query: vi.fn().mockResolvedValue(null) };
vi.mock("convex/react", () => ({
  useConvex: () => convex,
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    switch (name) {
      case "personas:listPersonas":
        return personaRows.current;
      case "journeys:listJourneysByPersona":
        return journeyRows.current;
      case "hosts:listHosts":
        return [];
      case "journeyRuns:listRunningPersonaRefIds":
        return runningPersonaRefIds.current;
      default:
        return undefined;
    }
  },
  useMutation: (name: string) => {
    if (name === "personas:createPersona") return createPersonaMutation;
    if (name === "personas:updatePersona") return updatePersonaMutation;
    if (name === "personas:deletePersona") return deletePersonaMutation;
    if (name === "journeys:updateJourney") return updateJourneyMutation;
    return vi.fn().mockResolvedValue(undefined);
  },
  usePaginatedQuery: () => ({
    results: sessionRows.current,
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
}));

vi.mock("@/lib/swarm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swarm-api")>();
  return {
    ...actual,
    launchJourneyRun: vi.fn(),
  };
});

vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: ({
    threadId,
    shareTarget,
  }: {
    threadId: string;
    shareTarget?: ProjectLinkTarget;
  }) => (
    <p data-share-project={shareTarget?.projectId} data-share-path={shareTarget?.path}>
      Reader for {threadId}
    </p>
  ),
}));
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: () => null,
}));
vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="create-host-dialog" /> : null,
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: [],
    isLoading: false,
  }),
  useProjectServers: () => ({ servers: [], isLoading: false }),
  useDbUserReady: () => true,
}));
vi.mock("@/lib/scenario-session", () => ({
  getShareableAppOrigin: () => "https://app.test",
}));
vi.mock("@/components/swarms/SwarmsSessionsPanel", () => ({
  SwarmsSessionsPanel: () => null,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { SwarmsTab } from "../SwarmsTab";
import { openPersonasTab } from "./swarms-tab-test-helpers";

function renderPersonasTab() {
  render(<SwarmsTab projectId="proj-1" isAuthenticated />);
  openPersonasTab();
}

beforeEach(() => {
  vi.clearAllMocks();
  runningPersonaRefIds.current = [];
  personaRows.current = [persona];
  journeyRows.current = [];
  sessionRows.current = [];
  createPersonaMutation.mockResolvedValue({ _id: "persona-new" });
  updatePersonaMutation.mockResolvedValue({ ...persona });
  deletePersonaMutation.mockResolvedValue(undefined);
});

describe("SwarmsTab — persona create/edit", () => {
  it("offers persona creation when the roster is empty", async () => {
    personaRows.current = [];
    renderPersonasTab();

    expect(await screen.findByText("No saved personas yet")).toBeVisible();
    expect(screen.getByRole("button", { name: "New persona" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Generate persona" })).toBeEnabled();
  });

  it("shows the loading state before the roster arrives", async () => {
    personaRows.current = undefined;
    renderPersonasTab();

    expect(await screen.findByText("Loading personas…")).toBeVisible();
    expect(screen.queryByText("No saved personas yet")).toBeNull();
  });

  it("preselects the first persona on the Personas tab", async () => {
    renderPersonasTab();

    await waitFor(() => {
      expect(screen.getByLabelText("Use cases and context")).toBeTruthy();
    });
    expect(
      (screen.getByLabelText("Use cases and context") as HTMLTextAreaElement).value
    ).toBe("curious and impatient");
    expect(
      screen.queryByText("Select a persona to see its goals.")
    ).toBeNull();
  });

  it("creates a persona without opening a modal", async () => {
    renderPersonasTab();
    fireEvent.click(await screen.findByRole("button", { name: "New persona" }));

    await waitFor(() => {
      expect(createPersonaMutation).toHaveBeenCalledWith({
        projectId: "proj-1",
        name: "New persona",
        role: "Role",
      });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows save actions only when the draft changes and clears them on cancel", async () => {
    renderPersonasTab();
    const notes = await screen.findByLabelText("Use cases and context");
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();

    fireEvent.change(notes, { target: { value: "calm and thorough" } });
    fireEvent.blur(notes);
    expect(updatePersonaMutation).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(notes).toHaveValue("curious and impatient");
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });

  it("keeps a failed draft and retries the changed field", async () => {
    updatePersonaMutation.mockRejectedValueOnce(new Error("Unavailable"));
    renderPersonasTab();
    const role = await screen.findByLabelText("Role");
    fireEvent.change(role, { target: { value: "finance ops" } });

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t save persona changes. Try again.",
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
    expect(role).toHaveValue("finance ops");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument());
    expect(updatePersonaMutation).toHaveBeenCalledTimes(2);
    expect(updatePersonaMutation).toHaveBeenLastCalledWith({
      personaRefId: "persona-1",
      role: "finance ops",
    });
  });

  it("requires a role before saving and keeps edits to other fields", async () => {
    renderPersonasTab();
    const role = await screen.findByLabelText("Role");
    const notes = screen.getByLabelText("Use cases and context");
    fireEvent.change(role, { target: { value: "" } });
    fireEvent.change(notes, { target: { value: "Review disputed payouts" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a role before saving.");
    expect(updatePersonaMutation).not.toHaveBeenCalled();
    expect(notes).toHaveValue("Review disputed payouts");
  });

  it("switches personas from the title and confirms deletion before selecting the next persona", async () => {
    const user = userEvent.setup();
    const second = { ...persona, _id: "persona-2", name: "A long persona name that stays visible in the switcher" };
    const third = { ...persona, _id: "persona-3", name: "Persona Three" };
    personaRows.current = [persona, second, third];
    deletePersonaMutation.mockImplementation(async () => {
      personaRows.current = [persona, third];
    });
    renderPersonasTab();

    const trigger = await screen.findByRole("button", { name: persona.name });
    expect(trigger).toHaveTextContent("1 / 3");
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Draft role" } });
    trigger.focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitemradio", { name: second.name }));
    expect(await screen.findByRole("button", { name: second.name })).toHaveTextContent("2 / 3");
    expect(screen.getByLabelText("Role")).not.toHaveValue("Draft role");
    await user.click(screen.getByRole("button", { name: second.name }));
    await user.click(await screen.findByRole("menuitemradio", { name: persona.name }));
    expect(screen.getByLabelText("Role")).toHaveValue("Draft role");
    await user.click(screen.getByRole("button", { name: persona.name }));
    await user.click(await screen.findByRole("menuitemradio", { name: second.name }));

    await user.click(screen.getByRole("button", { name: "Persona actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete persona" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(deletePersonaMutation).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Delete persona" }));
    expect(await screen.findByRole("button", { name: third.name })).toHaveTextContent("2 / 2");
    expect(deletePersonaMutation).toHaveBeenCalledWith({ personaRefId: second._id });
  });

  it("saves avatar look changes from the picker via updatePersona", async () => {
    const { resolvePersonaPixelLook } = await import(
      "../persona-pixel-avatar"
    );
    const seeded = resolvePersonaPixelLook("persona-1");

    renderPersonasTab();
    fireEvent.click(await screen.findByTestId("persona-avatar-look-trigger"));
    fireEvent.click(screen.getByTestId("persona-avatar-next-shape"));

    await waitFor(() => {
      expect(updatePersonaMutation).toHaveBeenCalledWith({
        personaRefId: "persona-1",
        avatarShape: (seeded.shapeIndex + 1) % 6,
        avatarPalette: seeded.paletteIndex,
      });
    });
  });

  it("lights the profile avatar for a running persona", async () => {
    runningPersonaRefIds.current = ["persona-1"];
    renderPersonasTab();

    const avatar = within(await screen.findByTestId("persona-avatar-look-trigger")).getByTestId("persona-pixel-avatar");
    expect(avatar).toHaveAttribute("data-state", "running");
    expect(avatar).toHaveAttribute("data-busy", "true");
  });

  it("opens the exact filtered conversation in the full session reader", async () => {
    const user = userEvent.setup();
    sessionRows.current = [
      { id: "thread-1", startedAt: 1, status: "active", conversation: { goal: "First goal", clientName: "Client A", serverNames: ["Saved server"] } },
      {
        id: "thread-2",
        startedAt: 2,
        status: "completed",
        projectId: "projectsource1234",
        journeyRunId: "run-2",
        conversation: {
          goal: "Second goal",
          clientName: "Client B",
          modelId: "openai/gpt-4o-mini",
        },
      },
      { id: "thread-3", startedAt: 3, verdict: { lifecycle: "ran" }, conversation: { goal: "Third goal", clientName: "Client A" } },
    ];
    renderPersonasTab();

    await user.click(await screen.findByRole("tab", { name: "Conversations" }));
    expect(screen.getByRole("columnheader", { name: "Server" })).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Client" })).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Model" })).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Date" })).toBeVisible();
    expect(screen.getByText("Saved server")).toBeVisible();
    expect(screen.getAllByText("Completed")).toHaveLength(2);
    await user.click(screen.getByRole("combobox", { name: "Status filter" }));
    await user.click(await screen.findByRole("option", { name: "Completed" }));
    expect(screen.getByRole("button", { name: "Second goal" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Third goal" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "First goal" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Status filter" }));
    await user.click(await screen.findByRole("option", { name: "Any status" }));
    await user.click(screen.getByRole("tab", { name: "Configuration" }));
    await user.click(screen.getByRole("button", { name: "New goal" }));
    await user.click(screen.getByRole("tab", { name: "Conversations" }));
    expect(screen.getByRole("table", { name: "Persona conversations" })).toBeVisible();

    await user.click(screen.getByRole("combobox", { name: "Client filter" }));
    await user.click(await screen.findByRole("option", { name: "Client B" }));
    expect(screen.queryByRole("button", { name: "First goal" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Second goal" }));
    const dialog = await screen.findByRole("dialog", { name: "Second goal" });
    const reader = within(dialog).getByText("Reader for thread-2");
    expect(reader).toHaveAttribute("data-share-project", "projectsource1234");
    expect(reader).toHaveAttribute(
      "data-share-path",
      "/swarms/run-2?tab=sessions&session=thread-2",
    );
  });

  it("saves an edited goal and renders no per-goal Run or delete action", async () => {
    // Deliberately absent for now: the design shows a trash icon per goal, but
    // goals here carry runs and grading, so removing one is not a row-level
    // gesture yet.
    //
    // A journey is mocked on purpose. The first version of this ran against the
    // EMPTY goals state, so it asserted the absence of a control on a row that
    // was never rendered — a test that could not fail.
    journeyRows.current = [
      {
        _id: "journey-1",
        journeyId: "j1",
        personaRefId: "persona-1",
        name: "Reconcile payouts",
        goal: "Reconcile the payouts ledger",
        hostIds: [],
        environmentIds: [],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      },
    ];
    renderPersonasTab();

    // The row is really on screen before anything is asserted about it. The
    // list renders `journey.goal`, not the journey name.
    expect(
      await screen.findByText("Reconcile the payouts ledger")
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /edit goal: reconcile/i })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Goal grading" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^run$/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /remove goal/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /delete goal/i })
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /edit goal: reconcile/i }));
    const dialog = screen.getByRole("dialog", { name: "Edit goal" });
    expect(within(dialog).getByRole("button", { name: "Goal grading" })).toBeVisible();
    const goal = within(dialog).getByRole("textbox", { name: "Goal" });
    await user.clear(goal);
    await user.type(goal, "Reconcile last month's payouts");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(updateJourneyMutation).toHaveBeenCalledWith({
      journeyRefId: "journey-1",
      goal: "Reconcile last month's payouts",
    });
  });
});
