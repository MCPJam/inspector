import { useCallback, useRef, useState } from "react";
import type { ElicitResult } from "@modelcontextprotocol/client";
import type { ActiveElicitation } from "@/components/tools/active-elicitation";
import type { ToolExecutionResponse } from "@/lib/apis/mcp-tools-api";
import { respondToElicitationApi } from "@/lib/apis/mcp-tools-api";
import type { useLogger } from "@/hooks/use-logger";

export type ElicitationResponseHandler = (
  response: ToolExecutionResponse,
  elicitation: ActiveElicitation,
) => void;

type RecoveredTerminalExecution = Pick<
  ActiveElicitation,
  "executionId" | "requestId" | "executionGeneration"
>;

function normalizeContent(
  parameters?: Record<string, unknown>,
): ElicitResult["content"] | undefined {
  if (!parameters) return undefined;
  const content: ElicitResult["content"] = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      content[key] = value;
    } else if (
      Array.isArray(value) &&
      value.every((entry): entry is string => typeof entry === "string")
    ) {
      content[key] = value;
    } else if (value !== undefined) {
      content[key] = JSON.stringify(value);
    }
  }
  return content;
}

export function useToolElicitationResponse({
  activeElicitationRef,
  executionGenerationRef,
  handlerRef,
  clearExecution,
  setExpired,
  setError,
  logger,
}: {
  activeElicitationRef: { current: ActiveElicitation | null };
  executionGenerationRef: { current: number };
  handlerRef: { current: ElicitationResponseHandler | null };
  clearExecution: (executionId: string) => void;
  setExpired: (expired: boolean) => void;
  setError: (error: string) => void;
  logger: ReturnType<typeof useLogger>;
}) {
  const [loading, setLoading] = useState(false);
  const loadingRequestIdRef = useRef<string | null>(null);
  const recoveredTerminalExecutionRef =
    useRef<RecoveredTerminalExecution | null>(null);

  const markRecoveredTerminalResult = useCallback(
    (execution: RecoveredTerminalExecution) => {
      const active = activeElicitationRef.current;
      if (
        loadingRequestIdRef.current !== execution.requestId ||
        !active ||
        active.executionId !== execution.executionId ||
        active.requestId !== execution.requestId ||
        active.executionGeneration !== execution.executionGeneration ||
        executionGenerationRef.current !== execution.executionGeneration
      ) {
        return;
      }
      recoveredTerminalExecutionRef.current = execution;
    },
    [activeElicitationRef, executionGenerationRef],
  );

  const respond = useCallback(
    async (
      action: "accept" | "decline" | "cancel",
      parameters?: Record<string, unknown>,
    ) => {
      const elicitation = activeElicitationRef.current;
      if (!elicitation) {
        logger.warn("Cannot handle elicitation response: no active request");
        return;
      }

      loadingRequestIdRef.current = elicitation.requestId;
      setLoading(true);
      const hasRecoveredTerminalResult = () => {
        const recovered = recoveredTerminalExecutionRef.current;
        return (
          recovered?.executionId === elicitation.executionId &&
          recovered.requestId === elicitation.requestId &&
          recovered.executionGeneration === elicitation.executionGeneration
        );
      };
      try {
        const content = normalizeContent(parameters);
        const response = await respondToElicitationApi(
          elicitation.executionId,
          elicitation.requestId,
          action === "accept" && content ? { action, content } : { action },
        );
        const latest = activeElicitationRef.current;
        const isTaskCreated =
          "status" in response && response.status === "task_created";
        if (
          !isTaskCreated &&
          (latest?.executionId !== elicitation.executionId ||
            latest.requestId !== elicitation.requestId ||
            elicitation.executionGeneration !== executionGenerationRef.current)
        ) {
          return;
        }
        if ("error" in response && hasRecoveredTerminalResult()) return;
        if (
          "error" in response &&
          (response.status === 404 || response.status === 410)
        ) {
          setExpired(true);
          return;
        }
        handlerRef.current?.(response, elicitation);
        if (
          ("status" in response && response.status === "completed") ||
          ("terminalExecutionFailure" in response &&
            response.terminalExecutionFailure === true)
        ) {
          clearExecution(elicitation.executionId);
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Couldn't send the response. Reconnect to retry.";
        logger.error("Error responding to elicitation", {
          requestId: elicitation.requestId,
          action,
          error: message,
        });
        if (
          activeElicitationRef.current?.executionId ===
            elicitation.executionId &&
          activeElicitationRef.current.requestId === elicitation.requestId &&
          elicitation.executionGeneration === executionGenerationRef.current &&
          !hasRecoveredTerminalResult()
        ) {
          setError(message);
        }
      } finally {
        if (loadingRequestIdRef.current === elicitation.requestId) {
          loadingRequestIdRef.current = null;
          setLoading(false);
        }
      }
    },
    [
      activeElicitationRef,
      clearExecution,
      executionGenerationRef,
      handlerRef,
      logger,
      setError,
      setExpired,
    ],
  );

  const resetLoading = useCallback((requestId?: string) => {
    if (requestId && loadingRequestIdRef.current !== requestId) return;
    loadingRequestIdRef.current = null;
    setLoading(false);
  }, []);

  return { loading, respond, resetLoading, markRecoveredTerminalResult };
}
