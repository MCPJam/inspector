import { useCallback, useRef } from "react";
import { ElicitationDialog } from "@/components/ElicitationDialog";
import type { DialogElicitation } from "@/components/ToolsTab";
import type { TaskElicitationOwner } from "@/lib/apis/mcp-tasks-api";
import { usePlaygroundElicitation } from "@/hooks/use-task-elicitation";
import { toast } from "sonner";
import { WebApiError } from "@/lib/apis/web/base";

export function PlaygroundLocalElicitation({
  enabled,
  activeOwners,
  chatSessionIds,
}: {
  enabled: boolean;
  activeOwners: readonly TaskElicitationOwner[];
  chatSessionIds: readonly string[];
}) {
  const { elicitation, isResponding, respond } = usePlaygroundElicitation(
    activeOwners,
    chatSessionIds,
    enabled,
  );
  const responseInFlight = useRef(false);
  const dialogRequest: DialogElicitation | null = elicitation
    ? {
        requestId: elicitation.requestId,
        message: elicitation.message,
        schema: elicitation.schema as Record<string, unknown> | undefined,
        timestamp: elicitation.timestamp,
        origin: "legacy-request",
      }
    : null;

  const handleResponse = useCallback(
    async (
      action: "accept" | "decline" | "cancel",
      content?: Record<string, unknown>,
    ) => {
      if (responseInFlight.current) return;
      responseInFlight.current = true;
      try {
        await respond(action, content);
      } catch (error) {
        toast.error(
          error instanceof WebApiError && error.status === 404
            ? "This form expired. Send your message again to open a new form."
            : "Couldn't send the response. Try again.",
        );
      } finally {
        responseInFlight.current = false;
      }
    },
    [respond],
  );

  return (
    <ElicitationDialog
      elicitationRequest={dialogRequest}
      onResponse={handleResponse}
      loading={isResponding}
    />
  );
}
