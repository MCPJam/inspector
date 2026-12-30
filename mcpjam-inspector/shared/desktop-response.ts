import type { DesktopOperation } from "./desktop-operation.js";

type Observe = (
  operation: DesktopOperation["operation"],
  outcome: DesktopOperation["outcome"],
  durationMs: number,
) => void;
let observer: Observe | undefined;
export function observeDesktopResponses(handler: Observe) {
  observer = handler;
  return () => {
    if (observer === handler) observer = undefined;
  };
}

const operations = new Map<string, DesktopOperation["operation"]>([
  ["/api/mcp/connect", "embedded.connect"],
  ["/api/mcp/tools/list", "embedded.tools.list"],
  ["/api/mcp/tools/execute", "embedded.tools.execute"],
  ["/api/mcp/chat", "embedded.chat"],
  ["/api/mcp/chat-v2", "embedded.chat"],
]);

// The transport may complete successfully with a tool error in its body.
// Product outcomes stay separate. Never inspect the body or the request URL.
export function recordDesktopResponse(
  route: string,
  status: number,
  durationMs: number,
  stream?: "completed" | "aborted" | "errored",
) {
  if (!observer) return;
  const operation = operations.get(route);
  if (!operation) return;
  const outcome =
    stream === "aborted" || status === 499
      ? "cancelled"
      : stream === "errored"
        ? "failed"
        : status === 408 || status === 504
          ? "timeout"
          : status >= 500
            ? "server_error"
            : status >= 400
              ? "client_error"
              : "ok";
  observer(operation, outcome, durationMs);
}
