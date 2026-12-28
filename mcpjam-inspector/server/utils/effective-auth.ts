/**
 * Effective auth-method resolution for connect-time dispatch — the single
 * predicate all three surfaces (local resolver, hosted web/auth routes, swarm
 * runs) must share so `auto` behaves identically everywhere.
 *
 * `auto` resolves to XAA when the server is XAA-configured — a hard selection
 * before the flow starts, never a fallback after a failed attempt (a failed
 * XAA mint surfaces the error rather than retrying as OAuth, which would mask
 * config errors as confusing OAuth 401s). Otherwise `auto` resolves to
 * "discover": use a stored OAuth token when one exists, else connect
 * UNAUTHENTICATED and let a 401 from the target escalate to the interactive
 * OAuth flow. That is the MCP spec's canonical client sequence
 * (unauthenticated request → 401 + WWW-Authenticate → discovery → OAuth),
 * not a fallback-after-failure.
 *
 * NOTE: dispatch sites branch on equality (`=== "oauth"`), not exhaustive
 * switches — adding a member here does NOT produce compile errors at
 * unhandled sites. Every consumer must be audited by hand (currently
 * local-server-resolver.ts and routes/web/auth.ts).
 *
 * The canonical `authMethod` WINS over the derived/legacy `useOAuth`/`useXaa`
 * booleans (see feedback: canonical-wins-every-read-site); only rows with no
 * canonical method fall back to the boolean pair.
 */

import {
  authChallengePolicyFrom,
  readXaaEnterprisePolicy,
  XAA_ENTERPRISE_POLICY_IDPS,
  XAA_MCP_EXTENSION,
  type AuthChallengePolicy,
  type XaaEnterprisePolicy,
} from "@mcpjam/sdk";
import { ErrorCode, WebRouteError } from "../routes/web/errors.js";

export type EffectiveAuthMethod =
  | "oauth"
  | "xaa"
  | "bearer"
  | "none"
  | "discover";

type AuthConfigFields = {
  authMethod?: "auto" | "oauth" | "xaa" | "bearer" | "none";
  useOAuth?: boolean;
  useXaa?: boolean;
  authServerMode?: "mcpjam" | "own";
  clientId?: string;
};

/**
 * Whether an `auto` server selects XAA at connect time: an IdP mode is chosen
 * AND a pre-registered client id is stored (the server-side mint runs on
 * stored confidential credentials; `authServerMode` alone is sticky — plain
 * saves preserve it after a server moves off XAA — so it is not enough).
 * MUST stay in lockstep with the backend's `xaaConfigured` in
 * mcpjam-backend `convex/lib/serverAuthFields.ts`, which derives the compat
 * booleans from the same rule.
 */
export function xaaConfigured(sc: AuthConfigFields): boolean {
  return sc.authServerMode != null && !!sc.clientId;
}

/**
 * Merge the MCP Enterprise-Managed Authorization extension into a client
 * capabilities object (spec: a client whose access is enterprise-managed MUST
 * advertise the extension during initialization). Preserves every existing
 * capability/extension — merge, never overwrite. Applied by the connect
 * surfaces whenever the effective auth method is "xaa"; the debugger's
 * dedicated initialize builder (sdk/src/xaa/mcp-init.ts) advertises the same
 * key.
 */
export function withXaaExtensionCapability(
  capabilities: Record<string, unknown> | undefined
): Record<string, unknown> {
  const existingExtensions =
    capabilities &&
    typeof capabilities.extensions === "object" &&
    capabilities.extensions !== null
      ? (capabilities.extensions as Record<string, unknown>)
      : {};
  return {
    ...(capabilities ?? {}),
    extensions: {
      ...existingExtensions,
      [XAA_MCP_EXTENSION]: existingExtensions[XAA_MCP_EXTENSION] ?? {},
    },
  };
}

/**
 * @param xaaPolicy The active host's enterprise-managed authorization policy
 * (validated `on` value; callers surface `invalid` as a configuration error
 * BEFORE resolving — never pass an unvalidated value through). The policy
 * rewrites ONLY the `auto` branch: under an enterprise-managed host, every
 * `auto` server resolves to XAA regardless of whether it is XAA-configured —
 * an unconfigured server then fails with XAA_CONNECTION_NOT_CONFIGURED at
 * the connect surface instead of taking the discover ladder (no silent
 * downgrade). Explicit methods and legacy boolean rows are per-server
 * overrides and win over the policy. Connect-time input only: the backend's
 * `deriveAuthBooleans` (serverAuthFields.ts) is intentionally unaware of
 * host policy — a server attaches to many hosts, so the persisted compat
 * booleans cannot encode a per-connection decision.
 */
export function resolveEffectiveAuthMethod(
  sc: AuthConfigFields,
  xaaPolicy?: XaaEnterprisePolicy
): EffectiveAuthMethod {
  switch (sc.authMethod) {
    case "oauth":
    case "xaa":
    case "bearer":
    case "none":
      return sc.authMethod;
    case "auto":
      if (xaaPolicy) return "xaa";
      return xaaConfigured(sc) ? "xaa" : "discover";
    default:
      // Legacy rows: the boolean pair governs. Same precedence the dispatch
      // gates used before authMethod existed (`useXaa === true && useOAuth
      // !== true` → XAA never collides with the OAuth branch). Pre-`auto`
      // relics resolving "none" by absence stay outside the policy.
      if (sc.useXaa === true && sc.useOAuth !== true) return "xaa";
      if (sc.useOAuth === true) return "oauth";
      return "none";
  }
}

/**
 * Whether a server resolves to XAA *because of the host policy* while
 * lacking the stored client registration the mint needs. This is the
 * XAA_CONNECTION_NOT_CONFIGURED trigger: "not configured", deliberately NOT
 * "not enrolled" — `xaaConfigured` proves an IdP mode + a client id
 * registered at the resource authorization server, not IdP enrollment
 * (enrollment verdicts belong to the future issuer-policy evaluator).
 * Explicit `authMethod: "xaa"` servers missing credentials keep their
 * existing mint-failure path and are not this predicate's business.
 */
export function xaaPolicyRequiresConfiguration(
  sc: AuthConfigFields,
  xaaPolicy: XaaEnterprisePolicy | undefined
): boolean {
  return xaaPolicy != null && sc.authMethod === "auto" && !xaaConfigured(sc);
}

/**
 * Strict trust-boundary gate for a bare wire `xaaPolicy` value (request
 * bodies / ConnectionDefaults). UNLIKE advisory connect fields, enforcement
 * is never silently dropped: absent → undefined (off); a well-formed
 * `{ idp: <supported> }` → the policy; anything else → 409 — fail-open
 * would un-enforce a policy the host believes is on.
 */
export function parseXaaPolicyValue(
  raw: unknown
): XaaEnterprisePolicy | undefined {
  if (raw === undefined) return undefined;
  const idp =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).idp
      : undefined;
  if (
    typeof idp !== "string" ||
    !(XAA_ENTERPRISE_POLICY_IDPS as readonly string[]).includes(idp)
  ) {
    throw new WebRouteError(
      409,
      ErrorCode.VALIDATION_ERROR,
      `Unsupported enterprise-managed authorization policy on this host: expected { idp: ${XAA_ENTERPRISE_POLICY_IDPS.join(
        " | "
      )} }. Fix the host's MCP Protocol settings or turn the policy off.`,
      { reason: "xaa_policy_invalid" }
    );
  }
  return { idp: idp as XaaEnterprisePolicy["idp"] };
}

/**
 * Server-authoritative SEP-2243 mirroring policy, read from a
 * BACKEND-PROJECTED host config's `mcpProfile`.
 *
 * Sibling of {@link xaaPolicyFromMcpProfile}, and for the same reason: on a
 * scenario turn the published host wins and a share-link client cannot override
 * it, so the value must come from the stored config rather than the request
 * body. Without this a scenario configured with `toolParamHeaderMirroring:
 * "omit"` would still mirror — the body carries no pins for those turns.
 *
 * Returns `false` only for an explicit `"omit"`; every other value (including
 * an unrecognized future literal) means mirror, which is the SDK's no-field
 * default. Unlike the XAA policy this cannot fail closed into an error: an
 * unreadable value here means "behave conformantly", which is always safe.
 */
export function mirrorToolParamHeadersFromMcpProfile(
  mcpProfile: unknown
): boolean | undefined {
  const profile =
    mcpProfile !== null && typeof mcpProfile === "object"
      ? (mcpProfile as { toolParamHeaderMirroring?: unknown })
      : undefined;
  return profile?.toolParamHeaderMirroring === "omit" ? false : undefined;
}

/**
 * Overlay a host's SEP-2243 mirroring decision onto the initialize pins a
 * request body carried, making the host authoritative in BOTH directions.
 *
 * `mirrorToolParamHeadersFromMcpProfile` deliberately collapses "mirror" and
 * "field absent" to `undefined`, because the wire pin
 * (`BaseServerConfig.mirrorToolParamHeaders`) is a suppression switch with no
 * `true` state. That makes an overlay necessary rather than a merge: a caller
 * pin of `false` has to be REMOVED when the host says mirror, not merely left
 * unmatched. Otherwise the published host is only half-authoritative — it can
 * turn mirroring off but cannot keep it on, and a share-link body could
 * downgrade a conforming host into one that omits headers the server
 * cross-checks.
 *
 * Only the mirroring pin is touched; every other pin is passed through, and an
 * absent-pins body stays absent unless the host actually asks for `omit`.
 */
export function applyHostParamMirroring<
  T extends { mirrorToolParamHeaders?: boolean }
>(pins: T | undefined, hostMirror: boolean | undefined): T | undefined {
  if (hostMirror === false) {
    return { ...((pins ?? {}) as T), mirrorToolParamHeaders: false };
  }
  if (pins?.mirrorToolParamHeaders === undefined) return pins;
  const { mirrorToolParamHeaders: _hostOverrides, ...rest } = pins;
  return rest as T;
}

/**
 * The client-conformance knobs a host config asks for, read from its
 * `mcpProfile`. Each collapses to `undefined` when the host wants the full
 * (spec-conforming) behavior, exactly as
 * {@link mirrorToolParamHeadersFromMcpProfile} does — the wire fields are
 * suppression switches with no positive state.
 *
 * Like the mirroring reader, this cannot fail closed into an error: an
 * unreadable value means "behave conformantly", which is always safe.
 */
/**
 * The degraded (`false`) cancellation leaves only, or `undefined` when the host
 * cancels normally on both eras. Absent leaves are the conforming answer, so a
 * fully cancelling host must contribute no field at all.
 */
/**
 * The host's tool-cancellation setting as a TURN carries it: only the degraded
 * (`false`) leaves, or `undefined` when the profile is missing or conforming.
 *
 * Callers that resolved a host config should treat `undefined` as an EMPTY
 * record (`?? {}`) so the turn's value stays authoritative over the
 * connection's connect-time copy — that copy is exactly the stale value a
 * mid-session save has to override.
 */
export function toolCallCancellationFromMcpProfile(
  mcpProfile: unknown
): { legacy?: boolean; modern?: boolean } | undefined {
  if (!mcpProfile || typeof mcpProfile !== "object") return undefined;
  const raw = (mcpProfile as { toolCallCancellation?: unknown })
    .toolCallCancellation;
  return raw && typeof raw === "object"
    ? degradedCancellationLeaves(raw as { legacy?: unknown; modern?: unknown })
    : undefined;
}

/**
 * How the host reacts to a mid-session sign-in challenge, read per TURN from
 * the server-resolved `mcpProfile` (never the request body), like
 * {@link toolCallCancellationFromMcpProfile}.
 *
 * `undefined` means the spec defaults (`AUTH_CHALLENGE_POLICY_DEFAULTS`): act
 * on any 401, pass `_meta` challenges through. Unrecognized values are
 * dropped field by field, so a malformed profile behaves conformantly.
 */
export function authChallengeFromMcpProfile(
  mcpProfile: unknown
): AuthChallengePolicy | undefined {
  return authChallengePolicyFrom(mcpProfile);
}

function degradedCancellationLeaves(
  raw: { legacy?: unknown; modern?: unknown } | undefined
): { legacy?: boolean; modern?: boolean } | undefined {
  if (!raw) return undefined;
  const leaves: { legacy?: boolean; modern?: boolean } = {};
  if (raw.legacy === false) leaves.legacy = false;
  if (raw.modern === false) leaves.modern = false;
  return Object.keys(leaves).length > 0 ? leaves : undefined;
}

/**
 * Whether the client may use a web page's own WebMCP tools
 * (`mcpProfile.webmcp`). Only an explicit `false` turns it off; absent or
 * unreadable is on, as MCPJam behaves for every client today.
 */
export function webmcpPolicyFromMcpProfile(mcpProfile: unknown): boolean {
  if (mcpProfile === null || typeof mcpProfile !== "object") return true;
  return !("webmcp" in mcpProfile && mcpProfile.webmcp === false);
}

/** Which MCP resource tools a client's model gets. */
export interface ModelResourcesPolicy {
  list: boolean;
  templates: boolean;
  read: boolean;
  omitUiFromLists: boolean;
}

/**
 * The client's `mcpProfile.modelResources`. A client without the setting gets
 * every resource tool, as MCPJam behaves today. Once it is set, each operation
 * needs an explicit `true`, and `ui://` entries stay hidden unless
 * `omitUiFromLists` is `false`.
 */
export function modelResourcesPolicyFromMcpProfile(
  mcpProfile: unknown,
): ModelResourcesPolicy {
  const setting =
    mcpProfile !== null && typeof mcpProfile === "object"
      ? (mcpProfile as { modelResources?: unknown }).modelResources
      : undefined;
  if (setting === undefined || setting === null) {
    return { list: true, templates: true, read: true, omitUiFromLists: true };
  }
  const saved = setting as Partial<Record<keyof ModelResourcesPolicy, unknown>>;
  return {
    list: saved.list === true,
    templates: saved.templates === true,
    read: saved.read === true,
    omitUiFromLists: saved.omitUiFromLists !== false,
  };
}

export function conformanceKnobsFromMcpProfile(mcpProfile: unknown): {
  firstPageOnly: true | undefined;
  supportsMrtr: false | undefined;
  suppressListenChannel: true | undefined;
  dropToolListChanged: true | undefined;
  toolCallCancellation: { legacy?: boolean; modern?: boolean } | undefined;
} {
  const profile =
    mcpProfile !== null && typeof mcpProfile === "object"
      ? (mcpProfile as {
          paginationTraversal?: unknown;
          mrtrSupport?: unknown;
          toolListChanged?: unknown;
          toolCallCancellation?: unknown;
          mcpProtocolVersion?: unknown;
        })
      : undefined;
  // Nested record, so it is narrowed separately; an unreadable value falls
  // through to `undefined` — conforming — like every knob here.
  const toolListChanged =
    profile?.toolListChanged !== null &&
    typeof profile?.toolListChanged === "object"
      ? (profile.toolListChanged as {
          listens?: unknown;
          refetches?: unknown;
        })
      : undefined;
  // Same narrowing for the sibling per-era record; a non-object reads as
  // conforming rather than throwing.
  const toolCallCancellation =
    profile?.toolCallCancellation !== null &&
    typeof profile?.toolCallCancellation === "object"
      ? (profile.toolCallCancellation as {
          legacy?: unknown;
          modern?: unknown;
        })
      : undefined;
  return {
    firstPageOnly:
      profile?.paginationTraversal === "firstPageOnly" ? true : undefined,
    supportsMrtr: profile?.mrtrSupport === "none" ? false : undefined,
    suppressListenChannel:
      toolListChanged?.listens === false ? true : undefined,
    dropToolListChanged:
      toolListChanged?.refetches === false ? true : undefined,
    // Forwarded, not resolved: the era is only known once the connection
    // negotiates, so the SDK picks the leaf. Only degraded leaves travel.
    toolCallCancellation: degradedCancellationLeaves(toolCallCancellation),
  };
}

/**
 * Overlay a host's client-conformance decisions onto the initialize pins a
 * request body carried — the sibling of {@link applyHostParamMirroring}, and
 * an overlay for the identical reason.
 *
 * These pins are suppression switches with no positive state, so a body pin
 * has to be REMOVED when the host wants the full behavior, not merely left
 * unmatched. Merging instead would make a published host only half
 * authoritative: it could turn a knob on but never keep it off, and a
 * share-link body could post `firstPageOnly: true` or `supportsMrtr: false`
 * to make a conforming host silently execute as a degraded client — hiding
 * tools from the model, dropping MRTR rounds mid-conversation, or (with the
 * `toolListChanged` pair) silencing every server notification.
 *
 * Every other pin is passed through, and an absent-pins body stays absent
 * unless the host actually asks for a non-default knob.
 */
export function applyHostConformanceKnobs<
  T extends {
    firstPageOnly?: boolean;
    supportsMrtr?: boolean;
    suppressListenChannel?: boolean;
    dropToolListChanged?: boolean;
    toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  }
>(
  pins: T | undefined,
  host: {
    firstPageOnly: true | undefined;
    supportsMrtr: false | undefined;
    suppressListenChannel: true | undefined;
    dropToolListChanged: true | undefined;
    toolCallCancellation: { legacy?: boolean; modern?: boolean } | undefined;
  }
): T | undefined {
  let next = pins;
  if (host.firstPageOnly === true) {
    next = { ...((next ?? {}) as T), firstPageOnly: true };
  } else if (next?.firstPageOnly !== undefined) {
    const { firstPageOnly: _hostOverrides, ...rest } = next;
    next = rest as T;
  }
  if (host.supportsMrtr === false) {
    next = { ...((next ?? {}) as T), supportsMrtr: false };
  } else if (next?.supportsMrtr !== undefined) {
    const { supportsMrtr: _hostOverrides, ...rest } = next;
    next = rest as T;
  }
  if (host.suppressListenChannel === true) {
    next = { ...((next ?? {}) as T), suppressListenChannel: true };
  } else if (next?.suppressListenChannel !== undefined) {
    const { suppressListenChannel: _hostOverrides, ...rest } = next;
    next = rest as T;
  }
  if (host.dropToolListChanged === true) {
    next = { ...((next ?? {}) as T), dropToolListChanged: true };
  } else if (next?.dropToolListChanged !== undefined) {
    const { dropToolListChanged: _hostOverrides, ...rest } = next;
    next = rest as T;
  }
  if (host.toolCallCancellation !== undefined) {
    next = {
      ...((next ?? {}) as T),
      toolCallCancellation: host.toolCallCancellation,
    };
  } else if (next?.toolCallCancellation !== undefined) {
    const { toolCallCancellation: _hostOverrides, ...rest } = next;
    next = rest as T;
  }
  return next;
}

/**
 * Server-authoritative policy read from a BACKEND-PROJECTED host config's
 * `mcpProfile` (scenario turns, host-bound turns, swarm snapshots, eval host
 * configs). Three-state: off → undefined, on → the policy, invalid →
 * explicit 409 configuration error (never treated as off).
 */
export function xaaPolicyFromMcpProfile(
  mcpProfile: unknown
): XaaEnterprisePolicy | undefined {
  const state = readXaaEnterprisePolicy(mcpProfile);
  if (state.kind === "off") return undefined;
  if (state.kind === "on") return state.policy;
  throw new WebRouteError(
    409,
    ErrorCode.VALIDATION_ERROR,
    `This host has an unsupported enterprise-managed authorization policy (${state.reason}). Fix the host's MCP Protocol settings or turn the policy off.`,
    { reason: "xaa_policy_invalid" }
  );
}
