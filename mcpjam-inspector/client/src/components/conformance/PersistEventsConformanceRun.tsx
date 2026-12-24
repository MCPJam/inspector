/**
 * Persist a local Inspector Events conformance run as a durable Convex run.
 *
 * Mounted only when a project id is available, so ConformancePanel tests
 * (no Convex provider) stay Convex-free. Exposes imperative `start`, `finish`,
 * and `cancel` callbacks to `EventsConformanceSection`'s run handler so persistence
 * executes in step with the run.
 */

import { useState, type MutableRefObject } from "react";
import { useAction, useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import {
  toConformanceReport,
  type ConformanceReport,
} from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import { toast } from "@/lib/toast";
import { useConformanceHeartbeat } from "./use-conformance-heartbeat";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
import type { ConformancePersistConfig } from "./PersistConformanceRun";

export interface EventsRunPersister {
  start: () => Promise<string | null>;
  finish: (
    runId: string,
    status: "completed" | "failed",
    result: EventsConformanceResult | null,
    error: string | null,
  ) => Promise<void>;
  cancel: (runId: string) => Promise<void>;
}

const startRunMutation = makeFunctionReference<
  "mutation",
  {
    projectId: string;
    target:
      | { kind: "server"; serverId: string }
      | { kind: "external"; serverUrl?: string; serverRef: string };
    source: "ui";
    runTimeoutSeconds: number;
    requestedSuites: Array<"events">;
    actorLabel: string;
  },
  { runId?: string }
>("conformanceRuns:startRun");

const finalizeRunMutation = makeFunctionReference<
  "mutation",
  { runId: string },
  unknown
>("conformanceRuns:finalizeRun");

const cancelRunMutation = makeFunctionReference<
  "mutation",
  { runId: string },
  { cancelled: boolean; status: string }
>("conformanceRuns:cancelRun");

const upsertReportAction = makeFunctionReference<
  "action",
  {
    runId: string;
    suiteKind: "events";
    status: "running" | "completed" | "failed";
    report?: ConformanceReport;
  },
  unknown
>("conformanceRuns:upsertReportAction");

export function buildEventsConformanceReport(
  result: EventsConformanceResult | null,
  error: string | null,
): ConformanceReport {
  if (result) {
    return toConformanceReport(result);
  }
  const message = error ?? "events suite did not produce a report";
  return {
    schemaVersion: 1,
    kind: "events-conformance",
    name: "events",
    passed: false,
    outcome: "incomplete",
    incompleteReason: message,
    score: {
      score: null,
      outcome: "incomplete",
      applicable: 1,
      passed: 0,
      failed: 0,
      couldNotRun: 1,
      notApplicable: 0,
      pending: 0,
      advisories: [],
      advicePointsLost: 0,
    },
    durationMs: 0,
    groups: [
      {
        id: "events-execution",
        title: "Execution",
        target: "",
        passed: false,
        durationMs: 0,
        cases: [
          {
            id: "events-could-not-run",
            title: "events could not run",
            category: "execution",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            error: message,
          },
        ],
      },
    ],
  };
}

export function PersistEventsConformanceRun({
  persist,
  server,
  persisterRef,
  onSavedRun,
}: {
  persist: ConformancePersistConfig;
  server: ServerWithName;
  persisterRef: MutableRefObject<EventsRunPersister | null>;
  onSavedRun?: (runId: string | null) => void;
}) {
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  useConformanceHeartbeat(activeRunId);
  const startRun = useMutation(startRunMutation);
  const finalizeRun = useMutation(finalizeRunMutation);
  const cancelRun = useMutation(cancelRunMutation);
  const upsertReport = useAction(upsertReportAction);

  persisterRef.current = {
    start: async () => {
      onSavedRun?.(null);
      const target = persist.serverId
        ? { kind: "server" as const, serverId: persist.serverId }
        : {
            kind: "external" as const,
            serverUrl:
              server.config && "url" in server.config
                ? String(server.config.url)
                : undefined,
            serverRef: server.name,
          };
      let startedRunId: string | null = null;
      try {
        const res = await startRun({
          projectId: persist.projectId,
          target,
          source: "ui",
          runTimeoutSeconds: DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
          requestedSuites: ["events"],
          actorLabel: "Inspector UI",
        });
        startedRunId = res?.runId ?? null;
        if (!startedRunId) return null;
        await upsertReport({
          runId: startedRunId,
          suiteKind: "events",
          status: "running",
        });
        setActiveRunId(startedRunId);
        return startedRunId;
      } catch (err: unknown) {
        if (startedRunId) {
          try {
            await cancelRun({ runId: startedRunId });
          } catch {
            toast.error("Couldn’t cancel the queued Events run. Stop it in History.");
          }
        }
        toast.error(
          `This Events run won't be saved to History. ${getBillingErrorMessage(
            err,
            "conformance",
          )} Run it again once that is resolved.`,
        );
        return null;
      }
    },
    finish: async (runId, status, result, error) => {
      try {
        const report = buildEventsConformanceReport(result, error);
        await upsertReport({
          runId,
          suiteKind: "events",
          status,
          report,
        });
        await finalizeRun({ runId });
        onSavedRun?.(runId);
      } catch (err: unknown) {
        toast.error(
          `Couldn't save this Events run to History. ${getBillingErrorMessage(
            err,
            "conformance",
          )} Check which triggers ran before retrying.`,
        );
      } finally {
        setActiveRunId((id) => (id === runId ? null : id));
      }
    },
    cancel: async (runId) => {
      try {
        await cancelRun({ runId });
      } catch (err: unknown) {
        // Cancellation is best-effort; the run already stopped locally.
        void err;
      } finally {
        setActiveRunId((id) => (id === runId ? null : id));
      }
    },
  };

  return null;
}
