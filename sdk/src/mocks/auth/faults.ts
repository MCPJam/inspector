/**
 * The named sign-in faults a mock can turn on. Each is off by default, changes
 * only what its description says, and reaches every client of the mock. None
 * lets in a request the mock would otherwise refuse. `layer` says where the
 * behavior lives; this file only names them.
 *
 * Self-contained on purpose: the backend keeps a pinned copy of this file
 * (`convex/lib/mirrors.json`), so it imports nothing and stays within ES2021.
 */

export type MockAuthFaultLayer = "sdk" | "backend" | "inspector-route" | "both";

export interface MockAuthFault {
  layer: MockAuthFaultLayer;
  /** What the mock does while the fault is on. */
  description: string;
  /** The rule it breaks, or why the behavior is legal. */
  rule: string;
}

// One fault per row, as the engineering spec's Faults table lists them.
// prettier-ignore
export const MOCK_AUTH_FAULTS = {
  "no-challenge-header": { layer: "sdk", description: "A 401 has no WWW-Authenticate header.", rule: 'Breaks 2025-06-18 ("MUST use the HTTP header WWW-Authenticate"). Legal from 2025-11-25 when the well-known metadata is served.' },
  "bare-challenge": { layer: "sdk", description: "A 401 says WWW-Authenticate: Bearer, with no parameters.", rule: "Breaks 2025-06-18, as no-challenge-header does. Legal from 2025-11-25 when the well-known metadata is served." },
  "no-scope-in-challenge": { layer: "sdk", description: "A 401 omits scope.", rule: "Legal. Clients fall back to scopes_supported (2025-11-25 and later)." },
  "metadata-only-in-header": { layer: "sdk", description: "The resource metadata is served only at the challenge's URL, not at the well-known URL.", rule: "Legal. Clients must follow the header." },
  "no-resource-metadata": { layer: "sdk", description: "No resource metadata is served anywhere.", rule: "Breaks RFC 9728, which every revision from 2025-06-18 requires." },
  "wrong-resource-in-metadata": { layer: "sdk", description: "The resource metadata's resource is not the mock's URL.", rule: "Breaks RFC 9728 section 3.3. Clients must not use the metadata." },
  "wrong-issuer-in-metadata": { layer: "sdk", description: "The authorization server metadata's issuer is not the issuer.", rule: "Breaks RFC 8414 section 3.3. Clients must not use it." },
  "no-pkce-in-metadata": { layer: "sdk", description: "The metadata omits code_challenge_methods_supported. PKCE is still enforced.", rule: "Clients must refuse to go on (2025-11-25 and later)." },
  "registration-refused": { layer: "backend", description: "Dynamic registration answers invalid_client_metadata.", rule: "Legal failure (RFC 7591)." },
  "missing-iss": { layer: "backend", description: "The redirect has no iss although the metadata promises it.", rule: "Breaks RFC 9207 section 2. Clients must reject it (2026-07-28)." },
  "wrong-iss": { layer: "backend", description: "The redirect names another issuer.", rule: "Clients must reject it (RFC 9207; 2026-07-28)." },
  "token-refused": { layer: "backend", description: "The code exchange answers invalid_grant.", rule: "Legal failure." },
  "slow-token": { layer: "inspector-route", description: "The token endpoint answers after 20 seconds.", rule: "Legal. Tests the client's timeout." },
  "early-expiry": { layer: "backend", description: "Access tokens are refused 60 seconds after issue, whatever expires_in says.", rule: "Legal. A server may end a token early." },
  "refresh-refused": { layer: "backend", description: "A refresh answers invalid_grant.", rule: "Legal. The client must ask for sign-in again." },
  "insufficient-scope-as-401": { layer: "sdk", description: "A scope shortfall gets 401 instead of 403.", rule: "Departs from a SHOULD (RFC 6750 section 3.1; 2025-11-25 and later)." },
  "no-scope-in-403": { layer: "sdk", description: "The 403 omits scope.", rule: "Departs from a SHOULD (2025-11-25 and later)." },
  "one-scope-at-a-time": { layer: "sdk", description: "A call missing several scopes is challenged for one scope per retry.", rule: "Departs from a SHOULD to name them all at once (2026-07-28)." },
  "no-implied-scopes": { layer: "sdk", description: "implies is ignored, so each scope must be granted by name.", rule: 'Breaks "MUST account for scope hierarchies" (2026-07-28).' },
  "challenge-as-string": { layer: "sdk", description: '_meta["mcp/www_authenticate"] is one string, not a list.', rule: "Shape not verified against OpenAI's docs. Tests tolerant parsing." },
  "no-error-description": { layer: "sdk", description: "The tool-result challenge omits error_description.", rule: "Legal. The client shows its own message." },
  "no-tool-schemes": { layer: "sdk", description: "tools/list omits securitySchemes.", rule: "Legal. The client learns at call time." },
  "authorization-server-moved": { layer: "both", description: "The metadata names a new issuer path. Clients and tokens from the old one are refused.", rule: "Legal. Clients must register again (2026-07-28, Authorization Server Binding)." },
} as const satisfies Record<string, MockAuthFault>;

export type MockAuthFaultId = keyof typeof MOCK_AUTH_FAULTS;

export const MOCK_AUTH_FAULT_IDS = Object.keys(
  MOCK_AUTH_FAULTS
) as MockAuthFaultId[];

export function isMockAuthFaultId(value: unknown): value is MockAuthFaultId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(MOCK_AUTH_FAULTS, value)
  );
}
