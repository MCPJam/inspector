import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  decodeStoredProbes,
  encodeStoredProbes,
} from "@/shared/conformance-stored-probes";
import {
  PersistEventsConformanceRun,
  type EventsRunPersister,
} from "../PersistEventsConformanceRun";
import {
  buildEventsModeTargets,
  buildPreviewModeTargets,
  buildSavedEventsInput,
  extractServerDeliveryModes,
  initialModesFromInput,
  resolveCompatibleDeliveryModes,
} from "../events-conformance-draft";
import { previewEventsConformanceActions } from "@mcpjam/sdk/browser";

const { startRun, finalizeRun, cancelRun, upsertReport, toastError } =
  vi.hoisted(() => ({
    startRun: vi.fn().mockResolvedValue({ runId: "run_events_1" }),
    finalizeRun: vi.fn().mockResolvedValue(undefined),
    cancelRun: vi.fn().mockResolvedValue({ cancelled: true, status: "cancelled" }),
    upsertReport: vi.fn().mockResolvedValue(undefined),
    toastError: vi.fn(),
  }));

vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

vi.mock("convex/react", () => ({
  useMutation: (ref: unknown) => {
    const name = typeof ref === "string" ? ref : getFunctionName(ref as never);
    if (name === "conformanceRuns:startRun") return startRun;
    if (name === "conformanceRuns:finalizeRun") return finalizeRun;
    if (name === "conformanceRuns:cancelRun") return cancelRun;
    return vi.fn();
  },
  useAction: (ref: unknown) => {
    const name = typeof ref === "string" ? ref : getFunctionName(ref as never);
    if (name === "conformanceRuns:upsertReportAction") return upsertReport;
    return vi.fn();
  },
}));

function httpServer(): ServerWithName {
  return {
    name: "events-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    retryCount: 0,
    enabled: true,
    config: { url: new URL("https://example.com/mcp") },
  };
}

function passingEventsResult(): EventsConformanceResult {
  return {
    passed: true,
    outcome: "passed",
    profile: "draft",
    protocolVersion: "2026-07-28",
    target: "https://example.com/mcp",
    selectedModes: ["webhook"],
    overrides: [],
    checks: [
      {
        id: "events-webhook-delivery",
        category: "webhook",
        title: "Webhook delivery",
        description: "Delivers signed webhook event.",
        status: "passed",
        durationMs: 120,
      },
    ],
    summary: "1 passed",
    durationMs: 120,
    categorySummary: {
      webhook: { total: 1, passed: 1, failed: 0, skipped: 0 },
    },
  };
}

describe("PersistEventsConformanceRun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    startRun.mockResolvedValue({ runId: "run_events_1" });
    upsertReport.mockResolvedValue(undefined);
    finalizeRun.mockResolvedValue(undefined);
  });

  it("starts a durable events run, uploads running and completed reports, and finalizes", async () => {
    const onSavedRun = vi.fn();
    const persisterRef: { current: EventsRunPersister | null } = { current: null };
    render(
      <PersistEventsConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        persisterRef={persisterRef}
        onSavedRun={onSavedRun}
      />,
    );

    const runId = await persisterRef.current!.start();
    expect(runId).toBe("run_events_1");
    expect(startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_1",
        target: { kind: "server", serverId: "srv_1" },
        source: "ui",
        requestedSuites: ["events"],
        actorLabel: "Inspector UI",
      }),
    );
    expect(upsertReport).toHaveBeenCalledWith({
      runId: "run_events_1",
      suiteKind: "events",
      status: "running",
    });

    await persisterRef.current!.finish(
      runId!,
      "completed",
      passingEventsResult(),
      null,
    );

    expect(upsertReport).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run_events_1",
        suiteKind: "events",
        status: "completed",
        report: expect.objectContaining({
          schemaVersion: 1,
          kind: "events-conformance",
          passed: true,
        }),
      }),
    );
    expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_events_1" });
    expect(onSavedRun).toHaveBeenCalledWith("run_events_1");
  });

  it("uploads a failed incomplete report when execution errors without a result", async () => {
    const persisterRef: { current: EventsRunPersister | null } = { current: null };
    render(
      <PersistEventsConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        persisterRef={persisterRef}
      />,
    );

    const runId = await persisterRef.current!.start();
    await persisterRef.current!.finish(
      runId!,
      "failed",
      null,
      "Receiver failed to start",
    );

    expect(upsertReport).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run_events_1",
        suiteKind: "events",
        status: "failed",
        report: expect.objectContaining({
          kind: "events-conformance",
          outcome: "incomplete",
          incompleteReason: "Receiver failed to start",
        }),
      }),
    );
    expect(finalizeRun).toHaveBeenCalledWith({ runId: "run_events_1" });
  });

  it("cancels a queued run when the first upload fails", async () => {
    const persisterRef: { current: EventsRunPersister | null } = { current: null };
    render(
      <PersistEventsConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        persisterRef={persisterRef}
      />,
    );

    upsertReport.mockRejectedValueOnce(new Error("upload failed"));
    expect(await persisterRef.current!.start()).toBeNull();
    expect(cancelRun).toHaveBeenCalledWith({ runId: "run_events_1" });
  });

  it("cancels an open run when aborted", async () => {
    const persisterRef: { current: EventsRunPersister | null } = { current: null };
    render(
      <PersistEventsConformanceRun
        persist={{ projectId: "proj_1", serverId: "srv_1" }}
        server={httpServer()}
        persisterRef={persisterRef}
      />,
    );

    const runId = await persisterRef.current!.start();
    await persisterRef.current!.cancel(runId!);

    expect(cancelRun).toHaveBeenCalledWith({ runId: "run_events_1" });
  });
});

describe("eventsInput persistence encoding", () => {
  it("round-trips per-mode triggers, delayMs, and waitForEventMs without custom headers", () => {
    const base = initialModesFromInput(false, undefined);
    const eventsInput = buildSavedEventsInput({
      profile: "draft",
      modes: {
        webhook: {
          ...base.webhook,
          enabled: true,
          eventName: "comment.created",
          argumentsJson: '{"$locale":"en","repo":"mcpjam/inspector"}',
          triggerKind: "tool",
          triggerToolName: "publish_event",
          triggerToolArgsJson: '{"text":"hello"}',
          triggerDelayMs: "250",
          waitForEventMs: "12000",
        },
        poll: {
          ...base.poll,
          enabled: true,
          eventName: "comment.created",
          argumentsJson: "",
          triggerKind: "url",
          triggerUrl: "https://example.com/trigger",
          triggerUrlBodyJson: '{"source":"poll"}',
          triggerHeaders: [{ id: "1", key: "Authorization", value: "secret" }],
          triggerDelayMs: "500",
          waitForEventMs: "8000",
        },
        push: {
          ...base.push,
          enabled: false,
          eventName: "",
          argumentsJson: "",
          triggerKind: "wait",
          waitForEventMs: "60000",
        },
      },
      publicOrigin: "https://example.ngrok.io",
      parsedPort: 4321,
    });

    const encoded = encodeStoredProbes({ eventsInput });
    expect(JSON.stringify(encoded)).not.toContain("example.com/trigger");
    expect(encoded.eventsInput?.modes?.poll?.trigger).not.toHaveProperty("urlBody");
    expect(encoded.eventsInput?.modes?.webhook?.arguments).toBe(
      '{"$locale":"en","repo":"mcpjam/inspector"}',
    );
    expect(encoded.eventsInput?.modes?.webhook?.trigger?.delayMs).toBe(250);
    expect(encoded.eventsInput?.modes?.webhook?.waitForEventMs).toBe(12000);
    expect(encoded.eventsInput?.modes?.poll?.trigger).not.toHaveProperty(
      "headers",
    );
    expect(encoded.eventsInput?.modes?.poll?.trigger?.delayMs).toBe(500);
    expect(encoded.eventsInput?.modes?.poll?.waitForEventMs).toBe(8000);

    const decoded = decodeStoredProbes(encoded);
    expect(decoded).not.toBeInstanceOf(Error);
    if (!(decoded instanceof Error)) {
      expect(decoded.eventsInput).toEqual(eventsInput);
    }
  });

  it("resolves auto-selected events first so preview and execution produce identical trigger groups", () => {
    const base = initialModesFromInput(true, undefined);
    const modes = {
      ...base,
      webhook: {
        ...base.webhook,
        enabled: true,
        eventName: "",
        triggerKind: "tool" as const,
        triggerToolName: "publish_event",
        triggerDelayMs: "100",
        waitForEventMs: "5000",
      },
      poll: {
        ...base.poll,
        enabled: true,
        eventName: "",
        triggerKind: "tool" as const,
        triggerToolName: "publish_event",
        triggerDelayMs: "100",
        waitForEventMs: "7000",
      },
    };
    const catalog = [
      { name: "webhook.event", delivery: ["webhook"] },
      { name: "poll.event", delivery: ["poll"] },
    ];
    const previewTargets = buildPreviewModeTargets({
      activeModes: ["webhook", "poll"],
      modes,
      catalog,
    });
    const execResult = buildEventsModeTargets({
      activeModes: ["webhook", "poll"],
      modes,
      catalog,
    });
    expect(execResult.ok).toBe(true);
    if (!execResult.ok) return;

    const preview = previewEventsConformanceActions(
      previewTargets,
      false,
      catalog,
    );
    const execPreview = previewEventsConformanceActions(
      execResult.targets,
      false,
      catalog,
    );
    expect(preview.outgoingCallCount).toBe(2);
    expect(preview).toEqual(execPreview);
    expect(execResult.targets.webhook?.eventName).toBe("webhook.event");
    expect(execResult.targets.poll?.eventName).toBe("poll.event");
    expect(execResult.targets.poll?.waitForEventMs).toBe(7000);
    expect(execResult.maxWaitMs).toBe(7000);
  });
});

describe("compatible delivery mode resolution", () => {
  it("extracts advertised server delivery modes from event descriptors or capability", () => {
    expect(
      extractServerDeliveryModes({
        events: [{ delivery: ["poll", "webhook"] }, { delivery: ["poll"] }],
      }),
    ).toEqual(["webhook", "poll"]);
    expect(
      extractServerDeliveryModes({
        events: [],
        support: { capability: { deliveryModes: ["poll"] } },
      }),
    ).toEqual(["poll"]);
  });

  it("intersects runtime, profile, and server modes so single-mode servers auto-select without a picker", () => {
    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "draft",
        serverModes: ["poll", "push"],
      }),
    ).toEqual(["poll"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: false,
        profile: "chatgpt",
        serverModes: ["webhook", "poll", "push"],
      }),
    ).toEqual(["webhook"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "draft",
        serverModes: ["webhook", "poll"],
      }),
    ).toEqual(["webhook", "poll"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "chatgpt",
        serverModes: ["poll"],
      }),
    ).toEqual([]);
  });
});
