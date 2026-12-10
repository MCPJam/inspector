/**
 * A climb round's sign-in checks. A round measures a change to what the mock
 * lists or returns, so a fault that is on, or a sign-in that changed since the
 * baseline round, breaks it for other reasons. The platform refuses both when
 * the round registers, which is after its run started and spent; these checks
 * refuse them before the run starts, with the same codes and messages.
 *
 * A run's own sign-in refusals get no check here: run creation refuses them
 * before anything is spent. When one comes back, the round's error gains the
 * link to the climb page, where the person signs in.
 */
import { PlatformApiError, isPlatformApiError } from "./errors.js";
import {
  DEFAULT_MCPJAM_APP_ORIGIN,
  PROJECT_DEEP_LINK_PARAM,
} from "./permalinks.js";
import type { PlatformClimbRead } from "./climb-types.js";

/** Run creation's refusals for a mock whose sign-in the person must fix. */
export const MOCK_RUN_SIGN_IN_REFUSALS: readonly string[] = [
  "MOCK_SIGN_IN_REQUIRED",
  "MOCK_SIGN_IN_SCOPES_MISSING",
  "MOCK_REAL_ACCOUNT_UNAVAILABLE",
];

type Mock = { id: string; name: string };
type RoundIds = { projectId: string; climbId: string; mockId: string };

/** A refusal callers tell apart by `details.code`, as the platform's own. */
export function climbRefusal(
  code: string,
  message: string,
  details: Record<string, unknown>
): PlatformApiError {
  return new PlatformApiError(message, "VALIDATION_ERROR", {
    status: 0,
    details: { code, ...details },
  });
}

/**
 * Refuse a round on `mock`, in the platform's order: `CLIMB_MOCK_FAULTS_ON`,
 * then `CLIMB_SIGN_IN_CHANGED`. `read` is the climb read with this mock; a
 * platform that shows no mock in it is left to refuse at registration.
 */
export function assertClimbRoundSignIn(
  read: PlatformClimbRead,
  mock: Mock
): void {
  const signIn = read.mock?.id === mock.id ? read.mock.signIn : undefined;
  if (!signIn) return;
  const named = { mockId: mock.id, mockName: mock.name };
  const faults = signIn.faultsOn;
  if (faults.length > 0) {
    throw climbRefusal(
      "CLIMB_MOCK_FAULTS_ON",
      `The mock has faults on (${faults.join(", ")}). They break rounds for reasons other than your change. Turn them off, then submit the round again.`,
      { ...named, faults }
    );
  }
  if (signIn.differsFromBaseline) {
    throw climbRefusal(
      "CLIMB_SIGN_IN_CHANGED",
      "This version changes how the mock asks for sign-in from the baseline round's version. A round changes what the server lists or returns, not how clients sign in. Undo the sign-in change, then submit the round again.",
      named
    );
  }
}

/** The climb page with the mock's sign-in in front, in the climb's project. */
export function climbSignInUrl({
  projectId,
  climbId,
  mockId,
}: RoundIds): string {
  const url = new URL(
    `/climbs/${encodeURIComponent(climbId)}`,
    DEFAULT_MCPJAM_APP_ORIGIN
  );
  url.searchParams.set("signIn", mockId);
  url.searchParams.set(PROJECT_DEEP_LINK_PARAM, projectId);
  return url.toString();
}

/**
 * `error` with the climb page's link added when run creation refused a mock
 * for the person's sign-in: the mock the refusal names, else the round's. Any
 * other error as it is.
 */
export function withClimbSignInLink(error: unknown, ids: RoundIds): unknown {
  if (!isPlatformApiError(error)) return error;
  const details = error.details ?? {};
  // v1 answers these as 409 CONFLICT; the refusal's own code is in details.
  const code = typeof details.code === "string" ? details.code : "";
  if (!MOCK_RUN_SIGN_IN_REFUSALS.includes(code)) return error;
  const mockId =
    typeof details.mockId === "string" ? details.mockId : ids.mockId;
  const signInUrl = climbSignInUrl({ ...ids, mockId });
  return new PlatformApiError(
    `${error.message} No run started. Give the person this link, wait until they say they're done, then submit the round again: ${signInUrl}`,
    error.code,
    {
      status: error.status,
      details: { ...details, signInUrl },
      endpoint: error.endpoint,
      requestId: error.requestId,
      cause: error,
    }
  );
}
