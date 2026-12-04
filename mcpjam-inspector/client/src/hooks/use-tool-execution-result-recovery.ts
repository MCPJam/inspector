import { useCallback, useRef, useState } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import type { ToolExecutionResponse } from "@/lib/apis/mcp-tools-api";
import { getToolExecutionResultApi } from "@/lib/apis/mcp-tools-api";
import { useLogger } from "@/hooks/use-logger";

export type PendingToolExecutionResult = {
  executionGeneration: number;
  toolName: string;
  scope?: string;
  outputSchema?: Tool["outputSchema"];
};

type TerminalToolExecution = Extract<
  ToolExecutionResponse,
  { status: "completed" | "failed" }
>;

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
  const retryAfterNotification = useRef(new Set<string>());
  const [pendingCount, setPendingCount] = useState(0);

  const trackExecution = useCallback(
    (executionId: string, execution: PendingToolExecutionResult) => {
      pending.current.set(executionId, execution);
      setPendingCount(pending.current.size);
    },
    [],
  );

  const clearExecution = useCallback((executionId: string) => {
    pending.current.delete(executionId);
    setPendingCount(pending.current.size);
  }, []);

  const retrieve = useCallback(
    async (executionId: string, notifiedFinished = false) => {
      const execution = pending.current.get(executionId);
      if (!execution) return;
      if (fetching.current.has(executionId)) {
        if (notifiedFinished) retryAfterNotification.current.add(executionId);
        return;
      }
      fetching.current.add(executionId);
      try {
        while (true) {
          let response;
          try {
            response = await getToolExecutionResultApi(executionId);
          } catch (error) {
            if (retryAfterNotification.current.delete(executionId)) continue;
            throw error;
          }
          if (response?.status === "pending") {
            if (retryAfterNotification.current.delete(executionId)) continue;
            return;
          }
          retryAfterNotification.current.delete(executionId);
          pending.current.delete(executionId);
          setPendingCount(pending.current.size);
          if (
            response?.status === "completed" ||
            response?.status === "failed"
          ) {
            handlerRef.current?.(execution, response);
          }
          return;
        }
      } catch (error) {
        loggerRef.current.warn("Could not retrieve a completed tool result", {
          executionId,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        fetching.current.delete(executionId);
        retryAfterNotification.current.delete(executionId);
      }
    },
    [handlerRef],
  );

  const retrievePending = useCallback(() => {
    for (const executionId of pending.current.keys()) {
      void retrieve(executionId);
    }
  }, [retrieve]);

  const retrieveAfterNotification = useCallback(
    (executionId: string) => {
      void retrieve(executionId, true);
    },
    [retrieve],
  );

  return {
    pendingCount,
    trackExecution,
    clearExecution,
    retrieve,
    retrieveAfterNotification,
    retrievePending,
  };
}
