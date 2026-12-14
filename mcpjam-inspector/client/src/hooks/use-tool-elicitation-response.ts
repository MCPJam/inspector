import { useCallback, useRef, useState } from "react";
import type { ElicitResult } from "@modelcontextprotocol/client";
import {
  matchesElicitationExecution,
  type ActiveElicitation,
  type ElicitationExecutionIdentity,
} from "@/components/tools/active-elicitation";
import type { ToolExecutionResponse } from "@/lib/apis/mcp-tools-api";
import { respondToElicitationApi } from "@/lib/apis/mcp-tools-api";
import type { useLogger } from "@/hooks/use-logger";
import { trackToolCallCompleted } from "@/lib/tool-call-telemetry";

export type ElicitationResponseHandler = (
  response: ToolExecutionResponse,
  elicitation: ActiveElicitation,
) => void;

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
    useRef<ElicitationExecutionIdentity | null>(null);

  const markRecoveredTerminalResult = useCallback(
    (execution: ElicitationExecutionIdentity) => {
      const active = activeElicitationRef.current;
      if (
        loadingRequestIdRef.current !== execution.requestId ||
        !matchesElicitationExecution(active, execution) ||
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
      const hasRecoveredTerminalResult = () =>
        matchesElicitationExecution(
          recoveredTerminalExecutionRef.current,
          elicitation,
        );
      const isCurrentElicitation = () => {
        const active = activeElicitationRef.current;
        return (
          active?.executionId === elicitation.executionId &&
          active.requestId === elicitation.requestId &&
          elicitation.executionGeneration === executionGenerationRef.current
        );
      };
      // Once the handler runs, the call is reported; a later throw in it is
      // not a second call.
      let responded = false;
      try {
        const content = normalizeContent(parameters);
        const response = await respondToElicitationApi(
          elicitation.executionId,
          elicitation.requestId,
          action === "accept" && content ? { action, content } : { action },
        );
        const isTaskCreated =
          "status" in response && response.status === "task_created";
        if (!isTaskCreated && !isCurrentElicitation()) {
          return;
        }
        if ("error" in response && hasRecoveredTerminalResult()) return;
        if (
          "error" in response &&
          (response.status === 404 || response.status === 410)
        ) {
          responded = true;
          trackToolCallCompleted({
            source: "tools_tab",
            isError: true,
            toolCallId: elicitation.executionId,
          });
          setExpired(true);
          return;
        }
        responded = true;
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
        if (!responded) {
          trackToolCallCompleted({
            source: "tools_tab",
            isError: true,
            toolCallId: elicitation.executionId,
          });
        }
        if (isCurrentElicitation() && !hasRecoveredTerminalResult()) {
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
