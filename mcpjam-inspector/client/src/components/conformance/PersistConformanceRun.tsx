import { markAutofilled } from "@/shared/conformance-autofill-preview";
import { useAutofilledRun } from "@/hooks/use-autofilled-run";
import { useConformanceHeartbeat } from "./use-conformance-heartbeat";
import type {TaskStore} from "@/hooks/task-conformance-recovery";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
/**
 * Persist a hosted UI conformance execution as a durable Convex run.
 *
 * Mounted only when a project id is available, so ConformancePanel tests
 * (no Convex provider) stay Convex-free. Creates the run on first start,
 * upserts each suite as it settles, heartbeats while work is in flight,
 * and finalizes once every requested suite is terminal. A run the page
 * leaves before finalization stays open only when Tasks can resume.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useAction } from "convex/react";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import { toast } from "@/lib/toast";
import { makeFunctionReference } from "convex/server";
import type { ServerWithName } from "@/hooks/use-app-state";
import type { useConformanceRun } from "@/hooks/use-conformance-run";
import { isHttpServer } from "@/hooks/use-conformance-run";
import {
  toConformanceReport,
  type ConformanceReport,
} from "@mcpjam/sdk/browser";

export type ConformancePersistConfig = {
  projectId: string;
  serverId?: string | null;
};

type RunSnapshot = ReturnType<typeof useConformanceRun>;
type SuiteKind = "protocol" | "apps" | "tasks" | "events" | "oauth";

const cancelRunMutation = makeFunctionReference<
  "mutation",
  { runId: string },
  { cancelled: boolean; status: string }
>("conformanceRuns:cancelRun");

function cancelRunQuietly(
  cancel: (args: { runId: string }) => Promise<unknown>,
  runId: string,
) {
  void Promise.resolve(cancel({ runId })).catch(() => {
    // No cancel on this deployment, or the tab is closing: the stale sweep
    // closes the run instead.
  });
}

function suiteReport(
  kind: SuiteKind,
  state: {
    status: string;
    error?: string;
    verdict?: string;
    result?: unknown;
  },
  /** OAuth steps this run leaves out of its score; marked pending in the report. */
  oauthUnscored?: readonly string[],
  autofilled?: ReadonlySet<string>,
): ConformanceReport {
  if (state.result) {
    try {
      const generated = toConformanceReport(
        state.result as never,
        kind === "oauth" && oauthUnscored?.length
          ? { oauthUnscoredCheckIds: oauthUnscored }
          : undefined
      );
      const report = markAutofilled(generated, autofilled);
      if (state.status === "error" && report.outcome === "passed") {
        return {
          ...report,
          passed: false,
          outcome: "incomplete",
          incompleteReason:
            state.error ?? `${kind} suite ended with an execution error`,
        };
      }
      return report;
    } catch {
      // Fall through to a diagnostic synthetic report for malformed results.
    }
  }

  const reportKind =
    kind === "protocol"
      ? "protocol-conformance"
      : kind === "apps"
      ? "apps-conformance"
      : kind === "tasks"
      ? "tasks-conformance"
      : kind === "events"
      ? "events-conformance"
      : "oauth-conformance";
  const error = state.error ?? `${kind} suite did not produce a report`;
  return {
    schemaVersion: 1,
    kind: reportKind,
    name: kind,
    passed: false,
    outcome: "incomplete",
    incompleteReason: error,
    score: {
      score: null,
      outcome: "incomplete",
      applicable: 1,
      passed: 0,
      failed: 0,
      couldNotRun: 1,
      notApplicable: 0,
      // A suite that never produced a report has no pending bucket: the one
      // thing known about it is that an obligation went untested.
      pending: 0,
      advisories: [],
      advicePointsLost: 0,
    },
    durationMs: 0,
    groups: [
      {
        id: `${kind}-execution`,
        title: "Execution",
        target: "",
        passed: false,
        durationMs: 0,
        cases: [
          {
            id: `${kind}-could-not-run`,
            title: `${kind} could not run`,
            category: "execution",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            error,
          },
        ],
      },
    ],
  };
}

function requestedSuitesFor(server: ServerWithName, snapshot: RunSnapshot) {
  const suites: SuiteKind[] = [];
  if (snapshot.protocol.status !== "unavailable") suites.push("protocol");
  if (snapshot.apps.status !== "unavailable") suites.push("apps");
  if (snapshot.tasks.status !== "unavailable") suites.push("tasks");
  if (snapshot.events.status !== "unavailable") suites.push("events");
  if (isHttpServer(server) && snapshot.oauth.status !== "unavailable") {
    suites.push("oauth");
  }
  return suites.length > 0 ? suites : (["protocol", "apps", "tasks"] as const);
}

function runningUploadKey(kind: string) {
  return `${kind}:running`;
}

function isSettled(status: string): boolean {
  return (
    status === "done" ||
    status === "error" ||
    status === "unavailable" ||
    status === "idle"
  );
}

/**
 * Persist only when the operator actually started suites.
 *
 * `runVersion` also increments on mount and server-change resets
 * (`resetStates` in `use-conformance-run`). Those leave every suite idle.
 * Treating that bump as a Convex start writes an Incomplete 0s history row
 * the user never asked for — and remounting the live panel (clicking a
 * history row, switching servers, StrictMode) repeats it.
 */
export function shouldStartPersistedRun({
  runVersion,
  startedVersion,
  isExecuting,
}: {
  runVersion: number;
  startedVersion: number;
  isExecuting: boolean;
}): boolean {
  if (runVersion === 0) return false;
  if (startedVersion === runVersion) return false;
  return isExecuting;
}

export function PersistConformanceRun({
  persist,
  backgroundRunId,
  server,
  snapshot,
  onSavedRun,
}: {
  backgroundRunId?: string;
  persist: ConformancePersistConfig;
  server: ServerWithName;
  snapshot: RunSnapshot;
  /**
   * The saved run's id once it is finalized, and null when a new run starts,
   * so the live view can offer Share for the run it just saved.
   */
  onSavedRun?: (runId: string | null) => void;
}) {
  const load=useMutation(makeFunctionReference<"mutation",Parameters<TaskStore["load"]>[0],Awaited<ReturnType<TaskStore["load"]>>>("conformanceTaskProgress:load"));
  const save=useMutation(makeFunctionReference<"mutation",Parameters<TaskStore["save"]>[0],number|null>("conformanceTaskProgress:save"));
  const startRun = useMutation("conformanceRuns:startRun" as any);
  const finalizeRun = useMutation("conformanceRuns:finalizeRun" as any);
  const cancelRun = useMutation(cancelRunMutation);
  const cancelRunRef = useRef(cancelRun);
  cancelRunRef.current = cancelRun;
  const onSavedRunRef = useRef(onSavedRun);
  onSavedRunRef.current = onSavedRun;
  const upsertReport = useAction("conformanceRuns:upsertReportAction" as any);

  const autofill = useAutofilledRun();
  const [runId, setRunId] = useState<string | null>(null);
  const attachedBackground = useRef<string | null>(null);
  const runIdRef = useRef<string | null>(null);
  const uploadedRef = useRef<Set<string>>(new Set());
  const pendingUploadsRef = useRef<Map<string, Promise<unknown>>>(new Map());
  /** Each suite's last queued upload, so the next one waits for it. */
  const suiteUploadsRef = useRef<Map<string, Promise<unknown>>>(new Map());
  /**
   * The `runVersion` a run was already created for. Keyed by the run attempt
   * itself rather than by "a start is in flight", so neither a StrictMode
   * double-mount nor a re-render that merely changes the `server` object's
   * identity can open a second Convex run for one click of Run — the extra
   * row would sit unfinalized until the sweep timed it out, littering the
   * history with runs the user never started.
   */
  const startedVersionRef = useRef(0);
  const finalizedRef = useRef(false);
  const finalizationScheduledRef = useRef(false);
  const disposedRef = useRef(false);

  const { protocol, apps, tasks, events, oauth, isRunning, runVersion } =
    snapshot;

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  // A run parked on the consent screen is ALIVE. `isRunning` is false there —
  // no suite is executing — so heartbeating on it alone lets the backend sweep
  // declare the pause abandoned while the user is still authorizing.
  const awaitingAuthorization =
    oauth.status === "needs-authorization" || oauth.waitingForAuth === true;
  const isExecuting = isRunning || awaitingAuthorization;
  // Setup can consume the entire deadline before React renders a running
  // state. Save those results too, without persisting idle resets.
  const interrupted =
    !!events.result?.cancelled ||
    [protocol, apps, tasks, oauth, events].some(
      (suite) => suite.status === "error" && suite.verdict === "incomplete",
    );

  useEffect(() => {
    snapshot.taskRecovery?.bind({ load, save });
    if (
      !shouldStartPersistedRun({
        runVersion,
        startedVersion: startedVersionRef.current,
        isExecuting: isExecuting || interrupted || !!snapshotRef.current.taskRecovery?.resumeRunId,
      })
    ) {
      return;
    }
    startedVersionRef.current = runVersion;
    runIdRef.current = null;
    setRunId(null);
    onSavedRunRef.current?.(null);
    uploadedRef.current = new Set();
    pendingUploadsRef.current = new Map();
    suiteUploadsRef.current = new Map();
    finalizedRef.current = false;
    finalizationScheduledRef.current = false;
    const recovery=snapshotRef.current.taskRecovery;
    if (backgroundRunId && !attachedBackground.current && !recovery?.resumeRunId) {
      attachedBackground.current = backgroundRunId;
      runIdRef.current = backgroundRunId;
      setRunId(backgroundRunId);
      recovery?.attach(backgroundRunId);
      return;
    }
    if (recovery?.resumeRunId) {
      runIdRef.current=recovery.resumeRunId;
      setRunId(recovery.resumeRunId);
      uploadedRef.current.add(runningUploadKey("tasks"));
      return;
    }
    const suites = [...requestedSuitesFor(server, snapshotRef.current)];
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
    const version = runVersion;
    void startRun({
      projectId: persist.projectId,
      target,
      source: "ui",
      ...(autofill ? { externalRunId: `autofill:${autofill.planId}` } : {}),
      runTimeoutSeconds: snapshot.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
      requestedSuites: suites,
      actorLabel: "Inspector UI",
    })
      .then((result: { runId?: string }) => {
        const startedRunId = result?.runId;
        if (!startedRunId) { recovery?.attach(); return; }
        // The page left before the run existed, so leaving had no id to cancel.
        if (disposedRef.current) {
          cancelRunQuietly(cancelRunRef.current, startedRunId);
          return;
        }
        // A newer run started while this one was being created.
        if (startedVersionRef.current !== version) return;
        recovery?.attach(startedRunId);
        runIdRef.current = startedRunId;
        setRunId(startedRunId);
      })
      .catch((error: unknown) => {
        // The suites still run and their results stay on screen, but a run
        // the backend refused (plan limit, budget, access) never reaches
        // History, so say why instead of losing it in silence.
        if (disposedRef.current || startedVersionRef.current !== version) {
          return;
        }
        recovery?.attach();
        toast.error("This run won't be saved to History", {
          description: getBillingErrorMessage(
            error,
            "Could not save it. Run it again to save the results.",
          ),
        });
      });
  }, [
    snapshot.taskRecovery,
    load,
    save,
    isExecuting,
    interrupted,
    backgroundRunId,
    persist.projectId,
    persist.serverId,
    runVersion,
    server,
    startRun,
  ]);

  useEffect(() => {
    if (!runId || runId!==runIdRef.current || snapshotRef.current.taskRecovery?.detached) return;

    const queueUpload = (key: string, payload: Record<string, unknown>) => {
      // One suite's uploads go out in order. Each is a separate action with
      // no ordering between them, and the backend applies a "running" that
      // lands after "completed" by moving the saved suite back to running.
      const suite = String(payload.suiteKind);
      const previous = suiteUploadsRef.current.get(suite) ?? Promise.resolve();
      const operation = previous
        .then(() => upsertReport(payload))
        .catch(() => undefined)
        .finally(() => {
          pendingUploadsRef.current.delete(key);
        });
      pendingUploadsRef.current.set(key, operation);
      suiteUploadsRef.current.set(suite, operation);
    };

    const maybeUpload = (
      kind: SuiteKind,
      state: {
        status: string;
        waitingForAuth?: boolean;
        verdict?: string;
        result?: { checks?: unknown[]; steps?: unknown[]; durationMs?: number };
      }
    ) => {
      if (
        uploadedRef.current.has(`${kind}:done`) ||
        uploadedRef.current.has(`${kind}:error`)
      ) {
        return;
      }
      const runningKey = runningUploadKey(kind);
      if (state.status === "running" && !uploadedRef.current.has(runningKey)) {
        uploadedRef.current.add(runningKey);
        queueUpload(runningKey, {
          runId,
          suiteKind: kind,
          status: "running",
        });
        return;
      }
      if (state.status === "needs-authorization" || state.waitingForAuth) {
        if (!uploadedRef.current.has(`${kind}:awaiting`)) {
          uploadedRef.current.add(`${kind}:awaiting`);
          queueUpload(`${kind}:awaiting`, {
            runId,
            suiteKind: kind,
            status: "awaiting_authorization",
          });
        }
        return;
      }
      // A suite that ran and found nothing to test (OAuth against a server
      // that needs no auth) settles as "unavailable" WITH a result. It was
      // already uploaded as running, so it must be closed out here too, or
      // the saved report stays "running" forever.
      if (state.status === "unavailable" && state.result) {
        uploadedRef.current.add(`${kind}:done`);
        queueUpload(`${kind}:done`, {
          runId,
          suiteKind: kind,
          status: "completed",
          report: suiteReport(kind, state, snapshotRef.current.oauthUnscored, autofill?.checkIds),
        });
        return;
      }
      if (state.status === "done" || state.status === "error") {
        uploadedRef.current.add(`${kind}:${state.status}`);
        queueUpload(`${kind}:${state.status}`, {
          runId,
          suiteKind: kind,
          status: state.status === "error" ? "failed" : "completed",
          report: suiteReport(kind, state, snapshotRef.current.oauthUnscored, autofill?.checkIds),
        });
      }
    };

    maybeUpload("protocol", protocol);
    maybeUpload("apps", apps);
    maybeUpload("tasks", tasks);
    maybeUpload("events", events);
    maybeUpload("oauth", oauth);
  }, [apps, events, oauth, protocol, tasks, upsertReport, runId]);

  useConformanceHeartbeat(isExecuting ? runId : null);

  useEffect(() => {
    if (!runId || runId!==runIdRef.current || snapshotRef.current.taskRecovery?.detached || isRunning || runVersion === 0 || finalizedRef.current) return;
    const suites = requestedSuitesFor(server, snapshotRef.current);
    const settled = suites.every((kind) =>
      isSettled(snapshotRef.current[kind].status)
    );
    if (!settled) return;
    if (finalizationScheduledRef.current) return;
    finalizationScheduledRef.current = true;
    const uploads = [...pendingUploadsRef.current.values()];
    void Promise.allSettled(uploads).then(() => {
      if (finalizedRef.current) return;
      finalizedRef.current = true;
      void finalizeRun({ runId })
        .then(() => {
          if (runIdRef.current === runId) onSavedRunRef.current?.(runId);
        })
        .catch(() => {
          // The live results stay on screen, but the run is still open. Mark
          // it unfinalized so leaving the page cancels it, or cancel it now if
          // the page left while finalizing.
          if (runIdRef.current !== runId) return;
          if (disposedRef.current && runId !== attachedBackground.current && !snapshotRef.current.taskRecovery?.retained) {
            cancelRunQuietly(cancelRunRef.current, runId);
          } else {
            finalizedRef.current = false;
          }
        });
    });
  }, [finalizeRun, isRunning, runVersion, server, runId]);

  // A run this page started and never finalized is cancelled when the page
  // goes away, instead of staying `running` until the backend sweep marks it
  // `timed_out`. Best effort on tab close, where the request may not leave.
  // A deployment without `cancelRun` rejects the call; the sweep still runs.
  useEffect(() => {
    disposedRef.current = false;
    const cancelIfOpen = () => {
      const openRunId = runIdRef.current;
      if (!openRunId || openRunId === attachedBackground.current || finalizedRef.current || snapshotRef.current.taskRecovery?.retained) return;
      finalizedRef.current = true;
      cancelRunQuietly(cancelRunRef.current, openRunId);
    };
    window.addEventListener("beforeunload", cancelIfOpen);
    return () => {
      window.removeEventListener("beforeunload", cancelIfOpen);
      disposedRef.current = true;
      cancelIfOpen();
    };
  }, []);

  return null;
}
