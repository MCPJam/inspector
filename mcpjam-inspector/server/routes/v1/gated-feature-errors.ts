/**
 * How a backend refusal of a flag-gated feature becomes a public error, for the
 */
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { convexErrorData, translateConvexWriteError } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";

/** A refusal that says the feature's flag is off, answered as 403 with the backend's own message. */
function flagRefusal(error: unknown): WebRouteError | undefined {
  const data = convexErrorData(error);
  const code = typeof data?.code === "string" ? data.code : "";
  const given = typeof data?.message === "string" && data.message.trim() ? data.message : undefined;
  if (code.endsWith("FLAG_OFF")) {
    const message =
      given ?? "This feature is turned off for this account. Ask an MCPJam admin to turn it on, then try again.";
    return new WebRouteError(403, ErrorCode.FORBIDDEN, message, { code });
  }
  return undefined;
}

export function gatedReadError(error: unknown, resource: string, scope: string): WebRouteError {
  return (
    flagRefusal(error) ??
    translateConvexReadError(error, { scope, notFoundMessage: `${resource} not found`, redactedIsRefusal: true })
  );
}

export function gatedWriteError(error: unknown, resource: string): WebRouteError {
  return (
    flagRefusal(error) ??
    translateConvexWriteError(error, { resource, fallbackMessage: `${resource} write rejected` })
  );
}

/** A Convex document as the public API shows it: `id` for `_id`, no creation time. */
export function publicDoc<T extends Record<string, unknown>>(
  doc: T
): Omit<T, "_id" | "_creationTime"> & { id: string } {
  const { _id, _creationTime: _unused, ...rest } = doc;
  return { id: String(_id), ...rest };
}
