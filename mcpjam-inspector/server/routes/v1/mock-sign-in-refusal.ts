/**
 * Run creation's refusal for a mock that asks for sign-in, whichever side
 * refuses first.
 *
 * The backend refuses `testSuites:startTestSuiteRun` with
 * `MOCK_SIGN_IN_REQUIRED` (or `MOCK_SIGN_IN_SCOPES_MISSING`,
 * `MOCK_REAL_ACCOUNT_UNAVAILABLE`) when the person starting the run has no
 * usable sign-in. A hosted launch connects every server before it asks the
 * backend, though, and a mock with no stored sign-in refuses that connect as
 * an OAuth challenge at its hosted address. Both answer the same v1 error, the
 * one an unbranched backend refusal already gets: 400 `VALIDATION_ERROR` with
 * the backend's message and its code in `details.code`, plus the backend's own
 * details (`mockId`, `mockName`, ...), so a caller can send the person to sign
 * in.
 */
import { MOCK_ROUTE_PREFIX } from "../../../shared/mock-address.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";

const MOCK_RUN_REFUSAL_CODES = new Set([
  "MOCK_SIGN_IN_REQUIRED",
  "MOCK_SIGN_IN_SCOPES_MISSING",
  "MOCK_REAL_ACCOUNT_UNAVAILABLE",
]);

/** The backend's sentence for `MOCK_SIGN_IN_REQUIRED` (`mockSignInRuns.lib.ts`). */
const signInRequiredMessage = (mockName: string) =>
  `Sign in to ${mockName} once so runs can use it. Each run signs in as the person who starts it.`;

/** Whether `url` is the hosted address of the mock with this id (D16). */
function isMockHostedAddress(url: string, mockId: string): boolean {
  try {
    return new URL(url).pathname.endsWith(
      `${MOCK_ROUTE_PREFIX}/${encodeURIComponent(mockId)}`,
    );
  } catch {
    return false;
  }
}

/**
 * A launch's connect refused because a mock with sign-in has none stored for
 * the caller, answered as the backend's `MOCK_SIGN_IN_REQUIRED`; else
 * `undefined`. Only a mock with sign-in is authorized at its hosted address,
 * and a mock's server id is its mock id, so the address identifies it.
 */
export function mockSignInRunRefusal(
  error: unknown,
): WebRouteError | undefined {
  if (!(error instanceof WebRouteError)) return undefined;
  if (error.code !== ErrorCode.UNAUTHORIZED) return undefined;
  const { oauthRequired, serverId, serverName, serverUrl } =
    error.details ?? {};
  if (oauthRequired !== true || typeof serverId !== "string") return undefined;
  if (typeof serverUrl !== "string") return undefined;
  if (!isMockHostedAddress(serverUrl, serverId)) return undefined;
  const mockName =
    typeof serverName === "string" && serverName ? serverName : serverId;
  return new WebRouteError(
    400,
    ErrorCode.VALIDATION_ERROR,
    signInRequiredMessage(mockName),
    { code: "MOCK_SIGN_IN_REQUIRED", mockId: serverId, mockName },
  );
}

/** Rethrows a launch's connect refusal for a mock's sign-in as the run refusal. */
export function rethrowMockSignInRunRefusal(error: unknown): never {
  throw mockSignInRunRefusal(error) ?? error;
}

/**
 * The backend's own mock run refusal with its details kept (the generic
 * structured branch keeps only the code); else `undefined`.
 */
export function backendMockRunRefusal(
  code: string | undefined,
  message: string | undefined,
  data: unknown,
): WebRouteError | undefined {
  const trimmed = code?.trim();
  if (!trimmed || !MOCK_RUN_REFUSAL_CODES.has(trimmed) || !message?.trim()) {
    return undefined;
  }
  const raw = (data as { details?: unknown } | null)?.details;
  const details: Record<string, unknown> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      const strings =
        Array.isArray(value) && value.every((v) => typeof v === "string");
      if (typeof value === "string" || strings) details[key] = value;
    }
  }
  return new WebRouteError(400, ErrorCode.VALIDATION_ERROR, message.trim(), {
    ...details,
    code: trimmed,
  });
}
