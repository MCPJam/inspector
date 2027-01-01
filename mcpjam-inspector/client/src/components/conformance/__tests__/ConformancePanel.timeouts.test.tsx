import { it, expect, vi, beforeEach } from "vitest";
import {
  mockRunEvents,
  mockRunProtocol,
  mockRunApps,
  mockRunTasks,
  mockStartOAuth,
  createAppsResult,
  createEventsResult,
  setupSuccessfulRunMocks,
  runToCompletion,
  createHttpServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import {
  act,
  render,
  renderHook,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { useConformanceRunStart } from "../use-conformance-run-start";
import { cancelOAuthConformance } from "@/lib/apis/mcp-conformance-api";
import { useConformanceRun } from "@/hooks/use-conformance-run";
import {
  checkConformanceConnection,
} from "@/lib/apis/conformance-connection-api";
import { toast } from "@/lib/toast";
import { ConformanceTab } from "../ConformanceTab";
import { deferred } from "@mcpjam/testing/unit";

beforeEach(resetPanelTest);

it("keeps completed suites and ignores late results after a shared timeout, including parked OAuth", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    let finishApps: (value: unknown) => void = () => {};
    mockRunApps.mockImplementation(() => new Promise((resolve) => { finishApps = resolve; }));
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-timeout",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({
      server, runTimeoutSeconds: 1, deferOAuthAuthorization: true,
    }));
    await act(async () => { void result.current.runAll(); });
    expect(result.current.protocol.status).toBe("done");
    expect(result.current.apps.status).toBe("running");
    expect(result.current.oauth.status).toBe("needs-authorization");
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(result.current.protocol.status).toBe("done");
    expect(result.current.apps.status).toBe("error");
    expect(result.current.oauth.status).toBe("unavailable");
    expect(result.current.oauth.skipped).toBe(true);
    await act(async () => { finishApps({ success: true, result: createAppsResult() }); });
    expect(result.current.apps.status).toBe("error");
    expect(result.current.apps.error).toBe("Run timed out after 1 seconds");
  } finally {
    vi.useRealTimers();
  }
});

it("does not dispatch later suites when the deadline expires after preflight", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    setupSuccessfulRunMocks();
    vi.mocked(checkConformanceConnection).mockImplementationOnce(async () => {
      // Move the wall clock without firing the timer: dispatch must notice expiry.
      vi.setSystemTime(1_000);
      return { status: "ready", protocolVersion: "2025-11-25" };
    });
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({ server, runTimeoutSeconds: 1 }));
    await act(async () => { await result.current.runAll(); });
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    for (const suite of [result.current.protocol, result.current.apps, result.current.tasks, result.current.oauth]) {
      expect(suite.status).toBe("error");
      expect(suite.error).toBe("Run timed out after 1 seconds");
    }
  } finally {
    vi.useRealTimers();
  }
});

it("sets a saved server's run timeout in Settings and runs with it", async () => {
  setupSuccessfulRunMocks();
  const alpha = createHttpServer({ name: "alpha" });
  const saveTimeout = vi.fn(async (_name: string, _seconds: number | null) => {});
  render(<ConformanceTab
    server={alpha}
    servers={[alpha]}
    persist={{ projectId: "project-1" }}
    isSavedServer={() => true}
    onSelectServer={vi.fn()}
    onSaveServerDefaults={vi.fn(async () => {})}
    serverDefaults={{ alpha: {} }}
    serverTimeouts={{}}
    onSaveServerTimeout={saveTimeout}
  />);
  await runToCompletion();
  expect(mockRunProtocol).toHaveBeenLastCalledWith(
    "alpha",
    expect.objectContaining({ runTimeoutSeconds: 300 }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const field = screen.getByLabelText("Total run timeout (seconds)");
  expect(field).toHaveValue(300);
  fireEvent.change(field, { target: { value: "90" } });
  fireEvent.blur(field);
  await waitFor(() => expect(saveTimeout).toHaveBeenCalledWith("alpha", 90));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  await runToCompletion();
  expect(mockRunProtocol).toHaveBeenLastCalledWith(
    "alpha",
    expect.objectContaining({ runTimeoutSeconds: 90 }),
  );
});

it.each(["lands", "fails"])(
  "runs with a timeout whose save is still in flight, and drops it if the save %s badly",
  async (outcome) => {
    // Back works while the timeout saves, so Run again can start before the
    // save lands: the run must already use the new value.
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const save = deferred<void>();
    const saveTimeout = vi.fn(
      (_name: string, _seconds: number | null) => save.promise,
    );
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    try {
      render(<ConformanceTab
        server={alpha}
        servers={[alpha]}
        persist={{ projectId: "project-1" }}
        isSavedServer={() => true}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
        serverDefaults={{ alpha: {} }}
        serverTimeouts={{}}
        onSaveServerTimeout={saveTimeout}
      />);
      await runToCompletion();

      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      const field = screen.getByLabelText("Total run timeout (seconds)");
      fireEvent.change(field, { target: { value: "90" } });
      fireEvent.blur(field);
      await waitFor(() => expect(saveTimeout).toHaveBeenCalledWith("alpha", 90));
      fireEvent.click(screen.getByRole("button", { name: "Back" }));

      // The save has not landed yet.
      await runToCompletion();
      expect(mockRunProtocol).toHaveBeenLastCalledWith(
        "alpha",
        expect.objectContaining({ runTimeoutSeconds: 90 }),
      );

      if (outcome === "fails") {
        await act(async () => save.reject(new Error("offline")));
        expect(error).toHaveBeenCalledWith(
          "Could not save the run timeout. Try again.",
        );
        // Not saved, so the next run is back on the default.
        await runToCompletion();
        expect(mockRunProtocol).toHaveBeenLastCalledWith(
          "alpha",
          expect.objectContaining({ runTimeoutSeconds: 300 }),
        );
      } else {
        await act(async () => save.resolve());
        await runToCompletion();
        expect(mockRunProtocol).toHaveBeenLastCalledWith(
          "alpha",
          expect.objectContaining({ runTimeoutSeconds: 90 }),
        );
      }
    } finally {
      error.mockRestore();
    }
  },
);

it("runs an unsaved project server, or one with no project, on the default timeout", async () => {
  setupSuccessfulRunMocks();
  // A value the old setup clock left behind is no longer read.
  window.localStorage.setItem("mcpjam:conformance:timeout:local", "90");
  try {
    const unsaved = createHttpServer({ name: "unsaved" });
    const view = render(<ConformanceTab
      server={unsaved}
      servers={[unsaved]}
      persist={{ projectId: "project-1" }}
      isSavedServer={() => false}
      onSelectServer={vi.fn()}
    />);
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenLastCalledWith(
      "unsaved",
      expect.objectContaining({ runTimeoutSeconds: 300 }),
    );
    view.unmount();

    const local = createHttpServer({ name: "local" });
    render(<ConformanceTab
      server={local}
      servers={[local]}
      onSelectServer={vi.fn()}
    />);
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenLastCalledWith(
      "local",
      expect.objectContaining({ runTimeoutSeconds: 300 }),
    );
  } finally {
    window.localStorage.removeItem("mcpjam:conformance:timeout:local");
  }
});

it("rejects a late suite response before a delayed deadline timer fires", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    setupSuccessfulRunMocks();
    let finishApps: (value: unknown) => void = () => {};
    mockRunApps.mockImplementation(() => new Promise((resolve) => { finishApps = resolve; }));
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({ server, runTimeoutSeconds: 1 }));
    await act(async () => { void result.current.runAll(); });
    expect(result.current.protocol.status).toBe("done");
    await act(async () => {
      vi.setSystemTime(1_001);
      finishApps({ success: true, result: createAppsResult() });
    });
    expect(result.current.apps.status).toBe("error");
    expect(result.current.apps.verdict).toBe("incomplete");
    expect(result.current.pooledScore?.outcome).toBe("incomplete");
    expect(result.current.protocol.status).toBe("done");
  } finally {
    vi.useRealTimers();
  }
});

it("leaves unstarted public-score OAuth unscored at the default deadline", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "deferred-score",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() =>
      useConformanceRun({ server, deferOAuthAuthorization: true }),
    );
    await act(async () => {
      await result.current.runAll();
    });
    const completedScore = result.current.pooledScore;
    expect(result.current.oauth.status).toBe("needs-authorization");
    await act(async () => {
      vi.advanceTimersByTime(300_000);
    });
    expect(result.current.pooledScore).toEqual(completedScore);
    expect(cancelOAuthConformance).toHaveBeenCalledWith("deferred-score");
    expect(result.current.oauth).toMatchObject({
      status: "unavailable",
      skipped: true,
    });
    expect(result.current.oauth.authorizationUrl).toBeUndefined();
    expect(result.current.oauth.unavailableReason).toContain(
      "Run again to authorize",
    );
    await act(async () => {
      result.current.authorizeOAuth();
    });
    expect(mockStartOAuth).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("still marks actively waiting OAuth incomplete when the run expires", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    vi.spyOn(window, "open").mockReturnValue({} as Window);
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "active-auth",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() =>
      useConformanceRun({ server, runTimeoutSeconds: 1 }),
    );
    await act(async () => {
      await result.current.runAll();
    });
    expect(result.current.oauth.status).toBe("running");
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current.oauth.verdict).toBe("incomplete");
    expect(result.current.oauth.error).toBe("Run timed out after 1 seconds");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps completed checks and trigger evidence when the Events stream breaks", async () => {
  setupSuccessfulRunMocks();
  const server = createHttpServer();
  const partial = createEventsResult();
  const trigger = {
    groupId: "events-4", eventName: "created", modes: ["poll"],
    triggerKind: "tool", label: "create", status: "completed",
  };
  mockRunEvents.mockImplementationOnce(async (_name, options) => {
    options.onCheckComplete(partial);
    options.onCheckStart("events-4");
    options.onTriggerUpdate([trigger]);
    throw new Error("Stream disconnected");
  });
  const { result } = renderHook(() => useConformanceRun({
    server, events: { checkIds: ["events-3", "events-4", "events-5"] },
  }));
  await act(async () => { await result.current.runAll(); });
  expect(mockRunEvents).toHaveBeenCalledOnce();
  expect(result.current.events).toMatchObject({
    status: "error", error: "Stream disconnected", verdict: "incomplete",
    result: {
      outcome: "incomplete", passed: false, triggers: [trigger],
      checks: [
        partial.checks[0],
        { id: "events-4", details: { interruption: "interrupted", triggers: [trigger] } },
        { id: "events-5", details: { interruption: "not started" } },
      ],
    },
  });
  expect(result.current.events.result?.cancelled).toBeFalsy();
});

it("keeps streamed Events checks at the deadline and ignores a late completion", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    const server = createHttpServer();
    const partial = createEventsResult();
    let finish: () => void = () => {};
    mockRunEvents.mockImplementationOnce((_name, options) => {
      options.onCheckComplete(partial);
      options.onCheckStart("events-4");
      return new Promise((resolve) => {
        finish = () => resolve({ success: true, result: partial });
      });
    });
    const { result } = renderHook(() => useConformanceRun({
      server, runTimeoutSeconds: 1, events: { checkIds: ["events-3", "events-4", "events-5"] },
    }));
    await act(async () => { void result.current.runAll(); });
    expect(result.current.events).toMatchObject({ status: "running", result: partial });
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await act(async () => { finish(); });
    expect(result.current.events).toMatchObject({
      status: "done", verdict: "incomplete",
      result: {
        outcome: "incomplete", passed: false, timedOut: true,
        checks: [
          partial.checks[0],
          { id: "events-4", status: "skipped", skipReason: "could-not-run", details: { interruption: "interrupted" } },
          { id: "events-5", status: "skipped", skipReason: "could-not-run", details: { interruption: "not started" } },
        ],
      },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("counts time waiting for hosted Events to start against the browser suites", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    const server = createHttpServer();
    vi.setSystemTime(0);
    const runEndsAt = 250;
    const { result } = renderHook(() => useConformanceRun({
      server, runTimeoutSeconds: 5,
    }));
    await act(async () => { await result.current.runAll(runEndsAt); });
    expect(mockRunProtocol.mock.calls[0][1]).toMatchObject({
      runTimeoutSeconds: 5, remainingRunTimeoutMs: 250,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("finishes an Events run at its original deadline even if reconnect is still pending", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    let finish!: () => void;
    const server = createHttpServer({ connectionStatus: "disconnected" });
    const onConnectServer = () => new Promise<"ready">((resolve) => {
      finish = () => resolve("ready");
    });
    const { result } = renderHook(() => {
      const run = useConformanceRun({
        server, runTimeoutSeconds: 1, events: { checkIds: ["events-3"] },
      });
      const start = useConformanceRunStart({
        server, runAll: run.runAll, canRun: true, onConnectServer,
        onViewChange: vi.fn(), runTimeoutSeconds: 1,
      });
      return { run, start };
    });
    act(() => result.current.start.handleRun());
    expect(result.current.start.isConnecting).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(result.current.start.isConnecting).toBe(false);
    expect(result.current.run.events).toMatchObject({
      verdict: "incomplete",
      result: { timedOut: true, checks: [{ details: { interruption: "not started" } }] },
    });
    await act(async () => finish());
    expect(mockRunEvents).not.toHaveBeenCalled();
    expect(checkConformanceConnection).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
