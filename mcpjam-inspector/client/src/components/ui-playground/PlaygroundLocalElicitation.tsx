import { useCallback, useRef } from "react";
import { ElicitationDialog } from "@/components/ElicitationDialog";
import type { DialogElicitation } from "@/components/ToolsTab";
import { useTaskElicitation } from "@/hooks/use-task-elicitation";
import { toast } from "sonner";

export function PlaygroundLocalElicitation({
  enabled,
}: {
  enabled: boolean;
}) {
  const { elicitation, isResponding, respond } = useTaskElicitation(
    enabled,
    "playground",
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
      } catch {
        if (elicitation) toast.error("Couldn't send the response. Try again.");
      } finally {
        responseInFlight.current = false;
      }
    },
    [elicitation, respond],
  );

  return (
    <ElicitationDialog
      elicitationRequest={dialogRequest}
      onResponse={handleResponse}
      loading={isResponding}
    />
  );
}
