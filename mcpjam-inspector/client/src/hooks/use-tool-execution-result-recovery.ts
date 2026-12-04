import { delay } from "@ai-sdk/provider-utils";
import { useCallback, useRef, useState } from "react";
import type { ToolExecutionResultResponse } from "@/lib/apis/mcp-tools-api";
import { getToolExecutionResultApi } from "@/lib/apis/mcp-tools-api";
import { useLogger } from "@/hooks/use-logger";
import type { PendingToolExecutionResult } from "@/components/tools/active-elicitation";
import { WebApiError } from "@/lib/apis/web/base";

export type { PendingToolExecutionResult } from "@/components/tools/active-elicitation";

type TerminalToolExecution = Extract<
  ToolExecutionResultResponse,
  {
    status:
      | "completed"
      | "failed"
      | "result_too_large"
      | "result_unavailable";
  }
>;

const RESULT_RETRY_DELAYS_MS = [250, 1_000, 3_000];

export type CompletedToolExecutionHandler = (
  pending: PendingToolExecutionResult,
  response: TerminalToolExecution,
) => void;

export function useToolExecutionResultRecovery(handlerRef: {
  current: CompletedToolExecutionHandler | null;
}) {
  const logger = useLogger("ToolExecutionResultRecovery");
  const loggerRef = useRef(logger);
  loggerRef.current = logger;
  const pending = useRef(new Map<string, PendingToolExecutionResult>());
  const fetching = useRef(new Set<string>());
  const retryAfterSignal = useRef(new Set<string>());
  const completionNotified = useRef(new Set<string>());
  const retryAttempts = useRef(new Map<string, number>());
  const retryControllers = useRef(new Map<string, AbortController>());
  const notificationSignals = useRef(new Map<string, AbortSignal>());
  const [pendingCount, setPendingCount] = useState(0);

  const trackExecution = useCallback(
    (execution: PendingToolExecutionResult) => {
      retryControllers.current.get(execution.executionId)?.abort();
      retryControllers.current.set(execution.executionId, new AbortController());
      pending.current.set(execution.executionId, execution);
      setPendingCount(pending.current.size);
    },
    [],
  );

  const clearExecution = useCallback((executionId: string) => {
    pending.current.delete(executionId);
    retryControllers.current.get(executionId)?.abort();
    retryControllers.current.delete(executionId);
    notificationSignals.current.delete(executionId);
    retryAfterSignal.current.delete(executionId);
    completionNotified.current.delete(executionId);
    retryAttempts.current.delete(executionId);
    setPendingCount(pending.current.size);
  }, []);

  const clearAllExecutions = useCallback(() => {
    for (const controller of retryControllers.current.values()) controller.abort();
    pending.current.clear();
    retryControllers.current.clear();
    notificationSignals.current.clear();
    retryAfterSignal.current.clear();
    completionNotified.current.clear();
    retryAttempts.current.clear();
    setPendingCount(0);
  }, []);

  const retrieve = useCallback(
    async (executionId: string, signal?: AbortSignal, notifiedFinished = false) => {
      if (
        !pending.current.has(executionId) ||
        !retryControllers.current.has(executionId) ||
        !signal ||
        signal.aborted
      )
        return;
      notificationSignals.current.set(executionId, signal);
      if (notifiedFinished) {
        completionNotified.current.add(executionId);
      }
      if (fetching.current.has(executionId)) {
        retryAfterSignal.current.add(executionId);
        return;
      }
      fetching.current.add(executionId);
      const resumeWithCurrentSubscription = () => {
        const retryRequested = retryAfterSignal.current.delete(executionId);
        const currentSignal = notificationSignals.current.get(executionId);
        return (
          retryRequested &&
          pending.current.has(executionId) &&
          retryControllers.current.has(executionId) &&
          currentSignal !== undefined &&
          !currentSignal.aborted
        );
      };
      try {
        while (true) {
          const execution = pending.current.get(executionId);
          const controller = retryControllers.current.get(executionId);
          if (!execution || !controller) return;
          let response:
            | ToolExecutionResultResponse
            | { status: "pending" }
            | null;
          const notifiedSignal = notificationSignals.current.get(executionId);
          const sourceSignal = notifiedSignal?.aborted
            ? signal
            : notifiedSignal ?? signal;
          const readSignal = sourceSignal
            ? AbortSignal.any([sourceSignal, controller.signal])
            : controller.signal;
          try {
            response = await getToolExecutionResultApi(executionId, readSignal);
            if (response === null) response = { status: "result_unavailable" };
          } catch (error) {
            if (readSignal.aborted) {
              if (resumeWithCurrentSubscription()) continue;
              return;
            }
            if (resumeWithCurrentSubscription()) continue;
            const status = error instanceof WebApiError ? error.status : undefined;
            const retryable =
              status === undefined ||
              status === 408 ||
              status === 429 ||
              status >= 500;
            const attempts = retryAttempts.current.get(executionId) ?? 0;
            if (
              retryable &&
              !readSignal.aborted &&
              pending.current.has(executionId) &&
              attempts < RESULT_RETRY_DELAYS_MS.length
            ) {
              retryAttempts.current.set(executionId, attempts + 1);
              try {
                await delay(RESULT_RETRY_DELAYS_MS[attempts], {
                  abortSignal: readSignal,
                });
              } catch {
                if (resumeWithCurrentSubscription()) continue;
                return;
              }
              if (!pending.current.has(executionId)) return;
              if (readSignal.aborted) {
                if (resumeWithCurrentSubscription()) continue;
                return;
              }
              retryAfterSignal.current.delete(executionId);
              continue;
            }
            throw error;
          }
          if (!pending.current.has(executionId)) return;
          if (readSignal.aborted) {
            if (resumeWithCurrentSubscription()) continue;
            return;
          }
          if (response?.status === "pending") {
            if (resumeWithCurrentSubscription()) continue;
            return;
          }
          retryAfterSignal.current.delete(executionId);
          completionNotified.current.delete(executionId);
          retryAttempts.current.delete(executionId);
          notificationSignals.current.delete(executionId);
          controller.abort();
          retryControllers.current.delete(executionId);
          pending.current.delete(executionId);
          setPendingCount(pending.current.size);
          if (
            response?.status === "completed" ||
            response?.status === "failed" ||
            response?.status === "result_too_large" ||
            response?.status === "result_unavailable"
          ) {
            handlerRef.current?.(execution, response);
          }
          return;
        }
      } catch (error) {
        if (!retryControllers.current.has(executionId)) return;
        loggerRef.current.warn(
          "Couldn't retrieve the tool result. The tool may have completed; reconnect to check the existing result.",
          {
            executionId,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      } finally {
        fetching.current.delete(executionId);
        retryAfterSignal.current.delete(executionId);
      }
    },
    [handlerRef],
  );
  const retrievePending = useCallback((signal?: AbortSignal) => {
    for (const executionId of pending.current.keys()) {
      void retrieve(executionId, signal);
    }
  }, [retrieve]);

  const retrieveAfterNotification = useCallback(
    (executionId: string, signal?: AbortSignal) => {
      void retrieve(executionId, signal, true);
    },
    [retrieve],
  );

  return {
    pendingCount,
    trackExecution,
    clearExecution,
    clearAllExecutions,
    retrieve,
    retrieveAfterNotification,
    retrievePending,
  };
}
