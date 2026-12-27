import { webcrypto } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { taskGroupFailure, type MCPTasksCheckId } from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";

const mockRunProtocol = vi.fn();
const mockRunApps = vi.fn();
const mockRunTasks = vi.fn();
const mockStartOAuth = vi.fn();
const { runtimeConfig, getHostedOAuthLoginStatus } = vi.hoisted(() => ({
  runtimeConfig: { hosted: false },
  getHostedOAuthLoginStatus: vi.fn(),
}));

vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  get HOSTED_MODE() {
    return runtimeConfig.hosted;
  },
}));

vi.mock("@/lib/apis/web/oauth-connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apis/web/oauth-connections")>()),
  getHostedOAuthLoginStatus,
}));

const { startRun, finalizeRun, cancelRun, upsertReport } = vi.hoisted(() => ({
  upsertReport: vi.fn().mockResolvedValue(undefined),
  startRun: vi.fn().mockResolvedValue({ runId: "run_1" }),
  finalizeRun: vi.fn().mockResolvedValue({ runId: "run_1" }),
  cancelRun: vi.fn().mockResolvedValue({ cancelled: true }),
}));

vi.mock("@/lib/apis/conformance-connection-api", () => ({
  checkConformanceConnection: vi.fn(async () => ({
    status: "ready",
    protocolVersion: "2026-07-28",
  })),
}));

vi.mock("@/lib/apis/mcp-conformance-api", () => ({
  runProtocolConformance: (...args: unknown[]) => mockRunProtocol(...args),
  runAppsConformance: (...args: unknown[]) => mockRunApps(...args),
  runTasksConformance: (...args: unknown[]) => mockRunTasks(...args),
  startOAuthConformance: (...args: unknown[]) => mockStartOAuth(...args),
  submitOAuthConformanceCode: vi.fn(),
  completeOAuthConformance: vi.fn(),
}));

vi.mock("@/components/oauth/utils", () => ({
  deriveOAuthProfileFromServer: () => ({
    serverUrl: "https://test.com",
    clientId: "",
    clientSecret: "",
    scopes: "",
    customHeaders: [],
    protocolVersion: "2025-11-25",
    registrationStrategy: "cimd",
  }),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useMutation: (ref: unknown) => {
      // String names and typed references (makeFunctionReference) both arrive.
      const name =
        typeof ref === "string" ? ref : getFunctionName(ref as never);
      if (name === "conformanceRuns:startRun") return startRun;
      if (name === "conformanceRuns:finalizeRun") return finalizeRun;
      if (name === "conformanceRuns:cancelRun") return cancelRun;
      return vi.fn().mockResolvedValue(undefined);
    },
    useAction: () => upsertReport,
  };
});

// The share dialog reads Convex queries this file doesn't mock. What these
// tests check is the name Share hands the card.
vi.mock("../ConformanceRunActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ConformanceRunActions")>()),
  ConformanceRunShareButton: ({ serverName }: { serverName?: string }) => (
    <button type="button" data-server-name={serverName ?? ""}>
      Share
    </button>
  ),
}));

import { useConformanceRun } from "@/hooks/use-conformance-run";
import { PersistConformanceRun } from "../PersistConformanceRun";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";

function createHttpServer(): ServerWithName {
  return {
    name: "http-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    config: {
      url: "https://example.com/mcp",
      timeout: 30000,
    },
  };
}

function hang() {
  return new Promise(() => {});
}

function mockPassingSuites() {
  const base = {
    passed: true,
    outcome: "passed",
    serverUrl: "https://example.com/mcp",
    target: "https://example.com/mcp",
    summary: "ok",
    durationMs: 1,
    checks: [],
    categorySummary: {},
  };
  mockRunProtocol.mockResolvedValue({ success: true, result: base });
  mockRunApps.mockResolvedValue({
    success: true,
    result: {
      ...base,
      discovery: {
        toolCount: 0,
        uiToolCount: 0,
        listedResourceCount: 0,
        listedUiResourceCount: 0,
        checkedUiResourceCount: 0,
      },
    },
  });
  mockRunTasks.mockResolvedValue({
    success: true,
    result: {
      ...base,
      discovery: {
        protocolVersion: "2025-11-25",
        wire: "legacy",
        toolCount: 0,
        taskCapableToolCount: 0,
      },
    },
  });
  mockStartOAuth.mockResolvedValue({
    phase: "complete",
    result: {
      passed: true,
      outcome: "passed",
      protocolVersion: "2025-11-25",
      registrationStrategy: "cimd",
      serverUrl: "https://example.com/mcp",
      summary: "ok",
      durationMs: 1,
      steps: [],
    },
  });
}

describe("ConformanceTab persist", () => {
  afterEach(() => {vi.unstubAllGlobals();});
  beforeEach(() => {
    localStorage.clear();
    runtimeConfig.hosted = false;
    getHostedOAuthLoginStatus.mockReset();
    startRun.mockClear();
    upsertReport.mockClear();
    finalizeRun.mockClear();
    cancelRun.mockClear();
    mockRunProtocol.mockImplementation(hang);
    mockRunApps.mockImplementation(hang);
    mockRunTasks.mockImplementation(hang);
    mockStartOAuth.mockImplementation(hang);
  });

  it("attaches to the hosted receipt and leaves it active on unload and unmount", async () => {
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({ server }));
    const snapshot = {
      ...result.current,
      protocol: { ...result.current.protocol, status: "running" as const },
      isRunning: true, runVersion: 1,
    };
    const page = render(<PersistConformanceRun persist={{projectId:"p",serverId:"s"}}
      backgroundRunId="shared" server={server} snapshot={snapshot} />);
    await waitFor(()=>expect(upsertReport).toHaveBeenCalledWith({
      runId:"shared",suiteKind:"protocol",status:"running",
    }));
    window.dispatchEvent(new Event("beforeunload"));
    page.unmount();
    expect(startRun).not.toHaveBeenCalled();
    expect(cancelRun).not.toHaveBeenCalled();
    expect(finalizeRun).not.toHaveBeenCalled();
  });

  it("does not create a Convex run on mount or remount", async () => {
    const persist = { projectId: "proj_1", serverId: "srv_1" };
    const { unmount } = render(
      <ConformanceTab server={createHttpServer()} persist={persist} />,
    );

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: RUN_LABEL })[0],
      ).toBeInTheDocument(),
    );
    expect(startRun).not.toHaveBeenCalled();

    unmount();
    render(<ConformanceTab server={createHttpServer()} persist={persist} />);

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: RUN_LABEL })[0],
      ).toBeInTheDocument(),
    );
    expect(startRun).not.toHaveBeenCalled();
  });

  it("creates one Convex run when the operator starts checks", async () => {
    const user = userEvent.setup();
    render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );

    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
  });

  it("does not reuse a hosted Auto server status from before the run", async () => {
    runtimeConfig.hosted = true;
    getHostedOAuthLoginStatus.mockResolvedValue(false);
    mockPassingSuites();
    const user = userEvent.setup();
    render(
      <ConformanceTab
        server={{ ...createHttpServer(), authMethod: "auto", useOAuth: true }}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );

    expect(getHostedOAuthLoginStatus).not.toHaveBeenCalled();
    getHostedOAuthLoginStatus.mockResolvedValue(true);
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    await waitFor(() =>
      expect(getHostedOAuthLoginStatus).toHaveBeenCalledWith("proj_1", "srv_1"),
    );
    expect(screen.queryByRole("button", { name: "Run in CI/CD" })).toBeNull();
  });

  it("keeps a run open while an unfinished Tasks request can resume", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const user = userEvent.setup();
    const { unmount } = render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() => expect(localStorage.setItem).toHaveBeenCalledWith(expect.stringMatching(/^mcpjam:conformance:tasks:/), expect.any(String)));
    unmount();
    expect(cancelRun).not.toHaveBeenCalled();
    expect(finalizeRun).not.toHaveBeenCalled();
  });

  it("cancels a run the page leaves after Tasks finished but Apps is still running", async () => {
    mockPassingSuites();
    mockRunApps.mockImplementation(hang);
    const user = userEvent.setup();
    const { unmount } = render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() => expect(upsertReport).toHaveBeenCalledWith(expect.objectContaining({suiteKind:"tasks",status:"completed"})));

    unmount();

    expect(cancelRun).toHaveBeenCalledWith({ runId: "run_1" });
    expect(finalizeRun).not.toHaveBeenCalled();
  });

  it("cancels a run whose id arrives after the page left", async () => {
    const user = userEvent.setup();
    let resolveStart: (value: { runId: string }) => void = () => {};
    startRun.mockImplementationOnce(
      () => new Promise((resolve) => (resolveStart = resolve)),
    );
    const { unmount } = render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));

    unmount();
    expect(cancelRun).not.toHaveBeenCalled();
    resolveStart({ runId: "run_2" });

    await waitFor(() =>
      expect(cancelRun).toHaveBeenCalledWith({ runId: "run_2" }),
    );
  });

  it("cancels a run whose finalize fails after the page left", async () => {
    const user = userEvent.setup();
    mockPassingSuites();
    let rejectFinalize: (error: Error) => void = () => {};
    finalizeRun.mockImplementationOnce(
      () => new Promise((_, reject) => (rejectFinalize = reject)),
    );
    const { unmount } = render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() => expect(finalizeRun).toHaveBeenCalledTimes(1));

    unmount();
    expect(cancelRun).not.toHaveBeenCalled();
    rejectFinalize(new Error("finalize failed"));

    await waitFor(() =>
      expect(cancelRun).toHaveBeenCalledWith({ runId: "run_1" }),
    );
  });

  it("finalizes a finished run without a link to it, and does not cancel it on leave", async () => {
    const user = userEvent.setup();
    mockPassingSuites();
    const { unmount } = render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    await waitFor(() =>
      expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_1" }),
    );
    // The results are already on screen and the run is in History.
    expect(
      screen.queryByRole("button", { name: "View saved run" }),
    ).not.toBeInTheDocument();

    unmount();
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it.each([
    ["a saved server", "srv_1", "http-server"],
    // Saved as an external target, the run's card shows no name in History.
    ["a server the project doesn't have", null, ""],
  ])(
    "puts the server's name on the share card only for %s",
    async (_label, serverId, cardName) => {
      const user = userEvent.setup();
      mockPassingSuites();
      render(
        <ConformanceTab
          server={createHttpServer()}
          persist={{ projectId: "proj_1", serverId }}
        />,
      );
      await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Share" })).toHaveAttribute(
          "data-server-name",
          cardName,
        ),
      );
    },
  );

  it("saves the OAuth checks a server leaves out as pending in the report", async () => {
    const user = userEvent.setup();
    mockPassingSuites();
    mockStartOAuth.mockResolvedValue({
      phase: "complete",
      result: {
        passed: false,
        outcome: "failed",
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        serverUrl: "https://example.com/mcp",
        summary: "OAuth summary",
        durationMs: 1,
        steps: [
          {
            step: "verify_profile_shape",
            title: "Profile Shape",
            summary: "…",
            status: "failed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
            error: { message: "bad shape" },
          },
          {
            step: "oauth_token_format",
            title: "Token Format",
            summary: "…",
            status: "passed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
        ],
      },
    });
    render(
      <ConformanceTab
        server={createHttpServer()}
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        serverDefaults={{
          "http-server": { oauthUnscored: ["verify_profile_shape"] },
        }}
      />,
    );
    await user.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() =>
      expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_1" }),
    );

    const oauthUpload = upsertReport.mock.calls
      .map(([payload]) => payload)
      .find(
        (payload: { suiteKind?: string; report?: unknown }) =>
          payload.suiteKind === "oauth" && payload.report,
      ) as {
      report: {
        score: { pending: number; failed: number };
        groups: Array<{ cases: Array<{ id: string; pending?: boolean }> }>;
      };
    };
    const cases = oauthUpload.report.groups.flatMap((group) => group.cases);
    expect(cases.find((c) => c.id === "verify_profile_shape")?.pending).toBe(
      true,
    );
    expect(cases.find((c) => c.id === "oauth_token_format")?.pending).toBe(
      undefined,
    );
    // The backend recomputes from these cases: the failure is not counted.
    expect(oauthUpload.report.score).toMatchObject({ pending: 1, failed: 0 });
  });
});


it("saves one Tasks report after multiple groups, including a timed-out group", async () => {
  mockPassingSuites();
  mockStartOAuth.mockClear();
  upsertReport.mockClear();
  mockRunTasks.mockClear();
  mockRunTasks
    .mockImplementationOnce(
      async (_server: string, options: { checkIds: MCPTasksCheckId[] }) => {
        const result = taskGroupFailure(
          options.checkIds,
          "",
          "fixture",
          "finish",
        );
        result.checks = result.checks.map((check) => ({
          ...check,
          status: "passed",
          skipReason: undefined,
          error: undefined,
          details: { toolName: "finish", taskId: "first-task" },
        }));
        return { success: true, result };
      },
    )
    .mockRejectedValueOnce(new Error("Hosted request timed out"));
  render(
    <ConformanceTab
      server={createHttpServer()}
      persist={{ projectId: "proj_1", serverId: "srv_1" }}
      serverDefaults={{
        "http-server": {
          protocol: [],
          apps: [],
          oauth: false,
          tasks: ["tasks-inline-result", "tasks-cancel-ack-shape"],
        },
      }}
    />,
  );
  await userEvent
    .setup()
    .click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
  await waitFor(() =>
    expect(
      upsertReport.mock.calls.filter(
        ([payload]) => payload.suiteKind === "tasks" && payload.report,
      ),
    ).toHaveLength(1),
  );
  expect(mockRunTasks).toHaveBeenCalledTimes(2);
  expect(mockStartOAuth).not.toHaveBeenCalled();
  const payload = upsertReport.mock.calls.find(
    ([payload]) => payload.suiteKind === "tasks" && payload.report,
  )?.[0];
  expect(payload.report.score).toMatchObject({ passed: 1, couldNotRun: 1 });
  const cases = payload.report.groups.flatMap(
    (group: { cases: { id: string }[] }) => group.cases,
  );
  expect(cases.map((item: { id: string }) => item.id)).toEqual([
    "tasks-inline-result",
    "tasks-cancel-ack-shape",
  ]);
});
