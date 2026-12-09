/**
 * A relay that makes this server's WorkOS API key calls for it, so a server
 * that must not hold MCPJam's WorkOS admin key can still create, list and
 * revoke keys in Settings → API keys.
 *
 * Hosted QA previews use it. Their operator gives them a relay URL and a bearer
 * token for it (`WORKOS_KEY_RELAY_URL`, `WORKOS_KEY_RELAY_TOKEN`), and the
 * relay acts only for that preview's own test users. Both are set or neither:
 * one alone is a misconfiguration, and the key routes refuse rather than fall
 * back to `WORKOS_API_KEY`. Production sets neither, so the routes call WorkOS
 * with the admin key exactly as before.
 *
 * Unlike `WORKOS_API_BASE_URL` (workos-api-base.ts), which carries the admin
 * key and so accepts only loopback, this carries only the relay's own token,
 * so any https URL will do. Callers refuse redirects so that token never
 * reaches another host.
 */

export interface WorkosKeyRelay {
  /** The relay URL without a trailing slash; callers append WorkOS paths to it. */
  baseUrl: string;
  token: string;
}

export class WorkosKeyRelayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkosKeyRelayConfigError";
  }
}

/** Whether either relay setting is present, including a half-configured relay. */
export function isWorkosKeyRelayConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.WORKOS_KEY_RELAY_URL?.trim() || env.WORKOS_KEY_RELAY_TOKEN?.trim(),
  );
}

/** The configured relay, null when neither setting is present; throws when they are unusable. */
export function resolveWorkosKeyRelay(
  env: NodeJS.ProcessEnv = process.env,
): WorkosKeyRelay | null {
  const url = env.WORKOS_KEY_RELAY_URL?.trim();
  const token = env.WORKOS_KEY_RELAY_TOKEN?.trim();
  if (!url && !token) return null;
  if (!url || !token) {
    throw new WorkosKeyRelayConfigError(
      "WORKOS_KEY_RELAY_URL and WORKOS_KEY_RELAY_TOKEN must be set together",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WorkosKeyRelayConfigError(
      "WORKOS_KEY_RELAY_URL is not a valid URL",
    );
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.search ||
    parsed.hash ||
    parsed.username ||
    parsed.password
  ) {
    throw new WorkosKeyRelayConfigError(
      "WORKOS_KEY_RELAY_URL must be an https URL with no query, fragment or credentials",
    );
  }
  return {
    baseUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`,
    token,
  };
}
