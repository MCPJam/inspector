/**
 * Personas configuration, roster navigation and conversation review.
 */
import { ConvexError } from "convex/values";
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

import { toast } from "@/lib/toast";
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
    const user = userEvent.setup();
    const created = { ...persona, _id: "persona-new", name: "New persona", role: "Role" };
    createPersonaMutation.mockImplementationOnce(async () => {
      personaRows.current = [persona, created];
      return created;
    });
    renderPersonasTab();
    await user.click(await screen.findByRole("button", { name: "New persona" }));

    await waitFor(() => {
      expect(createPersonaMutation).toHaveBeenCalledWith({
        projectId: "proj-1",
        name: "New persona",
        role: "Role",
      });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Switch persona: New persona" }));
    const roster = await screen.findByRole("menu");
    expect(within(roster).getByText("2 personas")).toBeVisible();
    expect(within(roster).getByRole("menuitemradio", { name: "New persona", checked: true })).toBeVisible();
  });

  it("leaves the goal form closed after creating and deleting another persona", async () => {
    const user = userEvent.setup();
    const created = { ...persona, _id: "persona-new", name: "New persona" };
    createPersonaMutation.mockImplementationOnce(async () => {
      personaRows.current = [persona, created];
      return created;
    });
    deletePersonaMutation.mockImplementationOnce(async () => {
      personaRows.current = [persona];
    });
    renderPersonasTab();
    await user.click(await screen.findByRole("button", { name: "New goal" }));
    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "Draft for Persona One" },
    });

    await user.click(screen.getByRole("button", { name: "New persona" }));
    await screen.findByRole("button", { name: "Switch persona: New persona" });
    await user.click(screen.getByRole("button", { name: "Persona actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete persona" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete persona" }));

    await screen.findByRole("button", { name: "Switch persona: Persona One" });
    expect(screen.getByRole("button", { name: "New goal" })).toBeVisible();
    expect(screen.queryByLabelText("Goal")).not.toBeInTheDocument();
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

  it("keeps a failed draft across persona switches and retries the changed field", async () => {
    const user = userEvent.setup();
    const second = { ...persona, _id: "persona-2", name: "Persona Two" };
    personaRows.current = [persona, second];
    updatePersonaMutation.mockRejectedValueOnce(new Error("Unavailable"));
    renderPersonasTab();
    const role = await screen.findByLabelText("Role");
    fireEvent.change(role, { target: { value: "finance ops" } });

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t save persona changes. Try again.",
    );
    await user.click(screen.getByRole("button", { name: "Switch persona: Persona One" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Persona Two" }));
    expect(screen.getByLabelText("Role")).toHaveValue("tester");
    await user.click(screen.getByRole("button", { name: "Switch persona: Persona Two" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Persona One" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
    expect(screen.getByLabelText("Role")).toHaveValue("finance ops");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument());
    expect(updatePersonaMutation).toHaveBeenCalledTimes(2);
    expect(updatePersonaMutation).toHaveBeenLastCalledWith({
      personaRefId: "persona-1",
      role: "finance ops",
    });
  });

  it.each(["tester", "tester "])(
    "keeps a newer saved role when the local role was reverted to %j",
    async (revertedRole) => {
      const tab = <SwarmsTab projectId="proj-1" isAuthenticated />;
      const { rerender } = render(tab);
      openPersonasTab();
      const role = await screen.findByLabelText("Role");
      fireEvent.change(role, { target: { value: "reviewer" } });
      fireEvent.change(role, { target: { value: revertedRole } });
      expect(role).toHaveValue(revertedRole);

      personaRows.current = [{ ...persona, role: "auditor" }];
      rerender(<SwarmsTab projectId="proj-1" isAuthenticated />);
      expect(role).toHaveValue("auditor");
      fireEvent.change(screen.getByLabelText("Use cases and context"), {
        target: { value: "Review disputed payouts" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(updatePersonaMutation).toHaveBeenCalledWith({
        personaRefId: "persona-1",
        notes: "Review disputed payouts",
      }));
    },
  );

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

  it.each([
    { label: "Name", field: "name", max: 120, shown: "120", over: "121" },
    { label: "Role", field: "role", max: 120, shown: "120", over: "121" },
    { label: "Use cases and context", field: "notes", max: 2_000, shown: "2,000", over: "2,001" },
  ])("blocks $field past its limit and saves it at the limit", async ({ label, field, max, shown, over }) => {
    renderPersonasTab();
    const input = await screen.findByLabelText(label);
    fireEvent.change(input, { target: { value: "x".repeat(max + 1) } });
    expect(input).toHaveAccessibleDescription(
      `Shorten this to ${shown} characters or fewer. It has ${over} now.`,
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("form", { name: "Persona profile" }));
    expect(updatePersonaMutation).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "x".repeat(max) } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(updatePersonaMutation).toHaveBeenCalledWith({
        personaRefId: "persona-1",
        [field]: "x".repeat(max),
      }),
    );
  });

  it("uses the selected persona as the toolbar label and updates the roster after deletion", async () => {
    const user = userEvent.setup();
    const second = {
      ...persona,
      _id: "persona-2",
      name: "A long persona name that stays visible in the switcher",
      avatarShape: 2,
      avatarPalette: 3,
    };
    const third = { ...persona, _id: "persona-3", name: "Persona Three" };
    personaRows.current = [persona, second, third];
    deletePersonaMutation.mockImplementation(async () => {
      personaRows.current = [persona, third];
    });
    renderPersonasTab();

    const switcher = (name: string) => screen.findByRole("button", { name: `Switch persona: ${name}` });
    const trigger = await switcher(persona.name);
    expect(trigger).toHaveTextContent(persona.name);
    const initialIcon = within(trigger).getByTestId("persona-pixel-avatar");
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Draft role" } });
    trigger.focus();
    await user.keyboard("{Enter}");
    const roster = await screen.findByRole("menu");
    expect(within(roster).getByText("3 personas")).toBeVisible();
    const initialRow = within(roster).getByRole("menuitemradio", { name: persona.name, checked: true });
    expect(initialRow).toBeVisible();
    expect(within(roster).getAllByTestId("persona-pixel-avatar")).toHaveLength(3);
    const firstRowIcon = within(initialRow).getByTestId("persona-pixel-avatar");
    expect(firstRowIcon).toHaveAttribute("data-shape", initialIcon.dataset.shape);
    expect(firstRowIcon).toHaveAttribute("data-palette", initialIcon.dataset.palette);
    const secondRow = within(roster).getByRole("menuitemradio", { name: second.name });
    const secondRowIcon = within(secondRow).getByTestId("persona-pixel-avatar");
    expect(secondRowIcon).toHaveAttribute("data-shape", "2");
    expect(secondRowIcon).toHaveAttribute("data-palette", "3");
    await user.click(secondRow);
    const selectedSwitcher = await switcher(second.name);
    expect(selectedSwitcher).toHaveTextContent(second.name);
    const selectedIcon = within(selectedSwitcher).getByTestId("persona-pixel-avatar");
    expect(selectedIcon).toHaveAttribute("data-shape", "2");
    expect(selectedIcon).toHaveAttribute("data-palette", "3");
    expect(screen.getByRole("heading", { name: second.name })).toBeVisible();
    expect(screen.getByLabelText("Role")).not.toHaveValue("Draft role");
    await user.click(selectedSwitcher);
    await user.click(await screen.findByRole("menuitemradio", { name: persona.name }));
    expect(screen.getByLabelText("Role")).toHaveValue("Draft role");
    await user.click(await switcher(persona.name));
    await user.click(await screen.findByRole("menuitemradio", { name: second.name }));

    await user.click(screen.getByRole("button", { name: "Persona actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete persona" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(deletePersonaMutation).not.toHaveBeenCalled();
    // jsdom has no layout, so this pins the class: `break-words` would not do,
    // because it leaves the dialog's grid column as wide as an unbroken name.
    expect(within(dialog).getByText(/and its goals will be hidden/)).toHaveClass(
      "[overflow-wrap:anywhere]",
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete persona" }));
    await user.click(await switcher(third.name));
    expect(within(await screen.findByRole("menu")).getByText("2 personas")).toBeVisible();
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
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("combobox", { name: "Status filter" }));
    await user.click(await screen.findByRole("option", { name: "Completed" }));
    expect(screen.getByRole("button", { name: "Second goal" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Third goal" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "First goal" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filters, 1 active" })).toBeVisible();
    await user.click(screen.getByRole("combobox", { name: "Status filter" }));
    await user.click(await screen.findByRole("option", { name: "Any status" }));
    await user.click(screen.getByRole("tab", { name: "Configuration" }));
    await user.click(screen.getByRole("button", { name: "New goal" }));
    await user.click(screen.getByRole("tab", { name: "Conversations" }));
    expect(screen.getByRole("table", { name: "Persona conversations" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Filters" }));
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
        environmentIds: ["environment-1"],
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
    expect(screen.queryByRole("button", { name: /^Goal (settings|environments|grading)/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^run$/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /remove goal/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /delete goal/i })
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    const edit = () => screen.getByRole("button", { name: /edit goal: reconcile/i });
    await user.click(edit());
    const form = screen.getByRole("form", { name: "Edit goal" });
    const row = screen.getByRole("listitem");
    expect(row).toContainElement(form);
    expect(within(row).getAllByRole("button")).toEqual([
      within(form).getByRole("button", { name: "Cancel" }),
      within(form).getByRole("button", { name: "Save changes" }),
    ]);
    const goal = within(form).getByRole("textbox", { name: "Goal" });
    expect(goal).toHaveFocus();
    await user.clear(goal);
    await user.type(goal, "Reconcile last month's payouts");
    const save = within(form).getByRole("button", { name: "Save changes" });
    updateJourneyMutation.mockRejectedValueOnce({
      data: {
        code: "VALIDATION",
        message:
          "This goal has 26 parts, but the limit is 25. Shorten or split it into separate goals.",
      },
    });
    await user.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(form).getByRole("alert")).toHaveTextContent(
      "This goal has 26 parts, but the limit is 25. Shorten or split it into separate goals.",
    );
    updateJourneyMutation.mockRejectedValueOnce(new Error("Connection dropped"));
    await user.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(form).getByRole("alert")).toHaveTextContent(
      "Couldn’t save goal changes. Try again.",
    );
    expect(goal).toHaveValue("Reconcile last month's payouts");
    await user.click(save);
    expect(updateJourneyMutation).toHaveBeenCalledWith({
      journeyRefId: "journey-1",
      goal: "Reconcile last month's payouts",
    });
    await waitFor(() => expect(edit()).toHaveFocus());
    await user.click(edit());
    await user.keyboard("{Escape}");
    expect(edit()).toHaveFocus();
  });

  it("formats create-persona errors for ConvexError and plain server errors", async () => {
    personaRows.current = [];
    const user = userEvent.setup();
    renderPersonasTab();

    createPersonaMutation.mockRejectedValueOnce(
      new ConvexError("This project has reached its persona limit"),
    );
    await user.click(await screen.findByRole("button", { name: "New persona" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "This project has reached its persona limit",
      );
    });

    vi.mocked(toast.error).mockClear();
    createPersonaMutation.mockRejectedValueOnce(
      new Error(
        "[CONVEX M(personas:createPersona)] [Request ID: da0bbc6cf9261481] Server Error\n  Called by client",
      ),
    );
    await user.click(screen.getByRole("button", { name: "New persona" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    const message = String(vi.mocked(toast.error).mock.calls[0]?.[0] ?? "");
    expect(message).not.toContain("[CONVEX");
    expect(message).not.toContain("Called by client");
    expect(message).not.toMatch(/\b[45]\d{2}\b/);
  });

  it("formats avatar-update errors for ConvexError and plain server errors", async () => {
    const user = userEvent.setup();
    renderPersonasTab();

    await user.click(await screen.findByRole("button", { name: "Edit persona look" }));

    updatePersonaMutation.mockRejectedValueOnce(
      new ConvexError("You don't have permission to edit this persona."),
    );
    await user.click(screen.getByRole("button", { name: "Next form" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "You don't have permission to edit this persona.",
      );
    });

    vi.mocked(toast.error).mockClear();
    updatePersonaMutation.mockRejectedValueOnce(
      new Error(
        "[CONVEX M(personas:updatePersona)] [Request ID: da0bbc6cf9261481] Server Error\n  Called by client",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Next form" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    const message = String(vi.mocked(toast.error).mock.calls[0]?.[0] ?? "");
    expect(message).not.toContain("[CONVEX");
    expect(message).not.toContain("Called by client");
    expect(message).not.toMatch(/\b[45]\d{2}\b/);
  });
});
