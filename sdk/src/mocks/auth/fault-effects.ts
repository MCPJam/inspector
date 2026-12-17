/**
 * Small questions about a mock's sign-in faults that more than one builder
 * asks. Each fault's behavior lives with what it changes: the challenge
 * builders, the metadata builders, the gate and `tools/list`.
 */
import type { MockAuthFaultId } from "./faults.js";
import type { MockAuthSettings } from "./read-auth.js";

/** Whether `faults`, a mock's `auth.faults`, turns `id` on. */
export function mockAuthFaultOn(
  faults: readonly string[] | undefined,
  id: MockAuthFaultId
): boolean {
  return faults?.includes(id) ?? false;
}

/** How long `slow-token` holds a token endpoint answer. */
export const MOCK_SLOW_TOKEN_DELAY_MS = 20_000;

/**
 * How long the Inspector's issuer route waits before answering `endpoint`:
 * 20 s for the token endpoint while `slow-token` is on, else 0. It changes when
 * the answer arrives, never what it says.
 */
export function mockAuthFaultDelayMs(
  settings: Pick<MockAuthSettings, "faults">,
  endpoint: "register" | "authorize" | "token" | "revoke"
): number {
  return endpoint === "token" && mockAuthFaultOn(settings.faults, "slow-token")
    ? MOCK_SLOW_TOKEN_DELAY_MS
    : 0;
}
