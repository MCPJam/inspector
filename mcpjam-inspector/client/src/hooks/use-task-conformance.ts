import { useCallback, useEffect } from "react";
import type { McpProtocolVersion } from "@mcpjam/sdk/browser";
import type { TaskRecovery } from "./task-conformance-recovery";
import type { ConformanceRunBudget } from "@/lib/apis/mcp-conformance-api";
import {
  suiteErrorMessage,
  verdictOf,
  type TasksSuiteState,
} from "./conformance-suite-state";
import {
  runTaskConformanceGroups,
  timeoutSnapshot,
  type TaskRunState,
} from "./run-task-conformance-groups";

export function useTaskConformance({
  serverName,
  taskRecovery,
  resetStates,
  isRunActive,
  runBudget,
  setTasks,
  resume,
  startDeadline,
}: {
  serverName: string;
  taskRecovery: TaskRecovery;
  resetStates: (name: string) => number;
  isRunActive: (token: number, name: string) => boolean;
  runBudget: () => ConformanceRunBudget;
  setTasks: (state: TasksSuiteState) => void;
  resume: (version?: McpProtocolVersion) => number;
  startDeadline: (seconds: number, deadline: number) => void;
}) {
  const runTasks = useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runTaskConformanceGroups>[1],
      restored?: TaskRunState,
    ) => {
      if (!isRunActive(runToken, serverName)) return;
      setTasks({ status: "running" });
      try {
        const session = await taskRecovery.session(
          runBudget().signal,
          restored,
        );
        const result = await runTaskConformanceGroups(
          serverName,
          options,
          () => isRunActive(runToken, serverName),
          runBudget,
          session,
        );
        if (result) await taskRecovery.finish();
        if (!result || !isRunActive(runToken, serverName)) return;
        setTasks({ status: "done", result, verdict: verdictOf(result) });
      } catch (err) {
        if (!isRunActive(runToken, serverName)) return;
        setTasks({ status: "error", error: suiteErrorMessage(err) });
      }
    },
    [isRunActive, runBudget, taskRecovery, setTasks],
  );

  // Reset and restore belong to the same target. A new run invalidates
  // pending reads inside TaskRecovery before a response can take over.
  useEffect(() => {
    const token = resetStates(serverName);
    const controller = new AbortController();
    async function restore() {
      const state = await taskRecovery.restore(controller.signal);
      if (
        !state ||
        controller.signal.aborted ||
        !isRunActive(token, serverName)
      )
        return;
      const run = resume(state.options.protocolVersion);
      const preview = timeoutSnapshot(state, serverName);
      taskRecovery.preview = preview;
      if (state.deadline <= Date.now()) {
        taskRecovery.retained = false;
        setTasks({
          status: "done",
          result: preview,
          verdict: verdictOf(preview),
        });
        return;
      }
      startDeadline(state.seconds, state.deadline);
      await runTasks(run, serverName, state.options, state);
    }
    void restore().catch((error) => {
      if (!controller.signal.aborted && isRunActive(token, serverName)) {
        setTasks({ status: "error", error: suiteErrorMessage(error) });
      }
    });
    return () => controller.abort();
  }, [
    serverName,
    taskRecovery,
    resetStates,
    resume,
    startDeadline,
    runTasks,
    setTasks,
    isRunActive,
  ]);
  return runTasks;
}
