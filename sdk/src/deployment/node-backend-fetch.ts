import { sdkTelemetryDisabled } from "../internal/sentry-boundary.js";
import { backendFetch } from "./address.js";
import { isHostedApi } from "./api-privacy.js";

export function nodeApiOptsOut(input: Parameters<typeof fetch>[0]): boolean {
  const raw = input instanceof Request ? input.url : String(input);
  return isHostedApi(raw) && sdkTelemetryDisabled();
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
