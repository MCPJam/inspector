/**
 * Connecting a mock that asks for sign-in, from Servers or Playground.
 *
 * A mock row's own address is a placeholder that resolves nowhere. When the
 * mock asks for sign-in and the person has none stored, connecting it answers
 * `oauthRequired` with the mock's hosted address as `serverUrl` (D16). MCPJam's
 * hosted OAuth flow then runs against that address, for discovery and the
 * `resource` parameter, and with no saved scopes it asks for every scope the
 * mock's metadata lists in `scopes_supported`.
 */
import { mockIdFromPlaceholderUrl } from "@/shared/mock-address";
import type { ServerWithName } from "./app-types";

/** What a failed hosted connect carries, as far as a mock's sign-in reads it. */
export interface MockSignInFailure {
  oauthRequired?: unknown;
  oauthServerUrl?: unknown;
}

/**
 * The server to run hosted OAuth for, at the mock's hosted address, when this
 * failure is a mock asking for sign-in; else `undefined`.
 */
export function mockSignInTarget(
  server: ServerWithName,
  failure: MockSignInFailure,
): ServerWithName | undefined {
  const { config } = server;
  if (!("url" in config) || typeof config.url !== "string") return undefined;
  if (mockIdFromPlaceholderUrl(config.url) === undefined) return undefined;
  if (failure.oauthRequired !== true) return undefined;
  if (typeof failure.oauthServerUrl !== "string") return undefined;
  return {
    ...server,
    useOAuth: true,
    // No saved profile: its scopes would replace "every scope the mock lists".
    oauthFlowProfile: undefined,
    config: { ...config, url: failure.oauthServerUrl },
  };
}
