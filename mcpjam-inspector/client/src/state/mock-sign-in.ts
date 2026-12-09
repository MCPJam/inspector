/**
 * Connecting a mock that asks for sign-in, from Servers or Playground.
 *
 * A mock row's own address is a placeholder that resolves nowhere. When the
 * mock asks for sign-in and the person has none stored, connecting it answers
 * `oauthRequired` with the mock's hosted address as `serverUrl` (D16). MCPJam's
 * hosted OAuth flow then runs against that address, for discovery and the
 * `resource` parameter. `MOCK_SIGN_IN_FLOW` makes it ask for every scope the
 * mock's metadata lists in `scopes_supported`, not the one scope the mock's
 * 401 challenge names (its base scopes), so signing in again grants a scope a
 * run was missing.
 */
import {
  mockIdFromPlaceholderUrl,
  mockRouteAddress,
} from "@/shared/mock-address";
import type { ServerWithName } from "./app-types";

/** What a failed hosted connect carries, as far as a mock's sign-in reads it. */
export interface MockSignInFailure {
  oauthRequired?: unknown;
  oauthServerUrl?: unknown;
}

/**
 * Whether the row is a mock: its saved address is the placeholder. Rows read
 * from the backend carry the address as a `URL`, not the declared string.
 */
export function isMockRow(server: Pick<ServerWithName, "config">): boolean {
  const url: unknown = "url" in server.config ? server.config.url : undefined;
  if (typeof url !== "string" && !(url instanceof URL)) return false;
  return mockIdFromPlaceholderUrl(url) !== undefined;
}

/**
 * The orchestrator options for a mock's sign-in. The mock row saves no auth
 * method of its own, so its client-side mirrors would skip OAuth; and the
 * backend has just said this mock needs sign-in, after the person connected
 * it, so the Auto guard's "wait until the person confirms" is already met.
 * It asks for every scope in `scopes_supported`, read during the flow's
 * discovery. Whether the flow may redirect stays with
 * `allowInteractiveOAuthFlow`.
 */
export const MOCK_SIGN_IN_FLOW = {
  forceInteractiveFlow: true,
  interactiveOAuthConfirmed: true,
  requestEverySupportedScope: true,
} as const;

/**
 * The server to run hosted OAuth for, at the mock's hosted address, when this
 * failure is a mock asking for sign-in; else `undefined`.
 */
export function mockSignInTarget(
  server: ServerWithName,
  failure: MockSignInFailure,
): ServerWithName | undefined {
  const { config } = server;
  if (!("url" in config) || config.url === undefined) return undefined;
  if (!isMockRow(server)) return undefined;
  if (failure.oauthRequired !== true) return undefined;
  if (typeof failure.oauthServerUrl !== "string") return undefined;
  return {
    ...server,
    useOAuth: true,
    // No saved profile: the sign-in asks for every scope the mock lists.
    oauthFlowProfile: undefined,
    config: { ...config, url: failure.oauthServerUrl },
  };
}

/**
 * The server to sign in to a mock again at: its hosted address on the app at
 * `origin`, whatever its stored sign-in says. Undefined for any other row.
 */
export function mockSignInAgainTarget(
  server: ServerWithName,
  origin: string,
): ServerWithName | undefined {
  const { config } = server;
  const url = "url" in config && isMockRow(server) ? config.url : undefined;
  const mockId = url && mockIdFromPlaceholderUrl(url);
  if (!mockId) return undefined;
  return mockSignInTarget(server, {
    oauthRequired: true,
    oauthServerUrl: mockRouteAddress(origin, mockId),
  });
}
