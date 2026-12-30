import type {
  ConnectFailureError,
  ConnectFailureOrigin,
} from "@/shared/connect-failure";

// Only the Inspector response readers can stamp this. Object spread in the
// hosted error mapper preserves it, but JSON cannot supply or serialize it.
const verifiedOrigin = Symbol("connection failure origin");

export function connectionOrigin(
  error?: ConnectFailureError & { [verifiedOrigin]?: ConnectFailureOrigin },
): ConnectFailureOrigin {
  return error?.[verifiedOrigin] ?? "unknown";
}

export function stampConnectionOrigin(
  path: string,
  response: Response,
  error: ConnectFailureError | Error,
): void {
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
  if (hosted && verdict === "mcpjam" && response.status >= 500) {
    Object.assign(error, { [verifiedOrigin]: "mcpjam" });
    return;
  }
  if (error instanceof Error) return;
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
