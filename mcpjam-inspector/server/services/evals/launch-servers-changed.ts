import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

/**
 * The backend's refusal of a keyed launch that replays a credit-refused one
 * after the suite's servers changed, as a 409. No run was started. `details`
 * keeps the servers each launch resolved, so the caller can see what moved.
 * Null for anything else, so a real fault stays a fault.
 */
export function launchServersChangedError(
  error: unknown,
): WebRouteError | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { code, message, details } = data as {
    code?: unknown;
    message?: unknown;
    details?: { before?: unknown; after?: unknown } | null;
  };
  if (code !== "LAUNCH_SERVERS_CHANGED") return null;
  return new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    typeof message === "string" && message.trim()
      ? message
      : "This suite's servers changed since the launch this replays was refused, so nothing was started. Launch again with a new idempotency key.",
    {
      reason: code,
      before: details?.before ?? null,
      after: details?.after ?? null,
    },
  );
}
