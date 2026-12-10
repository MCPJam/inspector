import { useCallback, useRef, useState } from "react";
import { ElicitationDialog } from "@/components/ElicitationDialog";
import type { DialogElicitation } from "@/components/ToolsTab";
import { toast } from "sonner";
import { WebApiError } from "@/lib/apis/web/base";
import type { LocalPlaygroundElicitationRequest } from "@/shared/local-playground-elicitation";

export function PlaygroundLocalElicitation({
  requests,
  respond,
}: {
  requests: readonly LocalPlaygroundElicitationRequest[];
  respond: (
    request: LocalPlaygroundElicitationRequest,
    action: "accept" | "decline" | "cancel",
    content?: Record<string, unknown>,
  ) => Promise<void>;
}) {
  const elicitation = requests[0] ?? null;
  const [isResponding, setIsResponding] = useState(false);
  const responseInFlight = useRef(false);
  const dialogRequest: DialogElicitation | null = elicitation
    ? {
        requestId: elicitation.requestId,
        serverId: elicitation.serverId,
        message: elicitation.message,
        schema: elicitation.schema as Record<string, unknown> | undefined,
        timestamp: elicitation.timestamp,
        origin: elicitation.origin ?? "legacy-request",
      }
    : null;

  const handleResponse = useCallback(
    async (
      action: "accept" | "decline" | "cancel",
      content?: Record<string, unknown>,
    ) => {
      if (responseInFlight.current) return;
      responseInFlight.current = true;
      setIsResponding(true);
      try {
        if (elicitation) await respond(elicitation, action, content);
      } catch (error) {
        toast.error(
          error instanceof WebApiError && error.status === 404
            ? "This form expired. Send your message again to open a new form."
            : "Couldn't send the response. Try again.",
        );
      } finally {
        setIsResponding(false);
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
      standardMrtr={elicitation?.origin === "mrtr"}
    />
  );
}
