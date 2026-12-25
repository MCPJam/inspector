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
  buildSavedEventsInput,
  extractServerDeliveryModes,
  resolveCompatibleDeliveryModes,
} from "../events-conformance-draft";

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
  it("round-trips eventsInput through encodeStoredProbes / decodeStoredProbes without headers", () => {
    const eventsInput = buildSavedEventsInput({
      profile: "draft",
      modes: {
        webhook: {
          enabled: true,
          eventName: "comment.created",
          argumentsJson: '{"$locale":"en","repo":"mcpjam/inspector"}',
        },
        poll: { enabled: true, eventName: "comment.created", argumentsJson: "" },
        push: { enabled: false, eventName: "", argumentsJson: "" },
      },
      triggerKind: "tool",
      triggerToolName: "publish_event",
      triggerToolArgsJson: '{"text":"hello"}',
      triggerUrl: "",
      triggerUrlBodyJson: "",
      publicOrigin: "https://example.ngrok.io",
      parsedPort: 4321,
      waitMs: 12000,
    });

    const encoded = encodeStoredProbes({ eventsInput });
    expect(encoded.eventsInput?.modes?.webhook?.arguments).toBe(
      '{"$locale":"en","repo":"mcpjam/inspector"}',
    );
    expect(encoded.eventsInput?.trigger).not.toHaveProperty("headers");

    const decoded = decodeStoredProbes(encoded);
    expect(decoded).not.toBeInstanceOf(Error);
    if (!(decoded instanceof Error)) {
      expect(decoded.eventsInput).toEqual(eventsInput);
    }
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
