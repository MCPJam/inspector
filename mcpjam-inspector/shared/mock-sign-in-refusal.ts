/**
 * Run creation's refusals for a mock that asks for sign-in, as the Inspector's
 * routes carry them in an error's `details`. The backend refuses, in this
 * order, a missing or ended sign-in, one that lacks a scope the mock's version
 * needs, and a real-server account its live calls can't use; nothing starts
 * and nothing is spent. The Set up run sheet reads them to offer the fix.
 */

export const MOCK_RUN_SIGN_IN_REFUSALS = [
  "MOCK_SIGN_IN_REQUIRED",
  "MOCK_SIGN_IN_SCOPES_MISSING",
  "MOCK_REAL_ACCOUNT_UNAVAILABLE",
] as const;

export type MockRunSignInRefusal = {
  code: (typeof MOCK_RUN_SIGN_IN_REFUSALS)[number];
  mockId: string;
  mockName: string;
  /** Scopes the sign-in lacks (`MOCK_SIGN_IN_SCOPES_MISSING`). */
  missing?: string[];
  /** The real server live calls go to (`MOCK_REAL_ACCOUNT_UNAVAILABLE`). */
  serverName?: string;
  /** Why its account can't be used (`MOCK_REAL_ACCOUNT_UNAVAILABLE`). */
  account?: "none" | "removed" | "needs-reconnect";
};

const ACCOUNT_STATES = ["none", "removed", "needs-reconnect"] as const;

const isRefusalCode = (value: unknown): value is MockRunSignInRefusal["code"] =>
  (MOCK_RUN_SIGN_IN_REFUSALS as readonly unknown[]).includes(value);

/**
 * The refusal in `details`, or null for any other. `account` is read from
 * `accountKey`: the backend names it `reason`, a route error `account`.
 */
export function readMockRunSignInRefusal(
  details: unknown,
  accountKey: "account" | "reason" = "account",
): MockRunSignInRefusal | null {
  if (!details || typeof details !== "object" || Array.isArray(details))
    return null;
  const row = details as Record<string, unknown>;
  const { code, mockId, mockName, missing, serverName } = row;
  const account = row[accountKey];
  if (!isRefusalCode(code) || typeof mockId !== "string") return null;
  return {
    code,
    mockId,
    mockName: typeof mockName === "string" ? mockName : "the mock",
    ...(Array.isArray(missing)
      ? { missing: missing.filter((s): s is string => typeof s === "string") }
      : {}),
    ...(typeof serverName === "string" ? { serverName } : {}),
    ...((ACCOUNT_STATES as readonly unknown[]).includes(account)
      ? { account: account as MockRunSignInRefusal["account"] }
      : {}),
  };
}
