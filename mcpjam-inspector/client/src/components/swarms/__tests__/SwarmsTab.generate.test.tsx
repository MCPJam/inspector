/**
 * AI generation dialogs: gating on environments, row creation through the
 * ordinary mutations, partial-journey-failure copy, and inline quota (429)
 * rendering.
 */
import { ConvexError } from "convex/values";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => true,
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));

const persona = {
  _id: "persona-1",
  personaId: "p1",
  name: "Persona One",
  role: "tester",
  notes: "cares about speed",
};
const host = {
  hostId: "host-1",
  name: "Host One",
  modelId: "openai/gpt-4o-mini",
  ownerScope: { type: "journeys" },
};
const environments = [
  {
    environmentId: "env-1",
    projectId: "proj-1",
    name: "Prod-like",
    hostId: "host-1",
    serverAttachmentId: "att-1",
    revision: 1,
  },
  {
    environmentId: "env-2",
    projectId: "proj-1",
    name: "Staging-like",
    hostId: "host-2",
    serverAttachmentId: "att-2",
    revision: 1,
  },
];

/** Mutable so a created persona shows up in the list the sidebar renders —
 * that is how the test observes the new row being SELECTED, not just written. */
let personaList: Array<Record<string, unknown>> = [];

const {
  createPersonaMutation,
  createJourneyMutation,
  generatePersonaMock,
  ensureAdhocMock,
  environmentsEnabled,
  generateJourneysMock,
  toastMock,
} = vi.hoisted(() => ({
  createPersonaMutation: vi.fn(),
  createJourneyMutation: vi.fn(),
  generatePersonaMock: vi.fn(),
  ensureAdhocMock: vi.fn(),
  environmentsEnabled: { value: true },
  generateJourneysMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn().mockResolvedValue({}) }),
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    switch (name) {
      case "personas:listPersonas":
        return personaList;
      case "journeys:listJourneysByPersona":
        return [];
      case "hosts:listHosts":
        return [host];
      case "projectEnvironments:listEnvironments":
        return environments;
      default:
        return undefined;
    }
  },
  useMutation: (name: string) => {
    if (name === "personas:createPersona") return createPersonaMutation;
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

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => environmentsEnabled.value,
  useProjectEnvironmentsEnabledState: () => environmentsEnabled.value,
}));

// The button is the handle the mid-flight test needs to retarget the dialog.
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: ({
    value,
    onChange,
    triggerId,
    disabled,
  }: {
    value: string | null;
    onChange: (id: string) => void;
    triggerId?: string;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      id={triggerId}
      data-testid="generate-server-picker"
      data-value={value ?? ""}
      disabled={disabled}
      onClick={() => onChange("att-other")}
    >
      server group
    </button>
  ),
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

vi.mock("@/lib/swarm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swarm-api")>();
  return {
    ...actual,
    launchJourneyRun: vi.fn(),
    generateSwarmPersona: (...args: unknown[]) => generatePersonaMock(...args),
    generateSwarmJourneys: (...args: unknown[]) =>
      generateJourneysMock(...args),
  };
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
vi.mock("@/lib/toast", () => ({ toast: toastMock }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { SwarmsTab } from "../SwarmsTab";
import { openPersonasTab } from "./swarms-tab-test-helpers";
import { GenerateSwarmDialog } from "../GenerateSwarmDialog";
import { SwarmGenerateError } from "@/lib/swarm-api";

beforeEach(() => {
  vi.clearAllMocks();
  personaList = [persona];
  createPersonaMutation.mockImplementation(async (args: any) => {
    const row = { ...args, _id: "persona-new", personaId: "pnew" };
    personaList = [...personaList, row];
    return row;
  });
  createJourneyMutation.mockResolvedValue({ _id: "journey-new" });
  environmentsEnabled.value = true;
  ensureAdhocMock.mockResolvedValue([
    {
      environment: {
        environmentId: "env-adhoc-1",
        projectId: "proj-1",
        hostId: "host-1",
        origin: "adhoc",
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      },
      created: true,
    },
  ]);
});

async function openGeneratePersona() {
  render(<SwarmsTab projectId="proj-1" isAuthenticated />);
  openPersonasTab();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Persona actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Generate persona" }));
}

describe("SwarmsTab — generate persona", () => {
  it("opens ready to submit", async () => {
    await openGeneratePersona();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /generate persona/i }),
      ).not.toBeDisabled();
    });
  });

  it("creates the persona as generated, then one journey per result", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "Curious Newcomer", role: "hobbyist", notes: "n" },
      journeys: [{ name: "J1", goal: "goal one" }, { goal: "goal two" }],
    });

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    await waitFor(() => {
      expect(createPersonaMutation).toHaveBeenCalledTimes(1);
    });
    expect(createPersonaMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        source: "generated",
        name: "Curious Newcomer",
        role: "hobbyist",
        notes: "n",
      }),
    );
    // Avatar indices must be in `createPersona`'s accepted range — the
    // mutation throws (not clamps) on out-of-range values.
    const personaArgs = createPersonaMutation.mock.calls[0]![0] as any;
    expect(personaArgs.avatarShape).toBeGreaterThanOrEqual(0);
    expect(personaArgs.avatarShape).toBeLessThanOrEqual(5);
    expect(personaArgs.avatarPalette).toBeGreaterThanOrEqual(0);
    expect(personaArgs.avatarPalette).toBeLessThanOrEqual(5);

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(2);
    });
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        projectId: "proj-1",
        personaRefId: "persona-new",
        name: "J1",
        goal: "goal one",
        hostIds: [],
        environmentIds: ["env-1"],
        config: { sessionsPerTarget: 1, maxTurns: 6 },
      }),
    );
    // The unnamed journey must not send an empty `name`.
    const secondCall = createJourneyMutation.mock.calls[1]![0] as any;
    expect(secondCall.name).toBeUndefined();
    expect(secondCall.goal).toBe("goal two");

    // Creating from the generator must also select the generated persona.
    expect(
      await screen.findByRole("button", { name: "Switch persona: Curious Newcomer" }),
    ).toBeVisible();

    // Forwards the dialog's grounding + count to the backend.
    expect(generatePersonaMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        environmentId: "env-1",
        journeyCount: 3,
      }),
    );
  });

  it("keeps the dialog open on partial failure and retries only the failed goals", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [
        { name: "G1", goal: "goal one" },
        { name: "G2", goal: "goal two" },
        { name: "G3", goal: "goal three" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-1" })
      .mockRejectedValueOnce(new ConvexError('Environment "Staging" is archived'))
      .mockRejectedValueOnce(new ConvexError('Environment "Staging" is archived'))
      .mockResolvedValueOnce({ _id: "journey-2" })
      .mockResolvedValueOnce({ _id: "journey-3" });

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      'Saved the persona and 1 of 3 goals. Couldn\'t save the other 2: Environment "Staging" is archived. Try saving them again.',
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("generate-server-picker")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /^cancel$/i }),
    ).not.toBeInTheDocument();

    const retryBtn = screen.getByRole("button", {
      name: /^Save 2 remaining goals$/i,
    });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "Created persona + 3 goals",
      );
    });
    expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    expect(createPersonaMutation).toHaveBeenCalledTimes(1);
    expect(createJourneyMutation).toHaveBeenCalledTimes(5);
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        personaRefId: "persona-new",
        name: "G2",
        goal: "goal two",
      }),
    );
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      5,
      expect.objectContaining({
        personaRefId: "persona-new",
        name: "G3",
        goal: "goal three",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("updates count, reason, and button when a second try also partially fails", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [
        { name: "G1", goal: "goal one" },
        { name: "G2", goal: "goal two" },
        { name: "G3", goal: "goal three" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-1" })
      .mockRejectedValueOnce(new ConvexError("Temporary write limit"))
      .mockRejectedValueOnce(new ConvexError("Temporary write limit"))
      .mockResolvedValueOnce({ _id: "journey-2" })
      .mockRejectedValueOnce(
        new Error(
          "[CONVEX M(journeys:createJourney)] [Request ID: da0bbc6cf9261481] Server Error\nCalled by client",
        ),
      );

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved the persona and 1 of 3 goals. Couldn't save the other 2: Temporary write limit. Try saving them again.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: /^Save 2 remaining goals$/i }),
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Saved the persona and 2 of 3 goals. Couldn't save the other goal: Something went wrong (ref da0bbc6cf9261481). Try saving it again.",
      );
    });
    expect(screen.getByRole("alert").textContent).not.toContain("[CONVEX");
    expect(screen.getByRole("alert").textContent).not.toContain(
      "Called by client",
    );
    expect(
      screen.getByRole("button", { name: /^Save 1 remaining goal$/i }),
    ).toBeEnabled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    expect(createPersonaMutation).toHaveBeenCalledTimes(1);
  });

  it("keeps saved rows when closing after a partial persona save", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [
        { name: "G1", goal: "goal one" },
        { name: "G2", goal: "goal two" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-1" })
      .mockRejectedValueOnce(new Error(""));

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved the persona and 1 of 2 goals. Couldn't save the other goal. Try saving it again.",
    );
    expect(
      screen.getByRole("button", { name: /^Save 1 remaining goal$/i }),
    ).toBeVisible();

    const closeButtons = screen.getAllByRole("button", { name: /^close$/i });
    fireEvent.click(closeButtons[0]!);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(createPersonaMutation).toHaveBeenCalledTimes(1);
    expect(createJourneyMutation).toHaveBeenCalledTimes(2);
  });

  it("reports the mutation error when no journey survives, keeping the persona", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [{ goal: "one" }, { goal: "two" }],
    });
    createJourneyMutation.mockRejectedValue(new Error("Environment not found"));

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    // No "0 of 2" success toast — the dialog stays open and says why.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Environment not found");
    expect(toastMock.success).not.toHaveBeenCalled();
    // The persona itself did land — it must still be written, not rolled back.
    expect(createPersonaMutation).toHaveBeenCalledTimes(1);

    // ...and generation must now be locked. Re-submitting would spend quota
    // and create a SECOND persona rather than retrying the journey writes.
    const submit = screen.getByRole("button", { name: /generate persona/i });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(createPersonaMutation).toHaveBeenCalledTimes(1);
    });
    expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    // "Cancel" would misdescribe a dialog that already wrote a row, so the
    // footer action is relabelled. (Radix renders its own "Close" X, so assert
    // the absence of "Cancel" rather than the presence of "Close".)
    expect(
      screen.queryByRole("button", { name: /^cancel$/i }),
    ).not.toBeInTheDocument();
  });

  it("treats an empty generated slate as a failure and writes nothing", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [],
    });

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("returned no goals");
    // Rejected BEFORE the persona write, so no journey-less row is stranded.
    expect(createPersonaMutation).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("names the servers field, and says what the pick is for", async () => {
    // Without the association a screen reader announces the trigger's VALUE
    // with no field name, while the caption sits right above it. And the line
    // under the field is the only place left that says why the pick matters —
    // it came off the old picker's tooltip, which went with the picker.
    await openGeneratePersona();

    expect(screen.getByLabelText("Servers")).toBe(
      screen.getByTestId("generate-server-picker"),
    );
    expect(
      screen.getByText(/Generation reads the tools on these servers/),
    ).toBeVisible();
    expect(
      screen.queryByText("Connect a client before generating."),
    ).toBeNull();
  });

  it("targets the environments selected at submit, not a mid-flight change", async () => {
    let releaseGenerate: (v: unknown) => void = () => {};
    generatePersonaMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseGenerate = resolve;
        }),
    );

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));
    await waitFor(() => {
      expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    });

    // Retarget the dialog while the generation request is still in flight.
    fireEvent.click(screen.getByTestId("generate-server-picker"));

    releaseGenerate({
      persona: { name: "P", role: "R" },
      journeys: [{ goal: "goal one" }],
    });

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledTimes(1);
    });
    // The snapshot wins: without it this would be [] and the mutation would
    // fail after the quota was already spent.
    expect(
      (createJourneyMutation.mock.calls[0]![0] as any).environmentIds,
    ).toEqual(["env-1"]);
    // Env-based: no derived host list is stored.
    expect((createJourneyMutation.mock.calls[0]![0] as any).hostIds).toEqual(
      [],
    );
  });

  it("displays the snapshotted server target on retry after a mid-flight picker change", async () => {
    let releaseGenerate: (v: unknown) => void = () => {};
    generatePersonaMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseGenerate = resolve;
        }),
    );
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-1" })
      .mockRejectedValueOnce(new ConvexError("Temporary write limit"))
      .mockResolvedValueOnce({ _id: "journey-2" });

    await openGeneratePersona();
    const initialAttachmentId = screen
      .getByTestId("generate-server-picker")
      .getAttribute("data-value");
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));
    await waitFor(() => {
      expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("generate-server-picker"));
    expect(screen.getByTestId("generate-server-picker")).toHaveAttribute(
      "data-value",
      "att-other",
    );

    releaseGenerate({
      persona: { name: "P", role: "R" },
      journeys: [
        { name: "G1", goal: "goal one" },
        { name: "G2", goal: "goal two" },
      ],
    });

    await screen.findByRole("alert");
    const picker = screen.getByTestId("generate-server-picker");
    expect(picker).toBeDisabled();
    expect(picker).toHaveAttribute("data-value", initialAttachmentId ?? "");

    fireEvent.click(
      screen.getByRole("button", { name: /^Save 1 remaining goal$/i }),
    );
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "Created persona + 2 goals",
      );
    });
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        environmentIds: ["env-1"],
        goal: "goal two",
      }),
    );
  });

  it("dispatches one billed generation even on a double-click", async () => {
    let release: (v: unknown) => void = () => {};
    generatePersonaMock.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );

    await openGeneratePersona();

    const submit = screen.getByRole("button", { name: /generate persona/i });
    // Two clicks with no render in between: `pending` has not committed yet,
    // so only the synchronous ref latch can stop the second dispatch.
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => {
      expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    });

    release({ persona: { name: "P", role: "R" }, journeys: [{ goal: "g" }] });
    await waitFor(() => {
      expect(createPersonaMutation).toHaveBeenCalledTimes(1);
    });
  });

  it("renders a quota 429 inline instead of closing the dialog", async () => {
    generatePersonaMock.mockRejectedValue(
      new SwarmGenerateError(429, "You've hit your usage limit for today."),
    );

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You've hit your usage limit for today.");
    expect(createPersonaMutation).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /generate persona/i }),
    ).toBeInTheDocument();
  });

  /**
   * The limit dialog already carries this sentence plus the actions that clear
   * it. An inline card under the form would say the same thing twice with
   * nothing to act on — so the dialog suppresses its own copy on the FLAG, not
   * on the class (persona-cap failures share this catch and must keep showing).
   */
  it("leaves the message to the dialog when the limit wall was raised", async () => {
    generatePersonaMock.mockRejectedValue(
      new SwarmGenerateError(
        429,
        "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
        true,
      ),
    );

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    await waitFor(() => expect(generatePersonaMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /generate persona/i }),
      ).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(createPersonaMutation).not.toHaveBeenCalled();
  });

  it("shows readable inline copy for ConvexError and plain server errors after generating", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "Generated", role: "Analyst" },
      journeys: [{ goal: "Check invoices" }],
    });
    createPersonaMutation.mockRejectedValueOnce(
      new ConvexError("This project has reached its persona limit"),
    );

    await openGeneratePersona();
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    const convexAlert = await screen.findByRole("alert");
    expect(convexAlert).toHaveTextContent(
      "This project has reached its persona limit",
    );
    expect(convexAlert.textContent).not.toContain("[CONVEX");
    expect(convexAlert.textContent).not.toContain("Called by client");

    createPersonaMutation.mockRejectedValueOnce(
      new Error(
        "[CONVEX M(personas:createPersona)] [Request ID: da0bbc6cf9261481] Server Error\n  Called by client",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "This project has reached its persona limit",
      );
    });
    const serverAlert = screen.getByRole("alert");
    expect(serverAlert.textContent).not.toContain("[CONVEX");
    expect(serverAlert.textContent).not.toContain("Called by client");
    expect(serverAlert.textContent).not.toMatch(/\b[45]\d{2}\b/);
  });
});

describe("SwarmsTab — generate journeys", () => {
  it("generates against the selected persona and creates the rows", async () => {
    generateJourneysMock.mockResolvedValue({
      journeys: [{ name: "JA", goal: "goal a" }],
    });

    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    // SwarmsTab auto-selects the first persona, so the journeys panel (and its
    // Generate button) is already mounted.
    fireEvent.click(
      screen.getByRole("button", { name: /generate goals with ai/i }),
    );

    fireEvent.click(screen.getByRole("button", { name: /generate goals/i }));

    await waitFor(() => {
      expect(generateJourneysMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          environmentId: "env-1",
          journeyCount: 3,
          persona: {
            name: "Persona One",
            role: "tester",
            notes: "cares about speed",
          },
        }),
      );
    });

    await waitFor(() => {
      expect(createJourneyMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          personaRefId: "persona-1",
          name: "JA",
          goal: "goal a",
          hostIds: [],
          environmentIds: ["env-1"],
        }),
      );
    });
    // Generating journeys must never create a persona.
    expect(createPersonaMutation).not.toHaveBeenCalled();
  });

  it("surfaces the mutation error when every journey write fails", async () => {
    generateJourneysMock.mockResolvedValue({
      journeys: [{ goal: "goal a" }, { goal: "goal b" }],
    });
    createJourneyMutation.mockRejectedValue(new Error("Goal is required"));

    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    // SwarmsTab auto-selects the first persona, so the journeys panel (and its
    // Generate button) is already mounted.
    fireEvent.click(
      screen.getByRole("button", { name: /generate goals with ai/i }),
    );

    fireEvent.click(screen.getByRole("button", { name: /generate goals/i }));

    // Nothing was saved after spending generation quota — say so inline and
    // keep the dialog open, rather than a "Created 0 of 2" success toast.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Goal is required");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("keeps the dialog open on partial failure and retries only the failed goals", async () => {
    generateJourneysMock.mockResolvedValue({
      journeys: [
        { name: "JA", goal: "goal a" },
        { name: "JB", goal: "goal b" },
        { name: "JC", goal: "goal c" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-a" })
      .mockRejectedValueOnce(new ConvexError('Environment "Staging" is archived'))
      .mockRejectedValueOnce(new ConvexError('Environment "Staging" is archived'))
      .mockResolvedValueOnce({ _id: "journey-b" })
      .mockResolvedValueOnce({ _id: "journey-c" });

    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    fireEvent.click(
      screen.getByRole("button", { name: /generate goals with ai/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate goals/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      'Saved 1 of 3 goals. Couldn\'t save the other 2: Environment "Staging" is archived. Try saving them again.',
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("generate-server-picker")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /^cancel$/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /^Save 2 remaining goals$/i }),
    );

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith("Created 3 goals");
    });
    expect(generateJourneysMock).toHaveBeenCalledTimes(1);
    expect(createPersonaMutation).not.toHaveBeenCalled();
    expect(createJourneyMutation).toHaveBeenCalledTimes(5);
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        personaRefId: "persona-1",
        name: "JB",
        goal: "goal b",
      }),
    );
    expect(createJourneyMutation).toHaveBeenNthCalledWith(
      5,
      expect.objectContaining({
        personaRefId: "persona-1",
        name: "JC",
        goal: "goal c",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("updates count, reason, and button when a second goal save try also partially fails", async () => {
    generateJourneysMock.mockResolvedValue({
      journeys: [
        { name: "JA", goal: "goal a" },
        { name: "JB", goal: "goal b" },
        { name: "JC", goal: "goal c" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-a" })
      .mockRejectedValueOnce(new ConvexError("Temporary write limit"))
      .mockRejectedValueOnce(new ConvexError("Temporary write limit"))
      .mockResolvedValueOnce({ _id: "journey-b" })
      .mockRejectedValueOnce(new ConvexError("Still unavailable"));

    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    fireEvent.click(
      screen.getByRole("button", { name: /generate goals with ai/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate goals/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved 1 of 3 goals. Couldn't save the other 2: Temporary write limit. Try saving them again.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: /^Save 2 remaining goals$/i }),
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Saved 2 of 3 goals. Couldn't save the other goal: Still unavailable. Try saving it again.",
      );
    });
    expect(
      screen.getByRole("button", { name: /^Save 1 remaining goal$/i }),
    ).toBeEnabled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(generateJourneysMock).toHaveBeenCalledTimes(1);
  });

  it("keeps saved rows when closing after a partial goals save and omits empty reason", async () => {
    generateJourneysMock.mockResolvedValue({
      journeys: [
        { name: "JA", goal: "goal a" },
        { name: "JB", goal: "goal b" },
        { name: "JC", goal: "goal c" },
      ],
    });
    createJourneyMutation
      .mockResolvedValueOnce({ _id: "journey-a" })
      .mockRejectedValueOnce(new Error(""))
      .mockRejectedValueOnce(new Error(""));

    render(<SwarmsTab projectId="proj-1" isAuthenticated />);
    openPersonasTab();
    fireEvent.click(
      screen.getByRole("button", { name: /generate goals with ai/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate goals/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Saved 1 of 3 goals. Couldn't save the other 2. Try saving them again.",
    );

    const closeButtons = screen.getAllByRole("button", { name: /^close$/i });
    fireEvent.click(closeButtons[0]!);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(createJourneyMutation).toHaveBeenCalledTimes(3);
  });
});

/**
 * Rendered directly (not through SwarmsTab) so `personaCount` is a prop this
 * test can change — the cap-rejection path needs a re-render with a different
 * count, which a dialog-internal state change can't produce.
 */
describe("GenerateSwarmDialog — latch release on early rejection", () => {
  const baseProps = {
    mode: "persona" as const,
    open: true,
    onOpenChange: vi.fn(),
    projectId: "proj-1",
    environments: environments as any,
    hosts: [host],
    onCreatePersona: vi.fn().mockResolvedValue("persona-new"),
    onCreateJourney: vi.fn().mockResolvedValue(undefined),
  };

  it("does not wedge the button when the persona cap rejects", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [{ goal: "g" }],
    });

    const { rerender } = render(
      <GenerateSwarmDialog {...baseProps} personaCount={200} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already has 200 personas",
    );
    expect(generatePersonaMock).not.toHaveBeenCalled();

    // Cap clears (a persona was deleted elsewhere). If the rejection above had
    // left the in-flight latch set, this click would be silently swallowed.
    rerender(<GenerateSwarmDialog {...baseProps} personaCount={1} />);
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));

    await waitFor(() => {
      expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    });
  });

  it("punctuates ConvexError and plain server reasons when generated goals fail to save", async () => {
    generatePersonaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [{ goal: "goal one" }],
    });

    const convexReject = vi
      .fn()
      .mockRejectedValue(new ConvexError('Environment "Staging" is archived'));
    const { unmount } = render(
      <GenerateSwarmDialog
        {...baseProps}
        personaCount={1}
        onCreateJourney={convexReject}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));
    const convexAlert = await screen.findByRole("alert");
    expect(convexAlert).toHaveTextContent(
      'Created the persona, but no goals could be saved. Environment "Staging" is archived. Close this dialog and use Generate goals on the new persona to retry.',
    );
    unmount();

    const serverReject = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "[CONVEX M(journeys:createJourney)] [Request ID: da0bbc6cf9261481] Server Error\nCalled by client",
        ),
      );
    render(
      <GenerateSwarmDialog
        {...baseProps}
        personaCount={1}
        onCreateJourney={serverReject}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /generate persona/i }));
    const serverAlert = await screen.findByRole("alert");
    expect(serverAlert).toHaveTextContent(
      "Created the persona, but no goals could be saved. Something went wrong (ref da0bbc6cf9261481). Close this dialog and use Generate goals on the new persona to retry.",
    );
    expect(serverAlert.textContent).not.toContain("[CONVEX");
    expect(serverAlert.textContent).not.toContain("Called by client");
  });
});
