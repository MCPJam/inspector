import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tests for the source-agnostic promote-dialog core. The per-source adapters
 * (direct history / swarm) are covered by their own tests; here we assert the
 * core's contract: it renders the ADAPTER-provided detail states verbatim,
 * submits `importChatSessionToTestCase` with the summary's sessionId +
 * projectId and the picker selections, and pre-seeds the host attachment from
 * `defaultHostId` when it names a live project host.
 */

const importAction = vi.fn();
const mocks = vi.hoisted(() => ({
  isUserReady: true,
  hosts: [{ hostId: "host-first" }, { hostId: "host-swarm" }] as Array<{
    hostId: string;
  }>,
  hostsLoading: false,
  serversLoading: false,
  servers: [{ name: "Excalidraw" }] as Array<{ name: string }>,
  serverAttachments: [{ _id: "attachment-1" }] as Array<{ _id: string }>,
  serverAttachmentsLoading: false,
  // The real `useQuery` returns `undefined` BOTH while loading and while
  // skipped. A mock that always hands back an array makes
  // `suitesOverview === undefined` unreachable, which is exactly why the two
  // seeding bugs in this file's subject went unnoticed.
  useQuery: vi.fn((_ref: unknown, args: unknown) =>
    args === "skip" ? undefined : ([] as unknown[]),
  ),
  sessionDraft: { enabled: false, opening: false, open: vi.fn() },
}));

vi.mock("@/components/chat-v2/shared/use-open-session-draft", () => ({
  useOpenSessionDraft: () => mocks.sessionDraft,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: (ref: unknown, args: unknown) => mocks.useQuery(ref, args),
  useAction: () => importAction,
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => mocks.isUserReady,
}));

vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({
    servers: mocks.serversLoading ? [] : mocks.servers,
    serversById:
      mocks.serversLoading || mocks.servers.length === 0
        ? new Map()
        : new Map([["srv-excalidraw", "Excalidraw"]]),
    isLoading: mocks.serversLoading,
  }),
  useProjectServerAttachments: () => ({
    serverAttachments: mocks.serverAttachments,
    isLoading: mocks.serverAttachmentsLoading,
  }),
}));

vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({
    hosts: mocks.hosts,
    isLoading: mocks.hostsLoading,
  }),
}));

// Surface the picker VALUES the core wires in, without the heavy editors.
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: ({
    value,
    triggerId,
    offerClear,
    onClearSelection,
  }: {
    value: string | null;
    triggerId?: string;
    offerClear?: boolean;
    onClearSelection?: () => void;
  }) => (
    <button
      type="button"
      id={triggerId}
      data-testid="server-picker"
      data-value={value ?? ""}
      // The two halves the picker asks about separately: may the user empty
      // this field, and can this dialog be told its row went away.
      data-offer-clear={String(offerClear ?? true)}
      data-can-clear={String(Boolean(onClearSelection))}
    />
  ),
}));
// BB-163: the new-suite branch attaches ONE client through a single field,
// so what's worth surfacing is the host id the core wires in.
// Heavy leaf, and not what this file is testing — but it must be mocked, or
// its `useHostMutations` import blows past the `useClients` mock below.
vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({
    isOpen,
    onCreated,
  }: {
    isOpen: boolean;
    onCreated: (hostId: string) => void;
  }) =>
    isOpen ? (
      <button
        type="button"
        data-testid="create-host-dialog"
        onClick={() => onCreated("host-created")}
      />
    ) : null,
}));

vi.mock("@/components/hosts/client-multi-select", () => ({
  ClientMultiSelect: ({
    value,
    onChange,
    triggerId,
  }: {
    value: string[];
    onChange: (next: string[]) => void;
    triggerId?: string;
  }) => (
    <button
      type="button"
      id={triggerId}
      data-testid="client-picker"
      data-host={value.join(",")}
      onClick={() => onChange([])}
    >
      Clear clients
    </button>
  ),
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// The boundary reports every catch; the reporting itself is not this file's
// subject, and Sentry is not wired in tests.
vi.mock("@/lib/error-reporting", () => ({
  reportBoundaryError: vi.fn(),
}));

import userEvent from "@testing-library/user-event";
import { toast } from "@/lib/toast";
import {
  ConvertSessionDialogCore,
  type PromoteSessionDetailState,
} from "../convert-session-dialog-core";
import type { EvalSuiteOverviewEntry } from "@/components/evals/types";

const SUMMARY = {
  sessionId: "chat-session-id-1",
  title: "draw a dog",
  projectId: "proj-1",
};

const READY_DETAIL: PromoteSessionDetailState = {
  loading: false,
  error: null,
  usedServerIds: ["srv-excalidraw"],
  selectedServers: [],
};

function renderCore(
  overrides: Partial<{
    detail: PromoteSessionDetailState;
    defaultHostId: string | null;
    hostDefaultResolved: boolean;
  }> = {},
) {
  return render(
    <ConvertSessionDialogCore
      open
      summary={SUMMARY}
      detail={overrides.detail ?? READY_DETAIL}
      isAuthenticated
      defaultHostId={overrides.defaultHostId}
      hostDefaultResolved={overrides.hostDefaultResolved}
      onOpenChange={vi.fn()}
      onImported={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isUserReady = true;
  mocks.hosts = [{ hostId: "host-first" }, { hostId: "host-swarm" }];
  mocks.hostsLoading = false;
  mocks.serversLoading = false;
  mocks.servers = [{ name: "Excalidraw" }];
  mocks.serverAttachments = [{ _id: "attachment-1" }];
  mocks.serverAttachmentsLoading = false;
  mocks.sessionDraft.enabled = false;
  mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
    args === "skip" ? undefined : [],
  );
});

/**
 * A suite-overview entry with the fields the dialog reads, and the required
 * `EvalSuite` scaffolding it does not. Typed on purpose: an untyped literal
 * let a backend rename of `resolvedServerNames` or `hostName` leave every test
 * green while the summary line silently went blank.
 */
function suiteEntry(suite: {
  _id: string;
  name: string;
  environment?: { servers: string[] };
  serverAttachment?: EvalSuiteOverviewEntry["suite"]["serverAttachment"];
  hostAttachments?: EvalSuiteOverviewEntry["suite"]["hostAttachments"];
  source?: EvalSuiteOverviewEntry["suite"]["source"];
  declaredSuiteId?: string;
}): EvalSuiteOverviewEntry {
  return {
    suite: {
      createdBy: "user-1",
      description: "",
      configRevision: "r1",
      createdAt: 1,
      updatedAt: 1,
      environment: { servers: [] },
      ...suite,
    },
    latestRun: null,
    recentRuns: [],
    passRateTrend: [],
    totals: { passed: 0, failed: 0, runs: 0 },
  };
}

/** Full standalone-group shape; `resolvedServerNames` is what the UI reads. */
function serverGroup(...resolvedServerNames: string[]) {
  return {
    _id: "attachment-group",
    name: "Group",
    serverIds: resolvedServerNames.map((_, i) => `srv-${i}`),
    resolvedServerNames,
  };
}

/** Full `hostAttachments` shape; the hydrated fields are what the UI reads. */
function hostAttachment(hostName: string) {
  return {
    namedHostId: `host-${hostName.toLowerCase()}`,
    enabledOptionalServerIds: [],
    hostName,
    resolvedServerNames: [],
  };
}

describe("ConvertSessionDialogCore", () => {
  it("renders the adapter's loading state", () => {
    renderCore({
      detail: {
        loading: true,
        error: null,
        usedServerIds: [],
        selectedServers: [],
      },
    });
    expect(screen.getByText(/Loading session details/)).toBeTruthy();
  });

  it("renders the adapter's error state and blocks submission", () => {
    renderCore({
      detail: {
        loading: false,
        error: "Swarm session's run attempt has not completed",
        usedServerIds: [],
        selectedServers: [],
      },
    });
    expect(screen.getByText(/has not completed/)).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Save as test case" });
    expect(submit.hasAttribute("disabled")).toBe(true);
  });

  /**
   * BB-163 removed the always-on "Session servers" chip row. The session's
   * servers still drive the generated suite name, which is where a reader
   * now sees them — and it is the only place, because showing them twice was
   * BB-93's "why do I see server selection twice?".
   */
  it("seeds the suite name from the adapter-provided usedServerIds, without a chip row", () => {
    renderCore();
    expect(
      (screen.getByLabelText("Suite name") as HTMLInputElement).value,
    ).toContain("Excalidraw");
    expect(screen.queryByText("Session servers")).toBeNull();
  });

  it("submits sessionId + projectId + picker selections on the new-suite branch", async () => {
    importAction.mockResolvedValue({
      suiteId: "suite-1",
      testCaseId: "case-1",
    });
    renderCore();

    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(importAction).toHaveBeenCalledTimes(1));
    expect(importAction).toHaveBeenCalledWith({
      sessionId: "chat-session-id-1",
      projectId: "proj-1",
      testCaseTitle: "draw a dog",
      newSuiteName: expect.stringContaining("Excalidraw"),
      newSuiteServerAttachmentId: "attachment-1",
      newSuiteHostAttachments: [
        { namedHostId: "host-first", enabledOptionalServerIds: [] },
      ],
    });
  });

  /**
   * The same refusal reaches the user from two places: the load path (the
   * alert) and this one (a toast). Before BB-247 the toast rendered the
   * backend's internal sentence wrapped in the Convex envelope, so one refusal
   * read two different ways depending on which half of the dialog produced it.
   */
  it("shows our coded promotion copy when submit is refused, not the envelope", async () => {
    importAction.mockRejectedValue(
      Object.assign(
        new Error(
          "[CONVEX A(chatSessionPromote:importChatSessionToTestCase)] " +
            "[Request ID: 0184] Server Error Uncaught Error: Swarm session's " +
            "run attempt has not completed. at assertSwarmAttemptSucceeded " +
            "(../convex/chatSessionPromote.ts:462:6)",
        ),
        { data: { code: "SWARM_ATTEMPT_NOT_SUCCEEDED" } },
      ),
    );
    renderCore();

    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const shown = vi.mocked(toast.error).mock.calls[0][0] as string;
    expect(shown).toMatch(/did not finish/i);
    expect(shown).not.toMatch(/Uncaught Error/);
    expect(shown).not.toMatch(/Request ID/);
    expect(shown).not.toMatch(/convex\/chatSessionPromote\.ts/);
  });

  it("pre-seeds the client attachment from defaultHostId when it names a project host", () => {
    renderCore({ defaultHostId: "host-swarm" });
    expect(screen.getByTestId("client-picker").getAttribute("data-host")).toBe(
      "host-swarm",
    );
  });

  it("falls back to the first project host when defaultHostId is unknown", () => {
    renderCore({ defaultHostId: "host-deleted" });
    expect(screen.getByTestId("client-picker").getAttribute("data-host")).toBe(
      "host-first",
    );
  });

  it("does not seed hosts while detail is loading, so a late defaultHostId still wins", () => {
    // Project hosts are typically cached before the promote detail resolves;
    // seeding during load would grab projectHosts[0] and the non-empty
    // attachment would then block the authoritative reseed.
    const loading: PromoteSessionDetailState = {
      loading: true,
      error: null,
      usedServerIds: [],
      selectedServers: [],
    };
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={loading}
        isAuthenticated
        defaultHostId={null}
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    // BB-163: while the detail is in flight the destination area is a
    // spinner, so there is no client field to have seeded yet.
    expect(screen.queryByTestId("client-picker")).toBeNull();
    expect(screen.getByText(/Loading session details/)).toBeTruthy();

    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        defaultHostId="host-swarm"
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    expect(screen.getByTestId("client-picker").getAttribute("data-host")).toBe(
      "host-swarm",
    );
  });

  it("does not seed a cached project host before the adapter resolves its host default", () => {
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        defaultHostId={null}
        hostDefaultResolved={false}
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    expect(screen.getByTestId("client-picker").getAttribute("data-host")).toBe(
      "",
    );

    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        defaultHostId="host-swarm"
        hostDefaultResolved
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    expect(screen.getByTestId("client-picker").getAttribute("data-host")).toBe(
      "host-swarm",
    );
  });

  it("offers an inline create when the project has no clients", async () => {
    // Otherwise a dead end: the seeding effect needs a host to attach, so
    // `newSuiteRequirementsMet` stays false and submit is dead behind an empty
    // dropdown that explains nothing.
    mocks.hosts = [];
    renderCore();

    expect(screen.getByTestId("promote-create-client")).toBeTruthy();
    // The half of `newSuiteRequirementsMet` this state exists for: without
    // it the created suite lands with no client attached, so Promote has to
    // be dead until one is picked. Dropping the term leaves every other
    // assertion in this file green.
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("promote-create-client"));
    // The mock dialog reports a created host; it must land in the field
    // rather than dropping the user back at the empty dropdown.
    fireEvent.click(screen.getByTestId("create-host-dialog"));

    await waitFor(() =>
      expect(
        screen.getByTestId("client-picker").getAttribute("data-host"),
      ).toBe("host-created"),
    );
  });

  it("keeps the list empty when a client created inline is then cleared", async () => {
    mocks.hosts = [];
    const { rerender } = renderCore();
    fireEvent.click(screen.getByTestId("promote-create-client"));
    fireEvent.click(screen.getByTestId("create-host-dialog"));
    mocks.hosts = [{ hostId: "host-created" }];
    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("client-picker"));

    await waitFor(() =>
      expect(
        screen.getByTestId("client-picker").getAttribute("data-host"),
      ).toBe(""),
    );
  });

  it("does not offer to create a client while the host list is still loading", () => {
    // An empty array mid-flight is not a project without clients, and
    // offering Create there invites a duplicate on first render.
    mocks.hosts = [];
    mocks.hostsLoading = true;
    renderCore();

    expect(screen.queryByTestId("promote-create-client")).toBeNull();
    // Same as the server-group sibling: the Client column's own note is
    // suppressed here, so the pending line is the only thing accounting for
    // a Promote that nothing has seeded a host for.
    expect(screen.getByTestId("promote-server-check-pending")).toBeTruthy();
  });

  it("says so when the project has no server groups for a new suite", () => {
    // `newSuiteRequirementsMet` needs a `serverAttachmentId`, so without this
    // the column is a normal-looking field over a Promote that never enables.
    mocks.serverAttachments = [];
    renderCore();

    expect(screen.getByTestId("promote-no-server-groups").textContent).toMatch(
      /no server groups yet/i,
    );
    // The server half of `newSuiteRequirementsMet`, for the same reason as
    // the client half above: no group means nothing to attach, so Promote
    // stays dead rather than creating a suite in the broken state the
    // pickers were added to prevent.
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("points at the missing servers when the project has none either", () => {
    // "Create one from the picker above" is a dead end here: the picker's
    // create needs a project server to put in the group. Modelled as a
    // RESOLVED empty list — using the loading flag for this asserted the
    // false claim below instead of the intended one.
    mocks.serverAttachments = [];
    mocks.servers = [];
    renderCore();

    expect(screen.getByTestId("promote-no-server-groups").textContent).toMatch(
      /no servers yet/i,
    );
    // A RESOLVED empty list is an answer, not a wait. Keying the pending line
    // on `knownServerNames.length === 0` instead of the loading flag survived
    // every other test in this file — the mock couples the two — and would
    // leave a project with no servers spinning here forever.
    expect(screen.queryByTestId("promote-server-check-pending")).toBeNull();
  });

  it("does not treat a project with zero servers as still loading", () => {
    // The other half of that mutant, with the pickers satisfied so the
    // button's own state is readable: no servers is a fact about the project,
    // and it must not hold Promote or the spinner.
    mocks.servers = [];
    renderCore();

    expect(screen.queryByTestId("promote-server-check-pending")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("does not claim a project has no servers while the server list loads", () => {
    // `knownServerNames` is `[]` until `useProjectServers` answers, so the
    // note picked its copy off a list it did not have yet and told a project
    // with servers that it had none.
    mocks.serverAttachments = [];
    mocks.serversLoading = true;
    renderCore();

    expect(screen.queryByTestId("promote-no-server-groups")).toBeNull();
  });

  it("does not claim a project has no server groups while they load", () => {
    // Same rule as the Client column: an empty array mid-flight is not an
    // answer about the project.
    mocks.serverAttachments = [];
    mocks.serverAttachmentsLoading = true;
    renderCore();

    expect(screen.queryByTestId("promote-no-server-groups")).toBeNull();
    // Hiding the note is only half an answer: nothing has seeded
    // `serverAttachmentId`, so Promote is dead through this window and the
    // pending line is what says why. Asserting only the silence pinned a
    // populated form over a dead button with no reason on screen.
    expect(screen.getByTestId("promote-server-check-pending")).toBeTruthy();
  });

  it("blocks submit while the project's server names are still loading", async () => {
    // Suppressing the missing-servers comparison during that window is right;
    // leaving submit enabled through it is not — a session server would slip
    // past the opt-in and write a case that cannot run.
    mocks.serversLoading = true;
    const entries = [
      suiteEntry({
        _id: "suite-billing",
        name: "Billing evals",
        environment: { servers: ["Excalidraw"] },
        hostAttachments: [hostAttachment("Claude")],
      }),
    ];
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : entries,
    );
    renderCore();

    await waitFor(() => expect(screen.getByText("Billing evals")).toBeTruthy());
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // ...and it does not accuse the suite in the meantime.
    expect(screen.queryByText(/missing these servers/i)).toBeNull();
    // Suppressing the false accusation is right; saying nothing at all left a
    // populated form over a dead button with no reason on screen.
    expect(screen.getByTestId("promote-server-check-pending")).toBeTruthy();
  });

  it("does not accuse a pinned group while the server names are loading", async () => {
    // The sibling of the check above, and the one I left unguarded: an
    // unresolved session ref can never match a NAME in the group, so every
    // server read as unreachable and the fixed-group warning fired on a suite
    // that covers the session perfectly.
    mocks.serversLoading = true;
    const entries = [
      suiteEntry({
        _id: "suite-grouped",
        name: "Billing evals",
        environment: { servers: [] },
        serverAttachment: serverGroup("Excalidraw"),
        hostAttachments: [hostAttachment("Claude")],
      }),
    ];
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : entries,
    );
    renderCore();

    await waitFor(() => expect(screen.getByText("Billing evals")).toBeTruthy());
    expect(screen.queryByText(/server group is missing servers/i)).toBeNull();
  });

  it("shows only the new-suite fields when the project has no suites", () => {
    // Spec: no radio nobody can answer, and explicitly no nested
    // create-suite modal.
    renderCore();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByLabelText("Suite name")).toBeTruthy();
    expect(screen.getByTestId("client-picker")).toBeTruthy();
    expect(screen.getByTestId("server-picker")).toBeTruthy();
  });

  it("can be told a deleted row is gone, without offering to empty a field it needs", () => {
    // `newSuiteRequirementsMet` needs a `serverAttachmentId`, so no X here.
    // The callback still goes down: deleting the selected group from inside
    // the picker has to reach this dialog, or it keeps an id pointing at
    // nothing — which is what withholding both props cost.
    renderCore();

    const picker = screen.getByTestId("server-picker");
    expect(picker).toHaveAttribute("data-offer-clear", "false");
    expect(picker).toHaveAttribute("data-can-clear", "true");
  });

  it("skips the suite subscription while the database user is not ready", () => {
    mocks.isUserReady = false;

    renderCore();

    expect(mocks.useQuery).toHaveBeenCalledWith(
      "testSuites:getTestSuitesOverview",
      "skip",
    );
  });
});

/**
 * BB-163 — the two "Add to" states.
 *
 * The load-bearing claim of the redesign is that client and server belong to
 * the SUITE, not the case: the existing-suite branch reports the destination's
 * pair read-only and never asks for it, and only a brand-new suite gets
 * pickers. These pin both halves, plus the default the spec calls for.
 */
describe("ConvertSessionDialogCore — Add to", () => {
  const SUITE_ENTRIES: EvalSuiteOverviewEntry[] = [
    suiteEntry({
      _id: "suite-billing",
      name: "Billing evals",
      environment: { servers: ["Excalidraw"] },
      hostAttachments: [hostAttachment("Claude")],
    }),
    suiteEntry({
      _id: "suite-other",
      name: "Checkout evals",
      environment: { servers: ["Excalidraw"] },
      hostAttachments: [hostAttachment("Cursor")],
    }),
  ];

  function renderWithSuites() {
    mocks.useQuery.mockReturnValue(SUITE_ENTRIES);
    return renderCore();
  }

  it("defaults to Existing suite and pre-selects the first one", () => {
    renderWithSuites();
    expect(
      screen
        .getByTestId("promote-destination-existing")
        .getAttribute("data-selected"),
    ).toBe("true");
    // Paired with the opposite card: every `data-selected` assertion in this
    // file checked "true", so a hardcoded `data-selected="true"` on
    // `DestinationCard` passed all of them.
    expect(
      screen
        .getByTestId("promote-destination-new")
        .getAttribute("data-selected"),
    ).toBe("false");
    expect(screen.getByText("Billing evals")).toBeTruthy();
  });

  it("moves the selected marker to New suite when it is picked", () => {
    renderWithSuites();
    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));

    expect(
      screen
        .getByTestId("promote-destination-new")
        .getAttribute("data-selected"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("promote-destination-existing")
        .getAttribute("data-selected"),
    ).toBe("false");
  });

  it("blocks submit until the suite list lands, rather than defaulting to New", async () => {
    // BB-163's own bug. During the pending window `destinationMode` still
    // holds its `useState("new")` initial value and the new-suite fields are
    // all seeded — they do not wait on suites — so Promote went live and
    // created a duplicate suite in a project that already had them.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : undefined,
    );
    const { rerender } = renderCore();

    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);

    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES,
    );
    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Save as test case" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  it("opens the proposed case as a draft in the chosen suite with recorded cases on", async () => {
    mocks.sessionDraft.enabled = true;
    mocks.sessionDraft.open.mockResolvedValue("opened");
    renderWithSuites();
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));
    await waitFor(() =>
      expect(mocks.sessionDraft.open).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          session: { sessionId: "chat-session-id-1" },
          suiteId: "suite-billing",
        }),
      ),
    );
    expect(importAction).not.toHaveBeenCalled();
  });

  // The backend import keeps only the prompt and checks, so a new suite is
  // created first and the recorded case opens there as a draft.
  it("creates the new suite and opens the draft in it with recorded cases on", async () => {
    mocks.sessionDraft.enabled = true;
    mocks.sessionDraft.open.mockResolvedValue("opened");
    renderWithSuites();
    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));

    await waitFor(() =>
      expect(mocks.sessionDraft.open).toHaveBeenCalledWith({
        projectId: "proj-1",
        session: { sessionId: "chat-session-id-1" },
        title: "draw a dog",
        newSuite: {
          name: expect.stringContaining("Excalidraw"),
          serverAttachmentId: "attachment-1",
          hostAttachments: [
            { namedHostId: "host-first", enabledOptionalServerIds: [] },
          ],
        },
        serverNames: ["Excalidraw"],
      }),
    );
    expect(importAction).not.toHaveBeenCalled();
  });

  it("opens the draft in a suite without the session's server and says what to do", async () => {
    mocks.sessionDraft.enabled = true;
    mocks.sessionDraft.open.mockResolvedValue("opened");
    mocks.useQuery.mockReturnValue([
      suiteEntry({ _id: "suite-bare", name: "Bare evals" }),
    ]);
    renderCore();

    expect(
      screen.getByTestId("promote-draft-missing-servers").textContent,
    ).toContain("This suite doesn't include Excalidraw");
    // Nothing to opt into: the draft cannot add the server.
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));

    await waitFor(() =>
      expect(mocks.sessionDraft.open).toHaveBeenCalledWith(
        expect.objectContaining({ suiteId: "suite-bare" }),
      ),
    );
    expect(importAction).not.toHaveBeenCalled();
  });

  // The name field holds the session's own title or the first prompt cut as
  // the proposal cuts it, so the draft keeps what the dialog showed, and a
  // renamed session keeps its name.
  it("names the draft with the name the dialog showed", async () => {
    mocks.sessionDraft.enabled = true;
    mocks.sessionDraft.open.mockResolvedValue("failed");
    mocks.useQuery.mockReturnValue(SUITE_ENTRIES);
    render(
      <ConvertSessionDialogCore
        open
        summary={{ ...SUMMARY, title: "Echo flow" }}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    const submit = screen.getByRole("button", { name: "Review and save" });

    fireEvent.click(submit);
    await waitFor(() => expect(mocks.sessionDraft.open).toHaveBeenCalledTimes(1));
    expect(mocks.sessionDraft.open.mock.calls[0][0]).toMatchObject({
      title: "Echo flow",
    });

    fireEvent.change(screen.getByLabelText("Test case name"), {
      target: { value: "Dog drawing" },
    });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.sessionDraft.open).toHaveBeenCalledTimes(2));
    expect(mocks.sessionDraft.open.mock.calls[1][0]).toMatchObject({
      title: "Dog drawing",
    });
  });

  it("reports the selected suite's client and server read-only", () => {
    renderWithSuites();
    expect(
      screen.getByTestId("promote-existing-suite-summary").textContent,
    ).toBe("Claude · Excalidraw");
  });

  it("does NOT ask for client or server on the existing-suite branch", () => {
    renderWithSuites();
    expect(screen.queryByTestId("client-picker")).toBeNull();
    expect(screen.queryByTestId("server-picker")).toBeNull();
    expect(screen.queryByLabelText("Suite name")).toBeNull();
  });

  it("reveals suite name, client and server once New suite is picked", () => {
    renderWithSuites();
    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));

    expect(screen.getByLabelText("Suite name")).toBeTruthy();
    expect(screen.getByTestId("client-picker")).toBeTruthy();
    expect(screen.getByTestId("server-picker")).toBeTruthy();
    // ...and the existing branch's picker folds away with it.
    expect(screen.queryByTestId("promote-existing-suite-summary")).toBeNull();
  });

  it("keeps the client list empty after the user clears it", async () => {
    renderWithSuites();
    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("client-picker").getAttribute("data-host"),
      ).not.toBe(""),
    );
    fireEvent.click(screen.getByTestId("client-picker"));
    await waitFor(() =>
      expect(
        screen.getByTestId("client-picker").getAttribute("data-host"),
      ).toBe(""),
    );
  });

  it("names Clients and Server through their labels, not just their values", () => {
    // Without a trigger id the accessible name is only the selected value —
    // "Claude", never "Client". `getByLabelText` fails unless the label is
    // really bound to the control.
    renderWithSuites();
    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));

    expect(screen.getByLabelText("Client")).toBe(
      screen.getByTestId("client-picker"),
    );
    expect(screen.getByLabelText("Server")).toBe(
      screen.getByTestId("server-picker"),
    );
  });

  it("reports a pinned server group, not the empty environment behind it", () => {
    // A group-backed suite leaves `environment.servers` empty
    // (`createTestSuite` stores `args.environment?.servers ?? []`), so reading
    // only the environment showed the client alone for every modern suite.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-grouped",
        name: "Billing evals",
        environment: { servers: [] },
        serverAttachment: serverGroup("Stripe", "GitHub"),
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    expect(
      screen.getByTestId("promote-existing-suite-summary").textContent,
    ).toBe("Claude · Stripe, GitHub");
  });

  it("says a pinned group cannot be fixed from here, instead of promising it", async () => {
    // `startTestSuiteRun` takes the standalone group's selection and skips
    // the per-host fallback, so the opt-in — which patches
    // `environment.servers` — cannot change what this suite runs against.
    // Claiming otherwise collected a confirmation that changed nothing and
    // then ran the case without the server.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-grouped",
        name: "Billing evals",
        environment: { servers: [] },
        // The group does NOT carry the session's Excalidraw server.
        serverAttachment: serverGroup("Stripe"),
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    expect(screen.getByText(/server group is missing servers/i)).toBeTruthy();
    expect(screen.getByText(/run without that server/i)).toBeTruthy();
    // The gate-satisfying opt-in stays — the import still needs it — but it
    // no longer claims to add anything to the suite.
    expect(screen.getByText(/record these servers on the suite/i)).toBeTruthy();
    expect(
      screen.queryByText(/add the missing servers to this suite/i),
    ).toBeNull();
  });

  it("treats an EMPTY pinned group as an override, not as no group", async () => {
    // The case `hasPinnedGroup` is `Boolean(serverAttachment)` rather than
    // `pinnedGroupServers.length > 0` for. `resolveStandaloneSelection` keeps
    // a live-but-empty selection as `[]`, and `startTestSuiteRun` skips the
    // per-host fallback whenever the override is non-null — so an empty group
    // really does mean "no servers at run time", not "no group pinned".
    // Reverting the length check keeps every other test in this file green.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-empty-group",
        name: "Billing evals",
        environment: { servers: [] },
        serverAttachment: serverGroup(),
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    expect(screen.getByText(/server group is missing servers/i)).toBeTruthy();
    // ...and the opt-in stops promising the group will be updated.
    expect(screen.getByText(/record these servers on the suite/i)).toBeTruthy();
    expect(
      screen.queryByText(/add the missing servers to this suite/i),
    ).toBeNull();
  });

  it("stays quiet when the pinned group already covers the session", async () => {
    // The common case, and the one the false positive was loudest in.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-grouped",
        name: "Billing evals",
        environment: { servers: [] },
        serverAttachment: serverGroup("Excalidraw"),
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    expect(screen.queryByText(/server group is missing servers/i)).toBeNull();
  });

  it("does not call a server the pinned group carries missing from the environment", async () => {
    // The report: "Suite for matching UT" read "ChatGPT · Excalidraw (App)"
    // and, right under it, "recorded environment is missing these servers:
    // Excalidraw (App)". A group-backed suite leaves `environment.servers`
    // empty, and the import gate now counts the group (mcpjam-backend#1635).
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-grouped",
        name: "Suite for matching UT",
        environment: { servers: [] },
        serverAttachment: serverGroup("Excalidraw"),
        hostAttachments: [hostAttachment("ChatGPT")],
      }),
    ]);
    renderCore();

    expect(
      screen.getByTestId("promote-existing-suite-summary").textContent,
    ).toBe("ChatGPT · Excalidraw");
    expect(screen.queryByText(/recorded environment is missing/i)).toBeNull();
    expect(screen.queryByText(/record these servers on the suite/i)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("drops a missing-servers opt-in when the suite it was ticked for changes", async () => {
    // The box records a decision about ONE suite's environment. Carrying the
    // tick across a suite change would let a submit patch the new suite on a
    // confirmation nobody gave for it.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-a",
        name: "Suite A",
        environment: { servers: [] },
        hostAttachments: [hostAttachment("Claude")],
      }),
      suiteEntry({
        _id: "suite-b",
        name: "Suite B",
        environment: { servers: [] },
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    // Suite A is pre-selected and, with an empty environment, is short the
    // session's Excalidraw server.
    const optIn = screen.getByRole("checkbox");
    fireEvent.click(optIn);
    expect(optIn.getAttribute("data-state")).toBe("checked");
    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "Suite B" }));

    expect(screen.getByRole("checkbox").getAttribute("data-state")).toBe(
      "unchecked",
    );
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("still defaults to Existing suite when the users row lands late", async () => {
    // Bug 2. `suitesQueryActive` requires `isUserReady`, so on the
    // authed-but-bootstrapping path the query is SKIPPED, not resolved.
    // Reading that `undefined` as "no suites" seeded New suite and stamped the
    // default ref, and the ref then blocked re-seeding once the list arrived.
    mocks.isUserReady = false;
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES,
    );
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    // Nothing decided yet — a SPINNER, not a branch and not a blank area,
    // which "no radiogroup" alone would have accepted.
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText(/loading this project's suites/i)).toBeTruthy();

    mocks.isUserReady = true;
    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(
        screen
          .getByTestId("promote-destination-existing")
          .getAttribute("data-selected"),
      ).toBe("true"),
    );
  });

  it("keeps the chosen suite when the summary object changes identity", async () => {
    // Bug 1. Both adapters build `summary` with `useMemo` over Convex results,
    // so a subscription push hands the core an equal-but-new object. Clearing
    // `selectedSuiteId` on that identity wiped the selection, and the seeding
    // effect refused to restore it because its ref was already stamped.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES,
    );
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByText("Billing evals")).toBeTruthy());

    // A user picks the second suite by hand.
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(
      await screen.findByRole("option", { name: "Checkout evals" }),
    );
    expect(screen.getByText("Checkout evals")).toBeTruthy();

    // Same session, brand-new object — what every Convex push produces.
    rerender(
      <ConvertSessionDialogCore
        open
        summary={{ ...SUMMARY }}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    expect(screen.getByText("Checkout evals")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("does not re-seed over a user's choice when the suites array is reallocated", async () => {
    // The guard ref exists for this, and no test reached it: the fixtures were
    // a module-level constant, so `availableSuites` never changed identity and
    // the effect never re-ran after mount. Convex allocates a new array on
    // every update.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES.map((e) => ({ ...e })),
    );
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByText("Billing evals")).toBeTruthy());

    fireEvent.click(screen.getByRole("radio", { name: "New suite" }));
    expect(
      screen
        .getByTestId("promote-destination-new")
        .getAttribute("data-selected"),
    ).toBe("true");

    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    expect(
      screen
        .getByTestId("promote-destination-new")
        .getAttribute("data-selected"),
    ).toBe("true");
  });

  it("falls back to the new-suite branch when every suite disappears", async () => {
    // `effectiveDestinationMode`'s reason for existing, and it had no test.
    // The sibling below covers ONE suite vanishing with others left, where
    // the existing branch is still reachable and submit must stay dead. Here
    // the whole list empties for a session already stamped by the seeding
    // effect, so `destinationMode` keeps saying "existing" for a branch that
    // is no longer on screen — dropping the guard leaves Promote validating
    // against a suite entry that cannot exist.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES,
    );
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByText("Billing evals")).toBeTruthy());

    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : [],
    );
    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.queryByRole("radiogroup")).toBeNull());
    expect(screen.getByLabelText("Suite name")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("blocks submit when the selected suite disappears from under the dialog", async () => {
    // A Convex push can drop the pre-selected suite — deleted elsewhere, or
    // `source` flipped past the `availableSuites` filter. Gating on the id
    // left Promote enabled over a picker reading "Choose a suite".
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES,
    );
    const props = {
      open: true,
      summary: SUMMARY,
      detail: READY_DETAIL,
      isAuthenticated: true,
      onOpenChange: vi.fn(),
      onImported: vi.fn(),
    };
    const { rerender } = render(<ConvertSessionDialogCore {...props} />);

    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));

    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : SUITE_ENTRIES.slice(1),
    );
    rerender(<ConvertSessionDialogCore {...props} />);

    // The read-only client · server line is the visible tell: it renders off
    // `selectedSuiteEntry`, so its absence is the dialog admitting the id
    // resolves to nothing.
    expect(screen.queryByTestId("promote-existing-suite-summary")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Save as test case" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("sends the environment opt-in the user actually ticked", async () => {
    // `updateSuiteEnvironment` is the one payload field a person decided, and
    // `toMatchObject` does not pin it: dropping it from the spread left all
    // 47 tests green while the consented patch never reached the backend.
    importAction.mockResolvedValue({ suiteId: "suite-thin", testCaseId: "c" });
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-thin",
        name: "Billing evals",
        environment: { servers: [] },
        hostAttachments: [hostAttachment("Claude")],
      }),
    ]);
    renderCore();

    fireEvent.click(screen.getByRole("checkbox"));
    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(importAction).toHaveBeenCalledTimes(1));
    expect(importAction).toHaveBeenCalledWith({
      sessionId: "chat-session-id-1",
      projectId: "proj-1",
      destinationSuiteId: "suite-thin",
      updateSuiteEnvironment: true,
      testCaseTitle: "draw a dog",
    });
  });

  it("submits into the pre-selected suite without re-asking for a destination", async () => {
    importAction.mockResolvedValue({
      suiteId: "suite-billing",
      testCaseId: "c",
    });
    renderWithSuites();

    const submit = screen.getByRole("button", { name: "Save as test case" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(importAction).toHaveBeenCalledTimes(1));
    expect(importAction.mock.calls[0][0]).toMatchObject({
      destinationSuiteId: "suite-billing",
      testCaseTitle: "draw a dog",
    });
    // Suite-owned inputs are never sent from this branch.
    expect(importAction.mock.calls[0][0]).not.toHaveProperty("newSuiteName");
    expect(importAction.mock.calls[0][0]).not.toHaveProperty(
      "newSuiteHostAttachments",
    );
  });
});

/**
 * The test-case name, and the two ways its seeding can go wrong.
 *
 * The async adapter builds `summary.title` from a SEED fallback until the
 * detail read lands, so a latch that stamps on the first title it sees pins
 * the placeholder — a promoted User Testing session gets named after the
 * visitor. Dropping the latch instead re-clobbers a title being typed, which
 * is what the latch was added for. Both halves need a test.
 */
describe("ConvertSessionDialogCore — test case name seeding", () => {
  const SEEDED = { ...SUMMARY, title: "Ana García" };
  const RESOLVED = { ...SUMMARY, title: "Refund flow with Stripe" };

  function renderWith(summary: typeof SUMMARY, hostDefaultResolved: boolean) {
    return render(
      <ConvertSessionDialogCore
        open
        summary={summary}
        detail={READY_DETAIL}
        isAuthenticated
        hostDefaultResolved={hostDefaultResolved}
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
  }

  const nameInput = () =>
    screen.getByLabelText("Test case name") as HTMLInputElement;

  it("takes the resolved title, not the seed the adapter opened with", async () => {
    const { rerender } = renderWith(SEEDED, false);
    // Same sessionId throughout — this is one session whose title arrives
    // late, which is exactly what the latch used to make permanent.
    rerender(
      <ConvertSessionDialogCore
        open
        summary={RESOLVED}
        detail={READY_DETAIL}
        isAuthenticated
        hostDefaultResolved
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(nameInput().value).toBe("Refund flow with Stripe"),
    );
  });

  it("keeps a title the user typed when the real one lands after them", async () => {
    // The field renders above the detail spinner and is editable throughout,
    // so gating on `hostDefaultResolved` alone would only narrow this window.
    const { rerender } = renderWith(SEEDED, false);
    fireEvent.change(nameInput(), { target: { value: "my own name" } });

    rerender(
      <ConvertSessionDialogCore
        open
        summary={RESOLVED}
        detail={READY_DETAIL}
        isAuthenticated
        hostDefaultResolved
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await waitFor(() => expect(nameInput().value).toBe("my own name"));
  });

  it("seeds immediately for an adapter with no async title", () => {
    // `hostDefaultResolved` defaults true, so the direct-history adapter is
    // untouched by the gate above.
    renderWith(RESOLVED, true);
    expect(nameInput().value).toBe("Refund flow with Stripe");
  });
});

/**
 * D8f2 — the content-transfer acknowledgement.
 *
 * Three things worth pinning: it is asked ONLY when the server says so, it is
 * REQUIRED rather than advisory, and an unticked box sends nothing. That last
 * one matters most: a client that sent `true` regardless would stamp an audit
 * record saying a person decided something they were never shown.
 */
describe("ConvertSessionDialogCore — content-transfer acknowledgement", () => {
  const ACK_DETAIL: PromoteSessionDetailState = {
    ...READY_DETAIL,
    requiresContentTransferAcknowledgement: true,
  };

  const ackCheckbox = () =>
    screen.getByRole("checkbox", {
      name: /copies a tester's content into a durable test case/i,
    });

  it("does not ask when the server did not say to", () => {
    renderCore();
    expect(
      screen.queryByText(/Someone else wrote this transcript/i),
    ).toBeNull();
  });

  it("asks when the server says this is someone else's transcript", () => {
    renderCore({ detail: ACK_DETAIL });
    expect(
      screen.getByText(/Someone else wrote this transcript/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/copies a tester's own words into a test case/i),
    ).toBeTruthy();
  });

  it("is never pre-ticked", () => {
    renderCore({ detail: ACK_DETAIL });
    expect(ackCheckbox().getAttribute("data-state")).toBe("unchecked");
  });

  it("BLOCKS submit until it is ticked, rather than warning", () => {
    renderCore({ detail: ACK_DETAIL });
    const submit = screen.getByRole("button", {
      name: "Save as test case",
    });
    expect(submit.hasAttribute("disabled")).toBe(true);

    fireEvent.click(ackCheckbox());
    expect(submit.hasAttribute("disabled")).toBe(false);
  });

  it("is a real focusable control, not a div with a click handler", () => {
    renderCore({ detail: ACK_DETAIL });
    const checkbox = ackCheckbox();
    // A native <button role="checkbox"> is what makes Space activate it and
    // Tab reach it. The accessible name comes from a <label htmlFor> bound to
    // this id, and the consequence is what a screen reader reads with it.
    expect(checkbox.tagName).toBe("BUTTON");
    expect(checkbox.getAttribute("id")).toBe("content-transfer-ack");
    expect(checkbox.getAttribute("aria-describedby")).toBe(
      "content-transfer-consequence",
    );
    expect(checkbox.hasAttribute("disabled")).toBe(false);
  });

  it("is reachable and tickable by keyboard ALONE", async () => {
    // `userEvent` models real keyboard semantics — Space on a focused button
    // activates it — where a bare `fireEvent.keyDown` does not, because jsdom
    // never synthesizes the click a browser would. No pointer event is fired
    // anywhere in this test.
    const user = userEvent.setup();
    renderCore({ detail: ACK_DETAIL });
    const checkbox = ackCheckbox();
    const submit = screen.getByRole("button", {
      name: "Save as test case",
    });
    expect(submit.hasAttribute("disabled")).toBe(true);

    checkbox.focus();
    expect(document.activeElement).toBe(checkbox);

    await user.keyboard("[Space]");
    expect(checkbox.getAttribute("data-state")).toBe("checked");
    expect(submit.hasAttribute("disabled")).toBe(false);

    // ...and back off again, so the box is genuinely operable rather than a
    // one-way latch that happens to have been set.
    await user.keyboard("[Space]");
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
    expect(submit.hasAttribute("disabled")).toBe(true);
  });

  it("the sentence is the hit target, not just the box", () => {
    renderCore({ detail: ACK_DETAIL });
    const checkbox = ackCheckbox();
    // Clicking the LABEL toggles the control, which is what a `<label
    // htmlFor>` bound to the checkbox's own id buys — a bigger target and an
    // accessible name a screen reader reads out with the control.
    fireEvent.click(
      screen.getByText(/copies a tester's content into a durable test case/i),
    );
    expect(checkbox.getAttribute("data-state")).toBe("checked");
  });

  it("sends the acknowledgement once it is ticked", async () => {
    importAction.mockResolvedValue({ suiteId: "s", testCaseId: "c" });
    renderCore({ detail: ACK_DETAIL });
    fireEvent.click(ackCheckbox());
    fireEvent.click(
      screen.getByRole("button", { name: "Save as test case" }),
    );
    await waitFor(() => expect(importAction).toHaveBeenCalled());
    expect(importAction.mock.calls[0][0]).toMatchObject({
      contentTransferAcknowledged: true,
    });
  });

  it("sends NOTHING when it was never asked for", async () => {
    importAction.mockResolvedValue({ suiteId: "s", testCaseId: "c" });
    renderCore();
    fireEvent.click(
      screen.getByRole("button", { name: "Save as test case" }),
    );
    await waitFor(() => expect(importAction).toHaveBeenCalled());
    expect(importAction.mock.calls[0][0]).not.toHaveProperty(
      "contentTransferAcknowledged",
    );
  });
});

/**
 * `convex/react`'s `useQuery` re-throws a rejected query DURING RENDER, which
 * is a crash, not a state: without a boundary it unmounts the tree the dialog
 * was opened from, past the "Import unavailable" alert built for exactly this.
 */
describe("ConvertSessionDialogCore — a suites query that rejects", () => {
  // React logs the caught error itself; the assertion is what renders. The
  // spy is restored in a hook rather than at the end of the test body: a
  // failing assertion throws past a trailing `mockRestore()`, and `setup.ts`'s
  // `vi.clearAllMocks()` clears calls without restoring spies — so the leak
  // would outlive the failure and silence real errors after it.
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    consoleError.mockRestore();
  });

  it("keeps the failure inside the dialog", () => {
    mocks.useQuery.mockImplementation(() => {
      throw new Error("[CONVEX Q(testSuites:getTestSuitesOverview)] rejected");
    });

    expect(() => renderCore()).not.toThrow();
    expect(screen.getByText("Import unavailable")).toBeTruthy();
    // The shell survives, so the dialog is still closable rather than gone.
    expect(screen.getByTestId("promote-error-close")).toBeTruthy();
  });

  it("closes from the fallback, rather than only looking closable", () => {
    // The claim above was asserted by existence alone: deleting the
    // fallback's own onClick left this suite green.
    mocks.useQuery.mockImplementation(() => {
      throw new Error("[CONVEX Q(testSuites:getTestSuitesOverview)] rejected");
    });
    const onOpenChange = vi.fn();
    render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={onOpenChange}
        onImported={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("promote-error-close"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not carry one session's failure into the next", () => {
    // `ErrorBoundary` holds `hasError` until it unmounts, so the boundary is
    // keyed on open + session. Replacing that key with a constant left every
    // other assertion in this file green while a single rejection greeted
    // every later session with "Import unavailable".
    mocks.useQuery.mockImplementation(() => {
      throw new Error("[CONVEX Q(testSuites:getTestSuitesOverview)] rejected");
    });
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    expect(screen.getByText("Import unavailable")).toBeTruthy();

    // The next session's query answers normally.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : [],
    );
    rerender(
      <ConvertSessionDialogCore
        open
        summary={{ ...SUMMARY, sessionId: "chat-session-id-2" }}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    expect(screen.queryByText("Import unavailable")).toBeNull();
    expect(screen.getByLabelText("Test case name")).toBeTruthy();
  });

  it("clears the failure on close, so reopening is not pre-broken", () => {
    // The other half of the same key, and the reason this file needed its
    // first `open={false}` render.
    mocks.useQuery.mockImplementation(() => {
      throw new Error("[CONVEX Q(testSuites:getTestSuitesOverview)] rejected");
    });
    const { rerender } = render(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    expect(screen.getByText("Import unavailable")).toBeTruthy();

    rerender(
      <ConvertSessionDialogCore
        open={false}
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : [],
    );
    rerender(
      <ConvertSessionDialogCore
        open
        summary={SUMMARY}
        detail={READY_DETAIL}
        isAuthenticated
        onOpenChange={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    expect(screen.queryByText("Import unavailable")).toBeNull();
    expect(screen.getByLabelText("Test case name")).toBeTruthy();
  });
});

/**
 * Carried through the #4778 merge. That PR replaced this dialog's
 * `entry.suite.source !== "sdk"` filter with `isCiOwnedSuite`, which is the
 * broader predicate — `declaredSuiteId` counts too — and landed its coverage
 * in the pre-BB-163 UI. The rebase had to bring both halves across, because
 * resolving toward this branch alone would have dropped the filter AND the
 * tests that notice it is gone: CI-owned suites back in the destination
 * picker, and a `CI_OWNED_SUITE_READ_ONLY` from the backend after the click.
 */
describe("ConvertSessionDialogCore — a suite CI owns", () => {
  // The suite already carries the session's server, so `missingServers` is
  // empty and the only thing left to decide submit is the lock.
  const APP_SUITE = suiteEntry({
    _id: "suite-app",
    name: "Checkout",
    source: "ui",
    environment: { servers: ["Excalidraw"] },
    hostAttachments: [hostAttachment("Claude")],
  });
  const SECOND_SUITE = suiteEntry({
    _id: "suite-second",
    name: "Billing evals",
    source: "ui",
    environment: { servers: ["Excalidraw"] },
    hostAttachments: [hostAttachment("Cursor")],
  });

  function submitButton() {
    return screen.getByRole("button", { name: "Save as test case" });
  }

  it("keeps it out of the destination picker", () => {
    // Nothing to pick means nothing to pick INTO: the platform refuses a case
    // write to a CI-owned suite, so offering it is offering a 409. Filtered
    // to empty, this is the project-with-no-suites branch — no radio group,
    // and the new-suite fields directly.
    mocks.useQuery.mockReturnValue([
      { ...APP_SUITE, suite: { ...APP_SUITE.suite, source: "sdk" } },
    ]);
    renderCore();

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByText("Checkout")).toBeNull();
    expect(screen.getByLabelText("Suite name")).toBeTruthy();
  });

  it("is filtered on `declaredSuiteId` too, not only on `source`", () => {
    // The half `source !== "sdk"` missed. A suite whose id an author
    // committed to a versioned file is CI-owned however it was created, and
    // its sync hard-deletes cases the file does not name — so a case promoted
    // into it disappears at the next CI run.
    mocks.useQuery.mockReturnValue([
      suiteEntry({
        _id: "suite-declared",
        name: "Checkout",
        source: "ui",
        declaredSuiteId: "checkout-suite",
        environment: { servers: ["Excalidraw"] },
      }),
    ]);
    renderCore();

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByLabelText("Suite name")).toBeTruthy();
  });

  it("cannot be submitted when a selected suite BECOMES CI-owned", async () => {
    // Two suites, so the existing branch stays reachable when the selected
    // one drops out — with a single suite the list empties and
    // `effectiveDestinationMode` legitimately falls back to New suite.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip" ? undefined : [APP_SUITE, SECOND_SUITE],
    );
    const props = {
      open: true,
      summary: SUMMARY,
      detail: READY_DETAIL,
      isAuthenticated: true,
      onOpenChange: vi.fn(),
      onImported: vi.fn(),
    };
    const { rerender } = render(<ConvertSessionDialogCore {...props} />);
    await waitFor(() =>
      expect(submitButton().hasAttribute("disabled")).toBe(false),
    );

    // The suite is re-reported as SDK-owned — a CI run landed while the
    // dialog sat open. The filter drops it from the picker, but
    // `selectedSuiteId` still names it, and submitting sent a write the
    // backend refuses.
    mocks.useQuery.mockImplementation((_ref: unknown, args: unknown) =>
      args === "skip"
        ? undefined
        : [
            { ...APP_SUITE, suite: { ...APP_SUITE.suite, source: "sdk" } },
            SECOND_SUITE,
          ],
    );
    rerender(<ConvertSessionDialogCore {...props} />);

    // Still a choice to make, so this is the selected entry going missing
    // rather than the branch disappearing.
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.queryByTestId("promote-existing-suite-summary")).toBeNull();
    await waitFor(() =>
      expect(submitButton().hasAttribute("disabled")).toBe(true),
    );
    expect(importAction).not.toHaveBeenCalled();
  });
});
