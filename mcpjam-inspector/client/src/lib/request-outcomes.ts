import { STRICT_COUNT_MAX } from "@/shared/posthog-project";
import type { ChatRequestLocation } from "@/shared/strict-posthog";
import { track } from "./analytics";

type Finish = {
  isAbort: boolean;
  isError: boolean;
  isDisconnect: boolean;
  finishReason?: string;
  streamed?: boolean;
};

type ToolReply = {
  status?: string | number;
  result?: { isError?: boolean; content?: unknown };
  error?: string;
  authChallenge?: unknown;
  insufficientScope?: unknown;
};

// One request can include a transparent retry. Each follow-up request after
// a tool or approval has its own start, independent of the Send button.
function timer() {
  const start = Date.now();
  let sent = false;
  return () => {
    if (sent) return;
    sent = true;
    return Math.min(STRICT_COUNT_MAX, Math.max(0, Date.now() - start));
  };
}

export function startChatRequest(location: ChatRequestLocation = "chat_tab") {
  const duration = timer();
  track("chat_request_started", { location });
  return (finish: Finish, status?: number) => {
    const duration_ms = duration();
    if (duration_ms === undefined) return;
    const reason = finish.isAbort
      ? "aborted"
      : finish.isDisconnect
        ? "disconnect"
        : status !== undefined && status >= 400
          ? "http"
          : finish.isError || finish.finishReason === "error"
            ? finish.streamed || status !== undefined
              ? "stream"
              : "network"
            : "none";
    track("chat_request_outcome", {
      location,
      outcome: finish.isAbort
        ? "stopped"
        : reason === "none"
          ? "finished"
          : "failed",
      reason,
      duration_ms,
      ...(status !== undefined && status >= 100 && status <= 599
        ? { http_status: status }
        : {}),
    });
  };
}

function toolReason(reply?: ToolReply) {
  if (!reply) return "exception";
  if (reply.status === "cancelled") return "cancelled";
  if (reply.authChallenge || reply.insufficientScope) return "sign_in";
  if (reply.status === "task_created") return "task";
  if (reply.status === "elicitation_required") return "elicitation";
  if (reply.status !== "completed") return "request_error";
  return reply.result?.isError ? "tool_error" : "none";
}

export function startToolRequest() {
  const duration = timer();
  track("tool_request_started", { location: "tools_tab" });
  return (reply?: ToolReply) => {
    const duration_ms = duration();
    if (duration_ms === undefined) return;
    const reason = toolReason(reply);
    track("tool_request_outcome", {
      location: "tools_tab",
      outcome:
        reason === "cancelled"
          ? "stopped"
          : reason === "task" || reason === "elicitation"
            ? "pending"
            : reason === "none"
              ? "finished"
              : "failed",
      reason,
      duration_ms,
      ...(typeof reply?.status === "number" &&
      Number.isInteger(reply.status) &&
      reply.status >= 100 &&
      reply.status <= 599
        ? { http_status: reply.status }
        : {}),
    });
  };
}
