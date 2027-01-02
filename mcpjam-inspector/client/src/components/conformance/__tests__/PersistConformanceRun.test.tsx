import { describe, it, expect, vi, beforeEach } from "vitest";
import { interruptedEventsResult, DRAFT_PROFILE_ID } from "@mcpjam/sdk/browser";
import { render, waitFor } from "@testing-library/react";
import type { ServerWithName } from "@/hooks/use-app-state";
import type { useConformanceRun } from "@/hooks/use-conformance-run";
import {
  PersistConformanceRun,
  shouldStartPersistedRun,
} from "../PersistConformanceRun";

const { startRun, heartbeat, finalizeRun, upsertReport, toastError } =
  vi.hoisted(() => ({
    startRun: vi.fn().mockResolvedValue({ runId: "run_1" }),
    heartbeat: vi.fn().mockResolvedValue(undefined),
    finalizeRun: vi.fn().mockResolvedValue(undefined),
    upsertReport: vi.fn().mockResolvedValue(undefined),
    toastError: vi.fn(),
  }));

vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

vi.mock("convex/react", () => ({
  useMutation: (name: string) => {
    if (name === "conformanceRuns:startRun") return startRun;
    if (name === "conformanceRuns:heartbeat") return heartbeat;
    if (name === "conformanceRuns:finalizeRun") return finalizeRun;
    return vi.fn();
  },
  useAction: (name: string) => {
    if (name === "conformanceRuns:upsertReportAction") return upsertReport;
    return vi.fn();
  },
}));

type RunSnapshot = ReturnType<typeof useConformanceRun>;

function idleSuite() {
  return { status: "idle" as const };
}

function snapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    protocol: idleSuite(),
    apps: idleSuite(),
    tasks: idleSuite(),
    events: { status: "unavailable", notSelected: true },
    oauth: idleSuite(),
    versionPin: "auto",
    setVersionPin: vi.fn(),
    runVersion: 0,
    runAll: vi.fn(),
    authorizeOAuth: vi.fn(),
    isRunning: false,
    ...overrides,
  };
}

function httpServer(): ServerWithName {
  return {
    name: "amazon",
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

function renderPersist(run: RunSnapshot) {
  return render(
    <PersistConformanceRun
      persist={{ projectId: "proj_1", serverId: "srv_1" }}
      server={httpServer()}
      snapshot={run}
    />,
  );
}

describe("shouldStartPersistedRun", () => {
  it("ignores the unused initial version", () => {
    expect(
      shouldStartPersistedRun({
        runVersion: 0,
        startedVersion: 0,
        isExecuting: true,
      }),
    ).toBe(false);
  });

  it("ignores an idle resetStates bump", () => {
    expect(
      shouldStartPersistedRun({
        runVersion: 1,
        startedVersion: 0,
        isExecuting: false,
      }),
    ).toBe(false);
  });

  it("starts once when suites actually begin", () => {
    expect(
      shouldStartPersistedRun({
        runVersion: 2,
        startedVersion: 0,
        isExecuting: true,
      }),
    ).toBe(true);
  });

  it("does not open a second row for the same attempt", () => {
    expect(
      shouldStartPersistedRun({
        runVersion: 2,
        startedVersion: 2,
        isExecuting: true,
      }),
    ).toBe(false);
  });
});

describe("PersistConformanceRun", () => {
  beforeEach(() => {
    startRun.mockClear();
    heartbeat.mockClear();
    finalizeRun.mockClear();
    upsertReport.mockClear();
  });

  it("does not persist the idle mount reset", async () => {
    renderPersist(snapshot({ runVersion: 1, isRunning: false }));

    await waitFor(() => expect(startRun).not.toHaveBeenCalled());
  });

  it("does not persist when a remount repeats the idle bump", async () => {
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    rerender(
      <PersistConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        snapshot={snapshot({ runVersion: 1, isRunning: false })}
      />,
    );

    await waitFor(() => expect(startRun).not.toHaveBeenCalled());
  });

  it("persists once when the operator starts suites", async () => {
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    rerender(
      <PersistConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: true,
          protocol: { status: "running" },
        })}
      />,
    );

    await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
    expect(startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_1",
        source: "ui",
        runTimeoutSeconds: 300,
        actorLabel: "Inspector UI",
      }),
    );
  });

  it("says the run won't be saved when the backend refuses it", async () => {
    startRun.mockRejectedValueOnce(
      Object.assign(new Error("Server Error"), {
        data: { code: "FORBIDDEN", message: "Conformance is not enabled for this account." },
      }),
    );
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    rerender(
      <PersistConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: true,
          protocol: { status: "running" },
        })}
      />,
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "This run won't be saved to History",
        { description: "Conformance is not enabled for this account." },
      ),
    );
  });

  it("sends a suite's completed report only after its running update settles", async () => {
    // The two uploads are separate actions with no ordering between them; a
    // "running" that landed second would move the saved suite back to running.
    let releaseRunning!: () => void;
    upsertReport.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseRunning = resolve;
        }),
    );
    const persist = { projectId: "proj_1", serverId: "srv_1" };
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    rerender(
      <PersistConformanceRun
        persist={persist}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: true,
          oauth: { status: "running" },
        })}
      />,
    );
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({ suiteKind: "oauth", status: "running" }),
      ),
    );

    rerender(
      <PersistConformanceRun
        persist={persist}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: false,
          oauth: {
            status: "unavailable",
            unavailableReason: "This server does not require authorization.",
            result: {
              outcome: "not-applicable",
              passed: false,
              summary: "This server does not require authorization.",
              steps: [],
              durationMs: 0,
            } as never,
          },
        })}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(upsertReport).not.toHaveBeenCalledWith(
      expect.objectContaining({ suiteKind: "oauth", status: "completed" }),
    );

    releaseRunning();
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({ suiteKind: "oauth", status: "completed" }),
      ),
    );
  });

  it("saves a protocol-only run when setup consumes the deadline before the first render", async () => {
    const skipped = { status: "unavailable" as const, notSelected: true };
    const error = "Run timed out after 10 seconds";
    renderPersist(snapshot({
      runVersion: 2, runTimeoutSeconds: 10,
      apps: skipped, tasks: skipped, oauth: skipped,
      protocol: { status: "error", verdict: "incomplete", error },
    }));
    await waitFor(() => expect(finalizeRun).toHaveBeenCalledTimes(1));
    expect(startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      requestedSuites: ["protocol"], runTimeoutSeconds: 10,
    }));
    expect(upsertReport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      suiteKind: "protocol",
      report: expect.objectContaining({ outcome: "incomplete", incompleteReason: error }),
    }));
  });

  it.each([
    ["timeout", "Events run timed out."],
    ["cancel", "Events run cancelled."],
    ["stream", "Events result stream interrupted."],
  ])("saves prior evidence before a running render (%s)", async (cause, incompleteReason) => {
    const streamFailed = cause === "stream";
    const result = interruptedEventsResult({
      timedOut: cause === "timeout",
      streamFailed,
      target: "server",
      durationMs: 1_000,
      profile: DRAFT_PROFILE_ID,
      checkIds: ["events-3", "events-4", "events-5"],
      startedIds: new Set(["events-3", "events-4"]),
      partial: {
        profile: DRAFT_PROFILE_ID, target: "server", outcome: "passed",
        passed: true, overrides: [], durationMs: 100,
        summary: { passed: 1, failed: 0, warned: 0, skipped: 0 },
        checks: [{
          id: "events-3", title: "Poll", strength: "MUST",
          status: "passed", message: "Verified", durationMs: 100,
        }],
      },
    });
    const skipped = { status: "unavailable" as const, notSelected: true };
    renderPersist(snapshot({
      runVersion: 2, runTimeoutSeconds: 1,
      apps: skipped, tasks: skipped, protocol: skipped, oauth: skipped,
      events: { status: streamFailed ? "error" : "done", verdict: "incomplete", result },
    }));
    await waitFor(() => expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_1" }));
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      requestedSuites: ["events"], runTimeoutSeconds: 1,
    }));
    expect(upsertReport.mock.calls[0][0]).toMatchObject({
      suiteKind: "events", status: streamFailed ? "failed" : "completed",
      report: {
        outcome: "incomplete", passed: false, incompleteReason,
        groups: [{ cases: [
          { id: "events-3", status: "passed" },
          { id: "events-4", status: "skipped", details: { interruption: "interrupted" } },
          { id: "events-5", status: "skipped", details: { interruption: "not started" } },
        ] }],
      },
    });
  });

  it("saves Events in the same run as the other suites", async () => {
    const persist = { projectId: "proj_1", serverId: "srv_1" };
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    const show = (overrides: Partial<RunSnapshot>) =>
      rerender(
        <PersistConformanceRun
          persist={persist}
          server={httpServer()}
          snapshot={snapshot({ runVersion: 2, ...overrides })}
        />,
      );
    show({
      isRunning: true,
      protocol: { status: "running" },
      events: { status: "running" },
    });
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({ suiteKind: "events", status: "running" }),
      ),
    );
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(startRun.mock.calls[0]![0].requestedSuites).toEqual(
      expect.arrayContaining(["protocol", "events"]),
    );

    show({
      isRunning: false,
      protocol: { status: "error", error: "Protocol stopped" },
      events: {
        status: "done",
        verdict: "passed",
        result: {
          profile: "draft@28ec35e",
          target: "https://example.com/mcp",
          outcome: "passed",
          passed: true,
          overrides: [],
          durationMs: 1,
          summary: { passed: 1, failed: 0, warned: 0, skipped: 0 },
          checks: [
            {
              id: "events-3",
              title: "Polls for an event",
              status: "passed",
              strength: "MUST",
              message: "Poll verified",
              durationMs: 1,
            },
          ],
        },
      },
    });
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "run_1",
          suiteKind: "events",
          status: "completed",
          report: expect.objectContaining({
            kind: "events-conformance",
            outcome: "passed",
          }),
        }),
      ),
    );
    await waitFor(() =>
      expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_1" }),
    );
    expect(startRun).toHaveBeenCalledTimes(1);
  });

  it("closes out an OAuth suite that settles as not applicable", async () => {
    const persist = { projectId: "proj_1", serverId: "srv_1" };
    const { rerender } = renderPersist(
      snapshot({ runVersion: 1, isRunning: false }),
    );
    rerender(
      <PersistConformanceRun
        persist={persist}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: true,
          oauth: { status: "running" },
        })}
      />,
    );
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({ suiteKind: "oauth", status: "running" }),
      ),
    );

    // A server that needs no auth: the suite ends "unavailable" with a result.
    rerender(
      <PersistConformanceRun
        persist={persist}
        server={httpServer()}
        snapshot={snapshot({
          runVersion: 2,
          isRunning: false,
          oauth: {
            status: "unavailable",
            unavailableReason: "This server does not require authorization.",
            result: {
              outcome: "not-applicable",
              passed: false,
              summary: "This server does not require authorization.",
              steps: [],
              durationMs: 0,
            } as never,
          },
        })}
      />,
    );

    // The real result is persisted as a non-scoring report, not the
    // synthetic "did not produce a report" fallback, which scores as one
    // check that could not run.
    await waitFor(() =>
      expect(upsertReport).toHaveBeenCalledWith(
        expect.objectContaining({
          suiteKind: "oauth",
          status: "completed",
          report: expect.objectContaining({
            score: expect.objectContaining({
              score: null,
              applicable: 0,
              outcome: "passed",
            }),
          }),
        }),
      ),
    );
  });
});
