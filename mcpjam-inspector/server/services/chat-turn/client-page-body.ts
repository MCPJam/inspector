import type { ClientPageStamp } from "@/shared/client-page-version";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

/** The backend's bounds on a stamp, so one this route keeps is never dropped at ingest. */
const MAX_VERSION_LENGTH = 64;
const MAX_BUNDLE_LENGTH = 128;

function bounded(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

/**
 * The client page a study turn was drawn on (`body.clientPage`), sent by the
 * study page from a session that kept `client-page-user-testing` on. Only the
 * browser knows which page it drew, so the turn keeps the page's own stamp,
 * checked at the route boundary like `body.eventAtTurn`: a malformed one is a
 * 400 before the turn runs, and a valid one comes back with nothing else the
 * request put beside it.
 */
export function clientPageFromBody(
  input: unknown,
): ClientPageStamp | undefined {
  if (input === undefined || input === null) return undefined;
  const stamp = typeof input === "object" ? input : {};
  const version = "version" in stamp ? stamp.version : undefined;
  const bundle = "bundle" in stamp ? stamp.bundle : undefined;
  if (
    !bounded(version, MAX_VERSION_LENGTH) ||
    !bounded(bundle, MAX_BUNDLE_LENGTH)
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `clientPage needs a version of 1 to ${MAX_VERSION_LENGTH} characters and a bundle of 1 to ${MAX_BUNDLE_LENGTH}.`,
    );
  }
  return { version, bundle };
}
