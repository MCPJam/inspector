import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
/**
 * BB-172: a 429 on the user's OWN provider key, surfaced per session.
 *
 * Two failures look identical here and need opposite advice. MCPJam's account
 * limit is lifted by credit or BYOK; a provider throttling the user's own key
 * is lifted by waiting or switching model, and no MCPJam purchase touches it.
 * Only the second gets this card — offering a billing CTA for the first would
 * be a false promise, which is the whole reason the ticket rejects a modal.
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JourneyRun } from "@/lib/swarm-api";
import {
  SPONSORSHIP_REJECTED_MESSAGE,
  SPONSORSHIP_UNCONFIRMED_MESSAGE,
} from "@/shared/swarm-sponsorship";
const appNavigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/app-navigation", () => ({ useAppNavigate: () => appNavigate }));
const copyToClipboard = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));

const streamState = {
  sessions: {} as Record<string, unknown>,
  cellStatus: {} as Record<string, string>,
  runComplete: true,
  connected: false,
  error: null as string | null,
};

const streamHook = vi.hoisted(() => vi.fn());

vi.mock("@/components/swarms/use-journey-run-stream", () => ({
  useJourneyRunStream: (...args: unknown[]) => {
    streamHook(...args);
    return streamState;
  },
  liveSessionTrace: () => null,
  swarmCellKey: (targetKey: string, sessionIndex: number) =>
    `${targetKey}:${sessionIndex}`,
}));

vi.mock("@/components/swarms/use-persisted-session-trace", () => ({
  usePersistedSessionTrace: () => ({
    trace: null,
    loading: false,
    error: null,
    pluginVersions: [],
  }),
}));

vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: () => <div data-testid="trace-viewer-stub" />,
}));

vi.mock("@/components/evals/trace-view-mode-tabs", () => ({
  TraceViewModeTabs: () => null,
}));

const attempt = {
  hostId: "host-1",
  targetId: "environment:env-1",
  sessionIdx: 0,
  chatSessionId: "",
  status: "rate_limited" as const,
  errorCode: null as string | null,
  errorMessage: null as string | null,
};

const sessionRow = {
  id: "s-1",
  chatSessionId: "",
  projectId: "proj-1",
  hostId: "host-1",
  journeyRunId: "run-1",
  status: "rate_limited",
  modelId: "anthropic/claude-opus-5",
  startedAt: 1,
};

const HOST_ENV_1 = {
  hostId: "host-1",
  hostName: "MCPJam",
  targetId: "environment:env-1",
  environmentRef: { environmentId: "env-1", name: "Prod-like", revision: 1 },
};

const SUMMARY_ENV_1 = {
  hostId: "host-1",
  targetId: "environment:env-1",
  total: 1,
  succeeded: 0,
  failed: 0,
  rateLimited: 1,
};

/** Mutable so a test can describe more than one target on the same host. */
let attempts: Record<string, unknown>[] = [attempt];
let sessionRows: Record<string, unknown>[] = [sessionRow];
let snapshotHosts: Record<string, unknown>[] = [HOST_ENV_1];
let hostSummaries: Record<string, unknown>[] = [SUMMARY_ENV_1];

const runFixture = {
  _id: "run-1",
  status: "completed",
  summary: { total: 1, succeeded: 0, failed: 0, rateLimited: 1 },
  get hostSummaries() {
    return hostSummaries;
  },
  snapshot: {
    sessionsPerTarget: 1,
    maxTurns: 6,
    get hosts() {
      return snapshotHosts;
    },
  },
  get attempts() {
    return attempts;
  },
  createdAt: 1,
} as unknown as JourneyRun;

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: () => vi.fn(),
  useQuery: (name: string) => {
    switch (name) {
      case "journeyRuns:getJourneyRun":
        return runFixture;
      case "hosts:listHosts":
        return [{ hostId: "host-1", name: "MCPJam" }];
      default:
        return undefined;
    }
  },
  usePaginatedQuery: () => ({
    results: sessionRows,
    status: "Exhausted",
    loadMore: vi.fn(),
    isLoading: false,
  }),
}));

import { NewSwarmRunningStep } from "../new-swarm-running-step";
import { swarmAttemptChatSessionId } from "@/lib/swarm-api";

const CHAT_SESSION_ID = swarmAttemptChatSessionId(
  "run-1",
  { hostId: "host-1", environmentId: "env-1" },
  0,
);

const ENV_1 = {
  environmentId: "env-1",
  projectId: "proj-1",
  name: "Prod-like",
  hostId: "host-1",
  revision: 1,
};

const ENV_2 = {
  environmentId: "env-2",
  projectId: "proj-1",
  name: "Staging",
  hostId: "host-1",
  revision: 1,
};

function renderStep(...args: Parameters<typeof stepElement>) {
  return render(stepElement(...args));
}

function stepElement(
  columns: Array<{ key: string; label: string }> = [
    { key: "environment:env-1", label: "Prod-like" },
  ],
  environments: Array<typeof ENV_1> = [ENV_1],
  props: { launchNotice?: string | null } = {},
) {
  return (
    <div className="h-[40rem]">
      <NewSwarmRunningStep
        organizationId="org-1"
        projectId="proj-1"
        runs={[
          {
            runId: "run-1",
            journeyId: "j-1",
            personaId: "p-1",
            personaName: "Async Documentation Writer",
            personaRole: "Writer",
            label: "run",
          },
        ]}
        fallbackColumns={columns}
        environments={environments}
        onLeave={vi.fn()}
        onOpenSession={vi.fn()}
        {...props}
      />
    </div>
  );
}

const TWO_ENV_COLUMNS = [
  { key: "environment:env-1", label: "Prod-like" },
  { key: "environment:env-2", label: "Staging" },
];

const HOST_ENV_2 = {
  hostId: "host-1",
  hostName: "MCPJam",
  targetId: "environment:env-2",
  environmentRef: { environmentId: "env-2", name: "Staging", revision: 1 },
};

async function openTheSession() {
  const chips = await screen.findAllByTestId("new-swarm-running-session");
  fireEvent.click(chips[0]!);
  await waitFor(() => {
    expect(screen.getByTestId("swarm-live-pane")).toBeInTheDocument();
  });
}

// The dialog store outlives a test: a failed assertion must not leave its auth
// status, its notified keys or an open dialog for the next one to inherit.
const resetLimitDialogStore = () =>
  useMCPJamLimitDialogStore.setState(
    useMCPJamLimitDialogStore.getInitialState(),
  );
beforeEach(resetLimitDialogStore);
afterEach(resetLimitDialogStore);

describe("NewSwarmRunningStep — provider rate-limit card", () => {
  it("targets the swarm organization when a run watched live opens recovery", () => {
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    runFixture.status = "running";
    const view = renderStep();

    runFixture.status = "completed";
    attempt.errorCode = "user_rate_limit";
    attempt.errorMessage = "Credits exhausted";
    view.rerender(stepElement());

    expect(useMCPJamLimitDialogStore.getState()).toMatchObject({
      isOpen: true,
      intent: "topup",
      organizationId: "org-1",
      outOfCreditsOrganizationId: "org-1",
      surface: "swarm",
    });
  });

  it("hands a stored attempt's recovery to the limit dialog", () => {
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    runFixture.status = "running";
    const view = renderStep();
    const recovery = {
      version: 1 as const,
      reason: "invoiced_org",
      action: "contact_support" as const,
      actor: "support" as const,
    };

    runFixture.status = "completed";
    attempts = [
      {
        ...attempt,
        errorCode: "user_rate_limit",
        errorMessage: "Credits exhausted",
        recovery,
      },
    ];
    view.rerender(stepElement());

    expect(useMCPJamLimitDialogStore.getState()).toMatchObject({
      isOpen: true,
      recovery,
    });
  });

  it("reopens the dismissed limit dialog with the stopped session's recovery", async () => {
    const recovery = {
      version: 1 as const,
      reason: "allowance_exhausted",
      action: "upgrade_plan" as const,
      actor: "owner_or_admin" as const,
      plan: "pro",
      url: "https://app.mcpjam.com/organizations/org-1/plans",
    };
    attempts = [
      {
        ...attempt,
        errorCode: "user_rate_limit",
        errorMessage: "Daily MCPJam model limit reached.",
        recovery,
      },
    ];
    const store = useMCPJamLimitDialogStore;
    store.getState().setAuthStatus("signedIn");
    store.getState().notifyLimitHit({ organizationId: "org-1", recovery });
    store.getState().dismiss();
    renderStep();

    fireEvent.click(
      await screen.findByRole("button", { name: "View credit options" }),
    );
    expect(store.getState()).toMatchObject({ isOpen: true, recovery });
  });

  it("hands the live stream the swarm's organization along with the run's wave", () => {
    // The stream raises its own limit notices; without the organization the
    // wave they speak for would belong to nobody.
    streamHook.mockClear();
    (runFixture as { swarmRunGroupId?: string }).swarmRunGroupId = "wave-1";
    try {
      renderStep();
    } finally {
      delete (runFixture as { swarmRunGroupId?: string }).swarmRunGroupId;
    }

    expect(streamHook).toHaveBeenCalledWith(
      "run-1",
      expect.any(Boolean),
      "wave-1",
      "org-1",
    );
  });

  it("does not open recovery for a run that had already settled when shown", () => {
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    attempt.errorCode = "user_rate_limit";
    attempt.errorMessage = "Credits exhausted";

    renderStep();

    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  beforeEach(() => {
    attempts = [attempt];
    sessionRows = [sessionRow];
    snapshotHosts = [HOST_ENV_1];
    hostSummaries = [SUMMARY_ENV_1];
    attempt.chatSessionId = CHAT_SESSION_ID;
    sessionRow.chatSessionId = CHAT_SESSION_ID;
    sessionRow.modelId = "anthropic/claude-opus-5";
    attempt.status = "rate_limited";
    attempt.errorCode = null;
    attempt.errorMessage = null;
    runFixture.status = "completed";
    runFixture.summary = { total: 1, succeeded: 0, failed: 0, rateLimited: 1 };
    streamState.cellStatus = { "environment:env-1:0": "rate_limited" };
    streamState.sessions = {
      [CHAT_SESSION_ID]: {
        envelope: {
          runId: "run-1",
          hostId: "host-1",
          targetId: "environment:env-1",
          chatSessionId: CHAT_SESSION_ID,
          sessionIndex: 0,
        },
        attemptStatus: "rate_limited",
        errorMessage: "429 Too Many Requests",
        notices: [],
        stream: {},
      },
    };
  });

  it("names the provider from the session's model, using the ticket's copy", async () => {
    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-rate-limit");
    expect(card).toHaveTextContent("Your provider hit its limit");
    expect(card).toHaveTextContent(
      "Anthropic rate-limited this key. Retry again later or switch models.",
    );
  });

  it("keeps the queue diagnostic in details when a connection check times out", async () => {
    attempt.status = "failed";
    attempt.errorCode = "mcp_queue_wait_exhausted";
    attempt.errorMessage =
      "Version negotiation probe failed: The request was not sent because the MCP server wait exceeded the request budget.";
    sessionRows = [{ ...sessionRow, status: "failed", messageCount: 0 }];
    runFixture.summary = { total: 1, succeeded: 0, failed: 1, rateLimited: 0 };
    streamState.cellStatus = { "environment:env-1:0": "failed" };
    streamState.sessions = {};
    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-failure");
    expect(card).toHaveTextContent("This conversation couldn’t start");
    expect(card).toHaveTextContent("The connection check timed out");
    expect(card).toHaveTextContent("Run fewer goals at once");
    expect(card).not.toHaveTextContent("request budget");
    fireEvent.click(within(card).getByRole("button", { name: "Show details" }));
    expect(card).toHaveTextContent("request budget");
  });

  it("shows the MCP App reload summary and keeps the stack in Details", async () => {
    const stack =
      "page.evaluate: Error: View replaced; list view tools again at request (<anonymous>:49139:31) at Object.list (<anonymous>:49146:36)";
    attempt.status = "failed";
    attempt.errorCode = "session_failed";
    attempt.errorMessage = `${stack} Authorization: Bearer test-diagnostic-token`;
    runFixture.summary = { total: 1, succeeded: 0, failed: 1, rateLimited: 0 };
    streamState.cellStatus = { "environment:env-1:0": "failed" };
    streamState.sessions = {};
    renderStep();
    await openTheSession();

    const summary =
      "The MCP App reloaded while the session was using it. Try running the session again.";
    const banner = screen.getByTestId("new-swarm-running-failure");
    expect(banner).toHaveTextContent(summary);
    expect(banner).not.toHaveTextContent("page.evaluate");

    const card = await screen.findByTestId("swarm-live-pane-failure");
    expect(within(card).getByText("MCP App reloaded mid-session")).toHaveClass(
      "font-bold",
    );
    expect(card).toHaveTextContent(summary);
    expect(card).not.toHaveTextContent(stack);

    fireEvent.click(within(card).getByRole("button", { name: "Copy" }));
    await within(card).findByRole("button", { name: "Copied" });
    const copied = copyToClipboard.mock.lastCall?.[0];
    expect(copied).toContain(stack);
    expect(copied).toContain("session_failed");
    expect(copied).not.toContain("test-diagnostic-token");

    fireEvent.click(within(card).getByRole("button", { name: "Show details" }));
    expect(card).toHaveTextContent(
      "The session tried to use tools from the MCP App before it reloaded.",
    );
    expect(card).toHaveTextContent(stack);
    expect(card).toHaveTextContent("session_failed");
    expect(card).not.toHaveTextContent("test-diagnostic-token");
    expect(card).not.toHaveTextContent("Unhandled error path");
  });

  it("shows the generic session failure heading and retry guidance", async () => {
    attempt.status = "failed";
    attempt.errorCode = "session_failed";
    attempt.errorMessage = "Runner stopped.";
    runFixture.summary = { total: 1, succeeded: 0, failed: 1, rateLimited: 0 };
    streamState.cellStatus = { "environment:env-1:0": "failed" };
    streamState.sessions = {};
    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-failure");
    expect(
      within(card).getByText("Couldn't complete the session"),
    ).toHaveAttribute("data-slot", "alert-title");
    expect(card).toHaveTextContent("Try running the session again.");
    expect(card).not.toHaveTextContent("Runner stopped.");
  });

  it("stays generic when the model id does not name a provider", async () => {
    // A bare id is how Ollama BYOK models are stored, so the classifier
    // defaults there. Printing "Ollama" would blame the wrong vendor.
    sessionRow.modelId = "some-internal-model";
    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-rate-limit");
    expect(card).toHaveTextContent("Your provider rate-limited this key.");
    expect(card).not.toHaveTextContent(/ollama/i);
  });

  it("does NOT show the provider card for MCPJam's own account limit", async () => {
    // Same amber cell, opposite advice — this one IS lifted by credit or BYOK,
    // so the provider copy would send the user to the wrong place. The attempt
    // row carries the denial, which is what both surfaces have to read: the
    // live stream text alone leaves the run banner naming a provider.
    const accountLimit =
      "Daily credit limit reached. (user_rate_limit, HTTP 429)";
    attempt.errorMessage = accountLimit;
    attempt.errorCode = "user_rate_limit";
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = accountLimit;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "Daily credit limit reached.",
    );
  });

  it("does NOT name a provider for MCPJam's daily limit stored under the generic code", async () => {
    // The row a real Haiku swarm wrote before the runner kept the denial code:
    // the humanized sentence under a bare `rate_limited`. The banner read that
    // as the user's key and printed "Anthropic rate-limited this key."
    const sentence =
      "Daily MCPJam model limit reached. Use BYOK or try again tomorrow. Try again in 621 minutes.";
    attempt.errorCode = "rate_limited";
    attempt.errorMessage = sentence;
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = sentence;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
  });

  it("does NOT name a provider for a busy reservation", async () => {
    // A busy reservation is MCPJam's own wait: the model was never called, so no
    // provider throttled anything, and neither a purchase nor another model
    // helps. The sessions it stops are stored `rate_limited` under its own code.
    const busy =
      "MCPJam could not reserve spending capacity because this organization has many model calls starting at once. The model was not called for this request. Please retry.";
    attempt.errorCode = "spending_reservation_busy";
    attempt.errorMessage = busy;
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = busy;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "temporarily busy",
    );
  });

  it("does NOT name a provider for a busy reservation known only by its sentence", async () => {
    // The terminal event can reach the browser before the attempt row does, or
    // the report can fail: the live message is then all there is, and the
    // humanizer has already dropped the code from it. Rows stored before the
    // runner kept the busy code carry the same sentence under the generic one.
    const humanized =
      "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.";
    attempt.errorCode = "rate_limited";
    attempt.errorMessage = humanized;
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = humanized;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "temporarily busy",
    );
  });

  it("does NOT name a provider while only the live stream has said a session was busy", async () => {
    // No attempt row has landed yet: its status is still the lifecycle's, and it
    // carries no code or message of its own.
    attempt.errorCode = null;
    attempt.errorMessage = null;
    const humanized =
      "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.";
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = humanized;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "temporarily busy",
    );
  });

  it("does NOT name a provider for the generic busy wording the live stream carries", async () => {
    // What a backend that has not been redeployed wrote for the same refusal,
    // after the runner's humanizer dropped the code from it.
    attempt.errorCode = null;
    attempt.errorMessage = null;
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string }
    ).errorMessage = "MCPJam is temporarily busy. Please retry.";
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("swarm-live-pane")).toHaveTextContent(
      "temporarily busy",
    );
  });

  it("reads a busy reservation by the code the live event carries, whatever its wording", async () => {
    // The terminal event now brings the code the attempt is stored under, so
    // the pane does not have to recognise a sentence while the row is still on
    // its way.
    attempt.errorCode = null;
    attempt.errorMessage = null;
    const live = streamState.sessions[CHAT_SESSION_ID] as {
      errorMessage: string;
      errorCode?: string;
    };
    live.errorMessage = "Too many requests. Retry in a moment.";
    live.errorCode = "spending_reservation_busy";
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    // The failure card reads the same code: MCPJam's own busy sentence, not the
    // raw wording the event happened to carry.
    const card = screen.getByTestId("swarm-live-pane-failure");
    expect(card).toHaveTextContent(
      "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.",
    );
    expect(card).not.toHaveTextContent("rate-limited this key");
    expect(card).not.toHaveTextContent("Raise the rate limit");
    expect(card).not.toHaveTextContent("Out of MCPJam credits");
  });

  it("still names the provider when the live event's code is the generic one", async () => {
    attempt.errorCode = null;
    attempt.errorMessage = null;
    const live = streamState.sessions[CHAT_SESSION_ID] as {
      errorMessage: string;
      errorCode?: string;
    };
    live.errorMessage = "429 Too Many Requests";
    live.errorCode = "rate_limited";
    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-rate-limit");
    expect(card).toHaveTextContent("Your provider hit its limit");
  });

  it("explains an account limit above the table when other sessions succeeded", async () => {
    // With a success in the wave the run banner stays silent, so without this
    // the stopped sessions would be amber chips with no reason given.
    attempt.errorCode = "user_rate_limit";
    attempt.errorMessage =
      "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.";
    runFixture.summary = { total: 2, succeeded: 1, failed: 0, rateLimited: 1 };
    renderStep();

    const banner = await screen.findByTestId("new-swarm-running-account-limit");
    expect(banner).toHaveTextContent("Out of MCPJam credits");
    expect(banner).toHaveTextContent("1 of 2 sessions finished and were saved");
    expect(banner).not.toHaveTextContent("Use BYOK");
    expect(banner).not.toHaveTextContent("View credit options");
    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
  });

  // What the runner stores for a `holds_committed` refusal once its wait
  // budget runs out: the backend's sentence under the generic code, with the
  // refusal reason gone. The wallet was never empty.
  const HELD_ROW =
    "MCPJam model limit reached for the moment: 2 in-flight request(s) hold the remaining credits and release them as they finish. Retry in a few seconds.";

  it("words a hold as a wait, not as a usage limit or an empty wallet, and opens no dialog", async () => {
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    attempt.errorCode = "user_rate_limit";
    attempt.errorMessage = HELD_ROW;
    renderStep();

    // The session card says "Credits temporarily held"; the run banner agrees.
    const banner = await screen.findByTestId("new-swarm-running-held-credits");
    expect(banner).toHaveTextContent("Credits temporarily held");
    expect(banner).toHaveTextContent("1 session stopped");
    expect(banner).not.toHaveTextContent(
      /usage limit|enough credits to complete|Out of MCPJam credits|credit options/i,
    );
    // It owns its cause: no account-limit callout, no grouped failure banner.
    expect(
      screen.queryByTestId("new-swarm-running-account-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "View credit options" }),
    ).not.toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("keeps a hold out of the account-limit callout when a real exhaustion shares the run", async () => {
    const otherChatSessionId = swarmAttemptChatSessionId(
      "run-1",
      { hostId: "host-1", environmentId: "env-2" },
      0,
    );
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      SUMMARY_ENV_1,
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    runFixture.summary = { total: 2, succeeded: 0, failed: 0, rateLimited: 2 };
    attempts = [
      {
        ...attempt,
        chatSessionId: CHAT_SESSION_ID,
        errorCode: "user_rate_limit",
        errorMessage: HELD_ROW,
      },
      {
        ...attempt,
        chatSessionId: otherChatSessionId,
        targetId: "environment:env-2",
        errorCode: "user_rate_limit",
        errorMessage:
          "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      },
    ];
    sessionRows = [
      { ...sessionRow },
      { ...sessionRow, id: "s-2", chatSessionId: otherChatSessionId },
    ];

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);

    // Each cause gets its own line, and the held session is counted once.
    const held = await screen.findByTestId("new-swarm-running-held-credits");
    const limit = await screen.findByTestId("new-swarm-running-account-limit");
    expect(held).toHaveTextContent("1 session stopped");
    expect(limit).toHaveTextContent("Out of MCPJam credits");
    expect(limit).toHaveTextContent("The other 1 stopped");
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
  });

  // A run's attempts share its id. One target refused on a shortfall and a later
  // one on an empty wallet: the second has to reach the store, or the dialog
  // keeps saying credits remain and the models stay unlocked.
  it("hears an empty wallet from a later attempt after an earlier attempt's shortfall", () => {
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    const otherChatSessionId = swarmAttemptChatSessionId(
      "run-1",
      { hostId: "host-1", environmentId: "env-2" },
      0,
    );
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      SUMMARY_ENV_1,
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    runFixture.status = "running";
    runFixture.summary = { total: 2, succeeded: 0, failed: 0, rateLimited: 2 };
    attempts = [
      {
        ...attempt,
        chatSessionId: CHAT_SESSION_ID,
        errorCode: "user_rate_limit",
        errorMessage:
          'Backend stream error: 429 {"code":"user_rate_limit","limitKind":"total","refusalReason":"insufficient_for_request","creditsRemaining":23,"creditsRequired":30,"error":"This request needs about 30 MCPJam credits; your organization has 23 left today."}',
      },
      {
        ...attempt,
        chatSessionId: otherChatSessionId,
        targetId: "environment:env-2",
        errorCode: "user_rate_limit",
        errorMessage:
          "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      },
    ];
    sessionRows = [
      { ...sessionRow },
      { ...sessionRow, id: "s-2", chatSessionId: otherChatSessionId },
    ];

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);

    expect(useMCPJamLimitDialogStore.getState()).toMatchObject({
      isOpen: true,
      shortfall: null,
      outOfCreditsHit: true,
    });
  });

  it("counts several held sessions and reads a hold stored under its structured reason", async () => {
    const otherChatSessionId = swarmAttemptChatSessionId(
      "run-1",
      { hostId: "host-1", environmentId: "env-2" },
      0,
    );
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      SUMMARY_ENV_1,
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    runFixture.summary = { total: 2, succeeded: 0, failed: 0, rateLimited: 2 };
    attempts = [
      {
        ...attempt,
        chatSessionId: CHAT_SESSION_ID,
        errorCode: "user_rate_limit",
        errorMessage: HELD_ROW,
      },
      {
        ...attempt,
        chatSessionId: otherChatSessionId,
        targetId: "environment:env-2",
        errorCode: "user_rate_limit",
        errorMessage:
          'Backend stream error: 429 {"code":"user_rate_limit","refusalReason":"holds_committed","error":"Try again shortly."}',
      },
    ];
    sessionRows = [
      { ...sessionRow },
      { ...sessionRow, id: "s-2", chatSessionId: otherChatSessionId },
    ];

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);

    const held = await screen.findByTestId("new-swarm-running-held-credits");
    expect(held).toHaveTextContent("2 sessions stopped");
    expect(
      screen.queryByTestId("new-swarm-running-account-limit"),
    ).not.toBeInTheDocument();
  });

  it("shows the credit callout for an all-limited run", async () => {
    attempt.errorCode = "user_rate_limit";
    attempt.errorMessage =
      "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.";
    renderStep();

    const failure = await screen.findByTestId(
      "new-swarm-running-account-limit",
    );
    expect(failure).toHaveTextContent("Out of MCPJam credits");
    expect(failure).toHaveTextContent("0 of 1 sessions finished and were saved");
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
  });

  it("does NOT show the provider card for a spend cap stored as a bare code", async () => {
    // What the whole-run finalize actually writes: `spend_cap_exceeded` and no
    // message at all. `humanizeSwarmAttemptError` carries a code through only
    // for the codes it words itself, so reading the code back off its result
    // leaves both surfaces blaming the user's provider for MCPJam's own cap.
    attempt.errorCode = "spend_cap_exceeded";
    attempt.errorMessage = null;
    (
      streamState.sessions[CHAT_SESSION_ID] as { errorMessage: string | null }
    ).errorMessage = null;
    renderStep();
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
  });

  it("points at the limited sessions from above the table, without a click", async () => {
    // Three of twelve sessions can 429 while the swarm keeps working. Nobody
    // finds that by clicking every amber chip.
    renderStep();

    const summary = await screen.findByTestId("new-swarm-running-rate-limit");
    expect(summary).toHaveTextContent("Anthropic rate-limited this key.");
    expect(summary).toHaveTextContent("1 attempt stopped.");
    expect(summary.className).toContain("warning");
  });

  it("says nothing when no session was rate-limited", async () => {
    attempt.status = "succeeded" as never;
    streamState.cellStatus = { "environment:env-1:0": "succeeded" };
    renderStep();

    await screen.findAllByTestId("new-swarm-running-session");
    expect(
      screen.queryByTestId("new-swarm-running-rate-limit"),
    ).not.toBeInTheDocument();
  });
  it("names the throttled target's provider, not another one on the same host", async () => {
    // Two environments can share a host and pin different models — the column
    // labels are "#n"-suffixed precisely because that collides. Matching an
    // attempt to a session by hostId alone can therefore name a provider that
    // throttled nothing.
    const otherChatSessionId = swarmAttemptChatSessionId(
      "run-1",
      { hostId: "host-1", environmentId: "env-2" },
      0,
    );
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      { ...SUMMARY_ENV_1, succeeded: 1, rateLimited: 0 },
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    attempts = [
      { ...attempt, chatSessionId: CHAT_SESSION_ID, status: "succeeded" },
      {
        ...attempt,
        chatSessionId: otherChatSessionId,
        targetId: "environment:env-2",
        status: "rate_limited",
      },
    ];
    sessionRows = [
      { ...sessionRow, modelId: "anthropic/claude-opus-5" },
      {
        ...sessionRow,
        id: "s-2",
        chatSessionId: otherChatSessionId,
        modelId: "openai/gpt-5",
      },
    ];

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);

    const summary = await screen.findByTestId("new-swarm-running-rate-limit");
    expect(summary).toHaveTextContent("OpenAI rate-limited this key.");
    expect(summary).not.toHaveTextContent(/Anthropic/);
  });

  it("names no provider when two of them throttled the same run", async () => {
    // One label for two providers blames whichever attempt was read first. The
    // count still has to be right — both sessions did stop.
    const otherChatSessionId = swarmAttemptChatSessionId(
      "run-1",
      { hostId: "host-1", environmentId: "env-2" },
      0,
    );
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      SUMMARY_ENV_1,
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    attempts = [
      { ...attempt, chatSessionId: CHAT_SESSION_ID },
      {
        ...attempt,
        chatSessionId: otherChatSessionId,
        targetId: "environment:env-2",
      },
    ];
    sessionRows = [
      { ...sessionRow, modelId: "anthropic/claude-opus-5" },
      {
        ...sessionRow,
        id: "s-2",
        chatSessionId: otherChatSessionId,
        modelId: "openai/gpt-5",
      },
    ];

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);

    const summary = await screen.findByTestId("new-swarm-running-rate-limit");
    expect(summary).toHaveTextContent(
      "Your providers rate-limited these keys.",
    );
    expect(summary).toHaveTextContent("2 attempts stopped.");
    expect(summary).not.toHaveTextContent(/Anthropic|OpenAI/);
  });

  it("keeps an unclaimed attempt inside its own target", async () => {
    // An attempt that never claimed a chatSessionId falls back to its slot. Two
    // environments on one host share `(hostId, sessionIdx)`, so the slot has to
    // be keyed by target or this session reads the sibling's refusal.
    snapshotHosts = [HOST_ENV_1, HOST_ENV_2];
    hostSummaries = [
      { ...SUMMARY_ENV_1, succeeded: 1, rateLimited: 0 },
      { ...SUMMARY_ENV_1, targetId: "environment:env-2" },
    ];
    // The refused sibling comes FIRST: a join that reads `(hostId, sessionIdx)`
    // returns it for either target, so ordering is what exposes the bug.
    attempts = [
      { ...attempt, chatSessionId: "", targetId: "environment:env-2" },
      { ...attempt, chatSessionId: "", status: "succeeded" },
    ];
    streamState.cellStatus = {};
    streamState.sessions = {};

    renderStep(TWO_ENV_COLUMNS, [ENV_1, ENV_2]);
    await openTheSession();

    expect(
      screen.queryByTestId("swarm-live-pane-rate-limit"),
    ).not.toBeInTheDocument();
  });

  it("shows the card when only the attempt row knows the session was throttled", async () => {
    // The shape a real run produces: the chat-session lifecycle completes and
    // the live cell reports done, while the attempt row holds the refusal. The
    // pane has to read the same authority the table's chip does.
    sessionRow.status = "completed";
    streamState.cellStatus = { "environment:env-1:0": "succeeded" };
    streamState.sessions[CHAT_SESSION_ID].attemptStatus = "succeeded";
    streamState.sessions[CHAT_SESSION_ID].errorMessage =
      "Failed after 3 attempts. Last error: Too Many Requests";

    renderStep();
    await openTheSession();

    const card = await screen.findByTestId("swarm-live-pane-rate-limit");
    expect(card).toHaveTextContent("Your provider hit its limit");
    expect(card).toHaveTextContent("Anthropic rate-limited this key.");
  });
});

vi.mock("@/hooks/use-host-snapshot", () => ({
  useHostSnapshotForSession: () => ({
    status: "ready",
    snapshot: { hostStyle: "mcpjam" },
  }),
  useHostSnapshotForHost: () => ({
    status: "ready",
    snapshot: { hostStyle: "mcpjam" },
  }),
}));

it("shows cause counts and billing links for mixed server failures and exhausted credits", async () => {
  attempt.errorCode = "user_rate_limit";
  attempt.errorMessage = "Daily MCPJam model limit reached.";
  attempts = [
    {
      ...attempt,
      sessionIdx: 1,
      status: "failed",
      errorCode: "session_failed",
      errorMessage: "Server tool failed.",
    },
    attempt,
  ];
  runFixture.summary = { total: 2, succeeded: 0, failed: 1, rateLimited: 1 };
  renderStep();
  const banner = await screen.findByTestId("new-swarm-running-account-limit");
  expect(banner).toHaveTextContent("Out of MCPJam credits");
  expect(banner).toHaveTextContent("0 of 2 sessions finished and were saved");
  expect(
    screen.getByRole("button", { name: "Upgrade to Pro" }),
  ).toBeInTheDocument();
  expect(banner).not.toHaveTextContent("Use BYOK");
  expect(banner).not.toHaveTextContent("View credit options");
  // The banner states the non-limit cause with its count; the limit itself is
  // the callout's to state, so the banner does not repeat it.
  const failure = screen.getByTestId("new-swarm-running-failure");
  expect(failure).toHaveTextContent("1 session: Try running the session again.");
  expect(failure).not.toHaveTextContent("Daily MCPJam model limit");
});

it("does not offer a credit purchase for an organization spend budget", async () => {
  attempt.errorCode = "spend_budget_reached";
  attempt.errorMessage =
    "An owner or admin must raise the organization spend budget.";
  renderStep();
  const banner = await screen.findByTestId("new-swarm-running-account-limit");
  expect(banner).toHaveTextContent("raise the organization spend budget");
  expect(
    screen.queryByRole("button", { name: "View credit options" }),
  ).not.toBeInTheDocument();
});

// A launch that stopped partway explains itself once, in a toast, and the
// Running screen then shows only the runs that did launch. The explanation has
// to stay where the person is looking until they dismiss it.
describe("NewSwarmRunningStep — launch notice", () => {
  const NOTICE =
    "Launched 2 of 15 runs. Sponsored conversations changed, so the remaining runs did not start and none moved to org credits.";

  it("keeps a launch-time explanation on screen until it is dismissed", () => {
    renderStep(undefined, undefined, { launchNotice: NOTICE });

    const notice = screen.getByTestId("new-swarm-running-launch-notice");
    expect(notice).toHaveTextContent(NOTICE);
    fireEvent.click(within(notice).getByRole("button", { name: /dismiss/i }));
    expect(
      screen.queryByTestId("new-swarm-running-launch-notice"),
    ).not.toBeInTheDocument();
  });

  it("shows nothing when the launch had nothing to explain", () => {
    renderStep();
    expect(
      screen.queryByTestId("new-swarm-running-launch-notice"),
    ).not.toBeInTheDocument();
  });
});

describe("NewSwarmRunningStep — sponsored conversations the platform could not pay for", () => {
  const STOP_MESSAGE =
    "MCPJam's sponsored capacity was unavailable, so this conversation stopped before it finished. Evidence gathered so far is kept. You can run it again later.";

  beforeEach(() => {
    useMCPJamLimitDialogStore.setState(
      useMCPJamLimitDialogStore.getInitialState(),
    );
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    attempts = [attempt];
    sessionRows = [sessionRow];
    snapshotHosts = [HOST_ENV_1];
    hostSummaries = [{ ...SUMMARY_ENV_1, failed: 1, rateLimited: 0 }];
    attempt.chatSessionId = CHAT_SESSION_ID;
    sessionRow.chatSessionId = CHAT_SESSION_ID;
    attempt.status = "failed";
    attempt.errorCode = "platform_capacity";
    attempt.errorMessage = STOP_MESSAGE;
    runFixture.summary = { total: 1, succeeded: 0, failed: 1, rateLimited: 0 };
    streamState.cellStatus = { "environment:env-1:0": "failed" };
    streamState.sessions = {};
  });

  it("says the platform stopped them, offers no purchase, and never opens the customer limit dialog", () => {
    renderStep();

    const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
    expect(callout).toHaveTextContent("1 sponsored conversation stopped.");
    expect(callout).toHaveTextContent(
      /nothing was moved to your organization/i,
    );
    expect(callout).not.toHaveTextContent(
      /upgrade|top.?up|buy|free|guarantee/i,
    );
    expect(
      screen.queryByRole("button", { name: /credit options/i }),
    ).not.toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("keeps sponsored stops and held credits in separate callouts without a duplicate failure", () => {
    attempts = [
      attempt,
      {
        ...attempt,
        sessionIdx: 1,
        chatSessionId: "held-session",
        status: "rate_limited",
        errorCode: "user_rate_limit",
        errorMessage:
          "MCPJam model limit reached for the moment: 2 in-flight request(s) hold the remaining credits and release them as they finish.",
      },
    ];
    runFixture.summary = {
      total: 2,
      succeeded: 0,
      failed: 1,
      rateLimited: 1,
    };

    renderStep();

    expect(
      screen.getByTestId("new-swarm-running-sponsored-stop"),
    ).toHaveTextContent("1 sponsored conversation stopped.");
    expect(
      screen.getByTestId("new-swarm-running-held-credits"),
    ).toHaveTextContent("1 session stopped");
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /credit options/i }),
    ).not.toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  // The sentence names what stopped, so it has to agree with the count: "1
  // sponsored conversation stopped ... they ended ... run them again" was a
  // plural pronoun for one conversation.
  describe("agrees with how many conversations the capacity stopped", () => {
    const twoCapacityStops = () => {
      attempts = [
        attempt,
        { ...attempt, sessionIdx: 1, chatSessionId: "other" },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };
    };

    it("says it and it for one", () => {
      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent(/so it ended before finishing/i);
      expect(callout).toHaveTextContent(/Run it again later/i);
      expect(callout).not.toHaveTextContent(/they ended|run them/i);
    });

    it("says they and them for several", () => {
      twoCapacityStops();

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("2 sponsored conversations stopped.");
      expect(callout).toHaveTextContent(/so they ended before finishing/i);
      expect(callout).toHaveTextContent(/Run them again later/i);
    });

    it("counts only the capacity stops when a rejection shares the callout", () => {
      attempts = [
        attempt,
        {
          ...attempt,
          sessionIdx: 1,
          chatSessionId: "other",
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_REJECTED_MESSAGE,
        },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent(/so 1 of them ended before finishing/i);
      expect(callout).toHaveTextContent(/Run it again later/i);
    });
  });

  it("is not counted as an organization usage limit", () => {
    renderStep();

    expect(
      screen.queryByTestId("new-swarm-running-account-limit"),
    ).not.toBeInTheDocument();
    // Its own callout carries the story, so the failure banner does not repeat it.
    expect(
      screen.queryByTestId("new-swarm-running-failure"),
    ).not.toBeInTheDocument();
  });

  it("leaves an organization limit on another session to the account-limit callout", () => {
    attempts = [
      attempt,
      {
        ...attempt,
        sessionIdx: 1,
        chatSessionId: "other",
        status: "rate_limited",
        errorCode: "user_rate_limit",
        errorMessage: "Daily credit limit reached.",
      },
    ];
    runFixture.summary = { total: 2, succeeded: 0, failed: 1, rateLimited: 1 };

    renderStep();

    expect(
      screen.getByTestId("new-swarm-running-sponsored-stop"),
    ).toHaveTextContent("1 sponsored conversation stopped.");
    expect(
      screen.getByTestId("new-swarm-running-account-limit"),
    ).toBeInTheDocument();
  });

  // A rejection (token, model no longer included, membership) is not transient:
  // telling the person to run it again later is wrong, and the stored reason is
  // already the right sentence.
  describe("a rejection is not a capacity problem", () => {
    it("shows the stored reason and does not promise capacity will return", () => {
      attempt.errorCode = "swarm_sponsorship_rejected";
      attempt.errorMessage = SPONSORSHIP_REJECTED_MESSAGE;

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("1 sponsored conversation stopped.");
      expect(callout).toHaveTextContent(SPONSORSHIP_REJECTED_MESSAGE);
      expect(callout).not.toHaveTextContent(/capacity was unavailable/i);
      expect(callout).not.toHaveTextContent(/run them again later/i);
      expect(
        screen.queryByRole("button", { name: /credit options/i }),
      ).not.toBeInTheDocument();
    });

    it("does not say nothing was charged when the platform's confirmation was missing", () => {
      attempt.errorCode = "swarm_sponsorship_rejected";
      attempt.errorMessage = SPONSORSHIP_UNCONFIRMED_MESSAGE;

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent(/contact support/i);
      expect(callout).not.toHaveTextContent(
        /not charged|nothing was moved|nothing was charged/i,
      );
    });

    // Rejections in one run can have different causes: an explicit refusal never
    // reached a customer rail, while a claim that did not hold does not say. The
    // first one's sentence ("not charged") cannot speak for the other.
    it("shows every distinct reason, so one cause's 'not charged' is not said of another", () => {
      attempts = [
        {
          ...attempt,
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_REJECTED_MESSAGE,
        },
        {
          ...attempt,
          sessionIdx: 1,
          chatSessionId: "other",
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_UNCONFIRMED_MESSAGE,
        },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("2 sponsored conversations stopped.");
      expect(callout).toHaveTextContent(SPONSORSHIP_REJECTED_MESSAGE);
      expect(callout).toHaveTextContent(SPONSORSHIP_UNCONFIRMED_MESSAGE);
    });

    it("says a reason once however many conversations it stopped", () => {
      attempts = [
        {
          ...attempt,
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_REJECTED_MESSAGE,
        },
        {
          ...attempt,
          sessionIdx: 1,
          chatSessionId: "other",
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_REJECTED_MESSAGE,
        },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("2 sponsored conversations stopped.");
      expect(
        (callout.textContent ?? "").split(SPONSORSHIP_REJECTED_MESSAGE),
      ).toHaveLength(2);
    });

    it("agrees with the count when no reason was recorded", () => {
      attempt.errorCode = "swarm_sponsorship_rejected";
      attempt.errorMessage = null;

      const { unmount } = renderStep();
      let callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("1 sponsored conversation stopped.");
      expect(callout).toHaveTextContent(
        /could not confirm this conversation as sponsored, so it ended/i,
      );
      expect(callout).not.toHaveTextContent(/these conversations|they ended/i);
      unmount();

      attempts = [
        attempt,
        {
          ...attempt,
          sessionIdx: 1,
          chatSessionId: "other",
          errorMessage: null,
        },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };
      renderStep();
      callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("2 sponsored conversations stopped.");
      expect(callout).toHaveTextContent(
        /could not confirm these conversations as sponsored, so they ended/i,
      );
    });

    it("says each cause once when capacity and a rejection stopped different conversations", () => {
      attempts = [
        attempt,
        {
          ...attempt,
          sessionIdx: 1,
          chatSessionId: "other",
          status: "failed",
          errorCode: "swarm_sponsorship_rejected",
          errorMessage: SPONSORSHIP_REJECTED_MESSAGE,
        },
      ];
      runFixture.summary = {
        total: 2,
        succeeded: 0,
        failed: 2,
        rateLimited: 0,
      };

      renderStep();

      const callout = screen.getByTestId("new-swarm-running-sponsored-stop");
      expect(callout).toHaveTextContent("2 sponsored conversations stopped.");
      expect(callout).toHaveTextContent(/capacity was unavailable/i);
      expect(callout).toHaveTextContent(SPONSORSHIP_REJECTED_MESSAGE);
    });
  });
});
