import { isRetryableQueueRefusal } from "./server-check-refusal";
import type {
  ConnectFailureError,
  ConnectFailureOrigin,
} from "@/shared/connect-failure";

// Only the Inspector response readers can stamp these. The hosted error
// mapper preserves them on spread, but JSON cannot supply or serialize them.
const verifiedOrigin = Symbol("connection failure origin");
const verifiedTransport = Symbol("MCP transport response");

export function hasMcpTransportResponse(
  error?: ConnectFailureError & { [verifiedTransport]?: true },
): boolean {
  return error?.[verifiedTransport] === true;
}

export function connectionOrigin(
  error?: ConnectFailureError & { [verifiedOrigin]?: ConnectFailureOrigin },
): ConnectFailureOrigin {
  return error?.[verifiedOrigin] ?? "unknown";
}

export function stampConnectionOrigin(
  path: string,
  response: Response,
  error: ConnectFailureError | Error,
  routeCode?: unknown,
): true | undefined {
  if (response.ok || response.redirected) return;
  const hosted = path === "/api/web/servers/validate";
  if (
    !hosted &&
    path !== "/api/mcp/connect" &&
    path !== "/api/mcp/servers/reconnect"
  )
    return;
  // webErrorFromRoute sends its effective decision even when hosted 500s
  // lose their diagnostics. Never infer MCPJam ownership from a JSON field.
  const verdict = response.headers?.get?.("x-mcpjam-error-origin");
  if (hosted && verdict === "mcpjam") {
    // Only the queue's exact status, reason and route code can extend this
    // verdict to a 429. A token-refresh wait or upstream 429 is different.
    const confirmed =
      error instanceof Error && isRetryableQueueRefusal(error)
        ? response.status === error.status &&
          routeCode === (error.status === 429 ? "RATE_LIMITED" : "INTERNAL_ERROR")
        : response.status >= 500;
    if (confirmed) {
      Object.assign(error, { [verifiedOrigin]: "mcpjam" });
      return true;
    }
  }
  if (error instanceof Error) return;
  // mapTargetServerError reserves this code for an HTTP answer from the
  // MCP transport. A 424 alone can also mean a different dependency failed.
  if (hosted && response.status === 424 && routeCode === "UPSTREAM_HTTP_ERROR") {
    Object.assign(error, { [verifiedTransport]: true });
  }
  const origin = error.connectFailure?.origin;
  if (origin === "network" || origin === "user_server") {
    Object.assign(error, { [verifiedOrigin]: origin });
  }
}

// A failed hosted response can carry the trusted origin header even when
// there was no normalized JSON block to stamp in the response reader.
export function inheritConnectionOrigin(
  source: Error & { [verifiedOrigin]?: ConnectFailureOrigin },
  target: ConnectFailureError,
): ConnectFailureError {
  if (source[verifiedOrigin])
    Object.assign(target, { [verifiedOrigin]: source[verifiedOrigin] });
  return target;
}
