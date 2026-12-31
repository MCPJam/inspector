import { sdkTelemetryDisabled } from "../internal/sentry-boundary.js";
import { backendFetch, MCPJAM_CLOUD_BASE_URL } from "./address.js";

export function nodeApiOptsOut(input: Parameters<typeof fetch>[0]): boolean {
  const raw = input instanceof Request ? input.url : String(input);
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (url.origin === MCPJAM_CLOUD_BASE_URL ||
      url.origin === "https://staging.mcpjam.com") &&
    (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) &&
    sdkTelemetryDisabled()
  );
}

/**
 * @internal Keep this in the same Node bundle as withCliTelemetryPolicy.
 * Each SDK entry has its own async context. A client can outlive a command,
 * and a retry can run after the user has changed their preference.
 */
export function nodeBackendFetch(fetchImpl?: typeof fetch): typeof fetch {
  const send = backendFetch(fetchImpl);
  return (input, init) => {
    if (!nodeApiOptsOut(input)) return send(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    );
    headers.set("DNT", "1");
    return send(input, { ...init, headers });
  };
}
