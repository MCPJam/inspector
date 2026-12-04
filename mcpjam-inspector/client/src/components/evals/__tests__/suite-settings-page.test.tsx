import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  ciOwnedSuite,
  openSettingsRow,
  renderSettingsSheet,
  noopNav,
} from "./settings-sheet-harness";
import type { SuiteAccountsView } from "@/lib/evals/eval-accounts";

// The judge model picker's logo reads the preferences store.
vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: () => <span aria-hidden="true" />,
}));

/**
 * The settings sheet as a DRAFT (S1).
 *
 * The behaviour these pin is the difference between the sheet before and
 * after: nothing is written until the person says so, and when they do it is
 * one write carrying exactly what they changed.
 *
 * The failure modes worth a test are the ones a person would report as
 * "it saved something I didn't mean to":
 *
 *   - a control that still writes on change,
 *   - a save that sends fields the person never touched,
 *   - a conflict that silently discards their edits,
 *   - and a read-only suite that offers a save it cannot perform.
 */

const capability = vi.hoisted(() => ({
  canUpgrade: false,
  permissions: {} as Record<string, boolean>,
}));

const mocks = vi.hoisted(() => ({
  applySuiteSettings: vi.fn(async () => ({ revisionNumber: 4 })),
  updateTestSuite: vi.fn(async () => ({})),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

const accountState = vi.hoisted(() => ({
  enabled: false,
  view: undefined as SuiteAccountsView | undefined,
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => null }),

  useMutation: (name: string) =>
    name === "testSuites:applySuiteSettings"
      ? mocks.applySuiteSettings
      : mocks.updateTestSuite,
  useQuery: () => undefined,
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  // Per-run row loads (Evaluate only); legacy suite views request none.
  useQueries: () => ({}),
}));

vi.mock("@/hooks/use-suite-accounts", () => ({
  useSuiteAccounts: () => ({
    view: accountState.enabled ? accountState.view : undefined,
    error: undefined,
    loading: !accountState.enabled,
    serverIds: accountState.enabled ? ["srv-asana"] : [],
    serverName: () => "Asana",
  }),
}));

// S3 — the settings sheet reads per-suite capabilities. `unavailable` is the
// pre-capabilities behaviour, which is what every assertion in this file was
// written against; a real read here would also need `useConvex` on the mock
// above, which this file deliberately does not provide.
vi.mock("@/hooks/use-suite-capabilities", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/use-suite-capabilities")>();
  return {
    ...actual,
    useSuiteCapabilities: () => ({
      state: capability.canUpgrade ? "ready" : "unavailable",
      capabilities: capability.canUpgrade
        ? {
            verdictPolicyV2: { canUpgrade: true, deploymentMode: "enforce" },
            permissions: capability.permissions,
            features: {},
            judge: {
              role: "advisory",
              hasRubric: false,
              agreement: {
                reviews: 0,
                agreements: 0,
                rate: null,
                lowerBound: null,
              },
            },
            revisionNumber: 1,
          }
        : null,
    }),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: null, isLoading: false, signIn: vi.fn() }),
}));
vi.mock("@/hooks/useGithubChecksSettings", () => ({
  useGithubChecksAvailability: () => ({ state: "disabled" }),
  useGithubChecksSettings: () => ({
    availability: { state: "disabled" },
    repos: [],
  }),
}));
vi.mock("../suite-github-checks-section", () => ({
  SuiteGithubChecksSection: () => <div data-testid="github-checks-section" />,
}));
vi.mock("@/lib/error-reporting", () => ({ reportBoundaryError: vi.fn() }));
vi.mock("@/hooks/useProjectComputer", () => ({
  useEphemeralCloudAvailable: () => true,
}));
vi.mock("@/hooks/useComputersEnabled", () => ({
  useComputersEnabled: () => true,
}));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => true,
}));
const flags = vi.hoisted(() => ({ suiteSettingsTabs: false }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (flag: string) =>
    flag === "eval-suite-settings-tabs" ? flags.suiteSettingsTabs : true,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [],
  useEnsureAdhocEnvironments: () => vi.fn(),
  useModelMatrixCapability: () => false,
}));
vi.mock("../use-suite-data", () => ({
  useSuiteData: () => ({ runTrendData: [], modelStats: [] }),
  useSuiteDataFromMetrics: () => ({ runTrendData: [], modelStats: [] }),
  useRunDetailData: () => ({ caseGroupsForSelectedRun: [] }),
}));
vi.mock("../eval-export-modal", () => ({ EvalExportModal: () => null }));
vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({ servers: {} }),
}));
// "Where it runs" renders the server-group picker, whose data hooks this
// suite does not stand up; its own behavior is covered by its tests.
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: () => null,
}));
vi.mock("@mcpjam/design-system/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  capability.canUpgrade = false;
  capability.permissions = {};
  flags.suiteSettingsTabs = false;
  accountState.enabled = false;
  accountState.view = undefined;
});

function accountView(chosen: string[] | null = null): SuiteAccountsView {
  return {
    servers: [
      {
        serverId: "srv-asana",
        mode: "accounts",
        accounts: [
          {
            connectionId: "conn-live",
            name: "Live",
            isDefault: true,
            needsReauth: false,
          },
          {
            connectionId: "conn-dummy",
            name: "Dummy",
            isDefault: false,
            needsReauth: false,
          },
        ],
        chosen,
      },
    ],
    scheduleOwners: [],
  };
}

describe("suite settings page", () => {
  it("shows the three sections in order without tabs and a disabled clean Save", () => {
    const { container } = renderSettingsSheet();
    expect(
      container.querySelector('nav[aria-label="Settings sections"]'),
    ).toBeNull();
    const sections = ["policy", "environments", "passOrFail"].map((key) =>
      container.querySelector(`[data-setting-key="${key}"]`)!,
    );
    expect(sections.every(Boolean)).toBe(true);
    expect(
      sections[0].compareDocumentPosition(sections[1]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      sections[1].compareDocumentPosition(sections[2]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save settings" }),
    ).toBeDisabled();
    expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "breadcrumb" })).getByRole(
        "button",
      ),
    );
    expect(noopNav.toSuiteOverview).toHaveBeenCalledWith("suite-1");
  });

  it("puts dirty Save and Discard in the header and persists a name edit", async () => {
    const { container } = renderSettingsSheet();
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    const bar = screen.getByTestId("suite-settings-commit-bar");
    expect(bar.closest("fieldset")).toBeNull();
    const name = container.querySelector('[data-setting-key="name"]')!;
    expect(name.parentElement?.contains(bar)).toBe(true);
    expect(
      screen.getAllByRole("button", { name: "Save settings" }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mocks.applySuiteSettings).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull(),
    );
  });

  it("enables Save settings for an account-only change", async () => {
    accountState.enabled = true;
    accountState.view = accountView();
    mocks.updateTestSuite.mockImplementationOnce(async () => {
      accountState.view = accountView(["conn-live", "conn-dummy"]);
      return {};
    });
    renderSettingsSheet();
    expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Asana Dummy" }));
    const save = screen.getByRole("button", { name: "Save settings" });
    expect(save).toBeEnabled();
    expect(mocks.updateTestSuite).not.toHaveBeenCalled();

    fireEvent.click(save);
    await waitFor(() =>
      expect(mocks.updateTestSuite).toHaveBeenCalledWith({
        suiteId: "suite-1",
        serverId: "srv-asana",
        connectionIds: ["conn-live", "conn-dummy"],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull(),
    );
    expect(mocks.applySuiteSettings).not.toHaveBeenCalled();
  });

  it("keeps both drafts when suite settings fail and retries them together", async () => {
    accountState.enabled = true;
    accountState.view = accountView();
    mocks.applySuiteSettings.mockRejectedValueOnce(new Error("offline"));
    mocks.updateTestSuite.mockImplementationOnce(async () => {
      accountState.view = accountView(["conn-live", "conn-dummy"]);
      return {};
    });
    const { container } = renderSettingsSheet();
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Asana Dummy" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(mocks.applySuiteSettings).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save settings" })).toBeEnabled(),
    );
    expect(screen.getByRole("checkbox", { name: "Asana Dummy" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Suite name" })).toHaveValue(
      "Renamed suite",
    );
    expect(mocks.updateTestSuite).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mocks.applySuiteSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.updateTestSuite).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull(),
    );
  });

  it("keeps an account draft after its save fails, then retries only that change", async () => {
    accountState.enabled = true;
    accountState.view = accountView();
    mocks.updateTestSuite
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(async () => {
        accountState.view = accountView(["conn-live", "conn-dummy"]);
        return {};
      });
    const { container } = renderSettingsSheet();
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Asana Dummy" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(mocks.updateTestSuite).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save settings" })).toBeEnabled(),
    );
    expect(mocks.applySuiteSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("checkbox", { name: "Asana Dummy" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Suite name" })).toHaveValue(
      "Renamed suite",
    );

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mocks.updateTestSuite).toHaveBeenCalledTimes(2));
    expect(mocks.applySuiteSettings).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull(),
    );
  });

  it("offers no scope switch, whatever the deployment allows", () => {
    // #5088 asserted the opposite half of this: that an ALLOWED upgrade
    // renders an enabled "Switch to verdict policy v2" button. That affordance
    // is deliberately gone, so the assertion is inverted rather than dropped —
    // the deployment still reports that capability and the server still
    // enforces it, but no client surface consults it now: there is no
    // scope-switch operation anywhere in the app, the CLI or MCP. Changing
    // scope takes a hand-written PATCH.
    //
    // Why it had to go: the button's own proposal divided the stored percent by
    // 100. That preserves the NUMBER and moves the BAR for every suite with
    // more than one case, because a suite-wide percent and a per-case fraction
    // are measured over different populations. It also wrote its two draft
    // fields into the ordinary batched settings save, so it rode along with
    // unrelated edits and required an audit note only when the quality gate
    // happened to be dirty in the same batch.
    //
    // Asserted under BOTH capability answers, which is stronger than the
    // original: there is no wording under which this page proposes a scope
    // change, not merely none when the deployment forbids it.
    const unavailable = renderSettingsSheet();
    expect(screen.queryByText("Switch to verdict policy v2")).toBeNull();
    unavailable.unmount();
    capability.canUpgrade = true;
    renderSettingsSheet();
    expect(screen.queryByText("Advanced")).toBeNull();
    expect(screen.queryByText("Switch to verdict policy v2")).toBeNull();
    expect(screen.queryByText(/already on verdict policy v2/i)).toBeNull();
  });

  it("keeps CI-owned settings readable with Back and no Save", () => {
    renderSettingsSheet({ suite: ciOwnedSuite });
    expect(screen.getByTestId("suite-settings-locked")).toBeDisabled();
    expect(
      within(screen.getByRole("navigation", { name: "breadcrumb" })).getByRole(
        "button",
      ),
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
  });
});

describe("suite settings page with the tabs flag", () => {
  beforeEach(() => {
    flags.suiteSettingsTabs = true;
  });

  const sectionHidden = (container: HTMLElement, key: string) =>
    Boolean(
      container
        .querySelector(`[data-setting-key="${key}"]`)
        ?.closest("[hidden]"),
    );

  it("opens on Settings with the eyebrow, subtitle and tabs, and no Back to suite", () => {
    const { container } = renderSettingsSheet();
    expect(screen.getByText("Suite settings")).toBeInTheDocument();
    expect(
      screen.getByText(
        "What this suite tests and how it grades. Changes apply to the next run.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("navigation", { name: "breadcrumb" })).toBeNull();
    expect(sectionHidden(container, "policy")).toBe(false);
    expect(sectionHidden(container, "passOrFail")).toBe(true);
    expect(
      container.querySelector('[data-settings-layout="inline"]'),
    ).not.toBeNull();
  });

  it("opens Default evaluators from the address", () => {
    const { container } = renderSettingsSheet({
      route: { type: "suite-edit", suiteId: "suite-1", tab: "evaluators" },
    });
    expect(sectionHidden(container, "policy")).toBe(true);
    expect(sectionHidden(container, "passOrFail")).toBe(false);
  });

  it("switches tab through the address when nothing is unsaved", () => {
    renderSettingsSheet();
    fireEvent.click(screen.getByRole("button", { name: "Default evaluators" }));
    expect(noopNav.toSuiteEdit).toHaveBeenCalledWith(
      "suite-1",
      undefined,
      "evaluators",
      { replace: true },
    );
  });

  it("asks before a renamed suite's change is dropped, and Discard clears it", async () => {
    const { container } = renderSettingsSheet();
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Default evaluators" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "You have unsaved changes. Discard them to open Default evaluators, or keep editing and save first.",
    );
    expect(noopNav.toSuiteEdit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(noopNav.toSuiteEdit).toHaveBeenCalledWith(
        "suite-1",
        undefined,
        "evaluators",
        { replace: true },
      ),
    );
    expect(screen.queryByTestId("suite-settings-commit-bar")).toBeNull();
  });
});

describe("suite settings delete button", () => {
  const deleteButton = () =>
    screen.queryByRole("button", { name: "Delete suite" });

  it("offers a destructive trash button in Evaluate when the suite can be deleted", () => {
    const onDelete = vi.fn();
    renderSettingsSheet({ evaluateSettingsDelete: true, onDelete });
    const button = deleteButton();
    expect(button).toBeEnabled();
    expect(button).toHaveClass("bg-destructive");
    expect(button).not.toHaveClass("bg-destructive/50");
    fireEvent.click(button!);
    expect(onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "suite-1" }),
      { hasUnsavedEdits: false },
    );
  });

  it("tells the delete there are unsaved edits", () => {
    const onDelete = vi.fn();
    const { container } = renderSettingsSheet({
      evaluateSettingsDelete: true,
      onDelete,
    });
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    fireEvent.click(deleteButton()!);
    expect(onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "suite-1" }),
      { hasUnsavedEdits: true },
    );
  });

  it("sits to the right of Save settings, with or without unsaved changes", () => {
    const { container } = renderSettingsSheet({ evaluateSettingsDelete: true });
    const followsSave = () =>
      Boolean(
        screen
          .getByRole("button", { name: "Save settings" })
          .compareDocumentPosition(deleteButton()!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    expect(followsSave()).toBe(true);
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    expect(screen.getByTestId("suite-settings-commit-bar")).toBeInTheDocument();
    expect(followsSave()).toBe(true);
  });

  it("leaves the legacy Evals settings header without it", () => {
    renderSettingsSheet();
    expect(deleteButton()).toBeNull();
  });

  it("hides it from someone who cannot delete the suite", () => {
    renderSettingsSheet({ evaluateSettingsDelete: true, canDeleteSuite: false });
    expect(deleteButton()).toBeNull();
  });

  it("offers it on a CI-owned suite, whose settings are read-only", () => {
    // Deleting edits nothing a sync would undo, so the CI lock doesn't apply.
    renderSettingsSheet({ evaluateSettingsDelete: true, suite: ciOwnedSuite });
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect(deleteButton()).toBeEnabled();
  });

  it("is disabled while this suite is being deleted", () => {
    renderSettingsSheet({
      evaluateSettingsDelete: true,
      deletingSuiteId: "suite-1",
    });
    expect(deleteButton()).toBeDisabled();
  });

  it("stays enabled with unsaved changes and is disabled only while saving", async () => {
    let finishSave: (value: { revisionNumber: number }) => void = () => {};
    mocks.applySuiteSettings.mockImplementationOnce(
      () => new Promise((resolve) => (finishSave = resolve)),
    );
    const { container } = renderSettingsSheet({ evaluateSettingsDelete: true });
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    expect(screen.getByTestId("suite-settings-commit-bar")).toBeInTheDocument();
    expect(deleteButton()).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(deleteButton()).toBeDisabled());

    finishSave({ revisionNumber: 4 });
    await waitFor(() => expect(deleteButton()).toBeEnabled());
  });

  async function leaveWithEdits(
    overrides: { deletingSuiteId: string | null; evaluateSettingsDelete?: boolean },
  ) {
    // jsdom has no `window.confirm`; spying makes the guard's prompt visible.
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = renderSettingsSheet({
      evaluateSettingsDelete: true,
      ...overrides,
    });
    openSettingsRow(view.container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    // Not awaited: a blocked navigation never settles.
    act(() => {
      void view.router.navigate("/elsewhere");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = {
      left: screen.queryByTestId("elsewhere") !== null,
      prompted: confirm.mock.calls.length > 0,
    };
    confirm.mockRestore();
    return result;
  }

  it("still guards unsaved edits when no delete is in flight", async () => {
    expect(await leaveWithEdits({ deletingSuiteId: null })).toEqual({
      left: false,
      prompted: true,
    });
  });

  it("lets the post-delete navigation through unsaved edits", async () => {
    expect(await leaveWithEdits({ deletingSuiteId: "suite-1" })).toEqual({
      left: true,
      prompted: false,
    });
  });

  it("keeps the guard during a delete on mounts without the settings delete", async () => {
    expect(
      await leaveWithEdits({
        deletingSuiteId: "suite-1",
        evaluateSettingsDelete: false,
      }),
    ).toEqual({ left: false, prompted: true });
  });

  it("is disabled while another suite is being deleted", () => {
    renderSettingsSheet({
      evaluateSettingsDelete: true,
      deletingSuiteId: "suite-2",
    });
    expect(deleteButton()).toBeDisabled();
  });

  it("hides it when the backend withholds suite.delete", () => {
    capability.canUpgrade = true;
    capability.permissions = { "suite.delete": false };
    renderSettingsSheet({ evaluateSettingsDelete: true });
    expect(deleteButton()).toBeNull();
  });

  it("won't start a save while this suite is being deleted", () => {
    const { container } = renderSettingsSheet({
      evaluateSettingsDelete: true,
      deletingSuiteId: "suite-1",
    });
    openSettingsRow(container, "name");
    fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
      target: { value: "Renamed suite" },
    });
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    expect(mocks.applySuiteSettings).not.toHaveBeenCalled();
  });

  it("shows on both tabs when the tabs flag is on", () => {
    flags.suiteSettingsTabs = true;
    const settings = renderSettingsSheet({ evaluateSettingsDelete: true });
    expect(deleteButton()).toBeEnabled();
    settings.unmount();
    renderSettingsSheet({
      evaluateSettingsDelete: true,
      route: { type: "suite-edit", suiteId: "suite-1", tab: "evaluators" },
    });
    expect(deleteButton()).toBeEnabled();
  });
});
