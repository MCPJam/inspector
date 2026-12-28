import { z } from "zod";

import {
  OAUTH_AUTH_MODELS,
  OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
  type HostConfigOAuthProfileV1,
  type HostConfigOAuthProfileV2,
} from "../../host-config/types.js";
import type { DerivedOAuthEmulation } from "../../oauth/emulation/derive.js";
import type { EmulatedOAuthPreflightConfig } from "../../oauth/emulation/preflight.js";
import type {
  isInvalidRedirectUriRejection,
  planCompletionSafeRedirects,
} from "../../oauth/emulation/redirects.js";
import {
  OAUTH_EMULATION_FIELDS,
  type OAuthEmulationConfig,
  type OAuthEmulationDivergence,
} from "../../oauth/emulation/types.js";
import type {
  OAuthHttpRequest,
  OAuthRequestResult,
} from "../../oauth/state-machines/types.js";
import {
  callbackRef,
  type Equal,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";
import {
  OAUTH_PROTOCOL_VERSIONS,
  REGISTRATION_STRATEGIES,
} from "./conformance.js";

const names = z.array(z.string());

/**
 * Evidence for one profile field. Only a verified or refuted claim carries a
 * value; an unverifiable one carries the reason instead.
 */
const unverifiable = z
  .object({
    status: z.literal("unverifiable"),
    reason: z.string(),
    capturedAt: z.string().optional(),
  })
  .strict()
  .meta({ id: "OAuthEvidenceUnverifiable" });

function evidence<T extends z.ZodType>(value: T, id: string) {
  const backed = z
    .object({
      status: z.enum(["verified", "refuted"]),
      value,
      /** An absolute URL, or `repo/path.ts:123`. */
      source: z.string(),
      /** `YYYY-MM-DD`. */
      capturedAt: z.string(),
    })
    .strict()
    .meta({ id: `${id}Evidence` });
  return z.union([backed, unverifiable]);
}

const specVersion = z.discriminatedUnion("basis", [
  z.object({ basis: z.literal("constant"), revisions: names }).strict(),
  z
    .object({ basis: z.literal("behavioral"), minimumRevision: z.string() })
    .strict(),
]);

const pinning = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("pinned"), version: z.string() }).strict(),
  z.object({ mode: z.literal("negotiated") }).strict(),
]);

const dcrIdentity = z
  .object({
    clientName: z.string().optional(),
    redirectUris: names.optional(),
    userAgent: z.string().optional(),
  })
  .strict();

const scopeRequest = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("omit") }).strict(),
  z.object({ mode: z.literal("fixed"), scopes: names }).strict(),
  z.object({ mode: z.literal("challenge") }).strict(),
  z.object({ mode: z.literal("all-supported") }).strict(),
]);

const v1Fields = {
  sendsResourceIndicator: evidence(
    z.boolean(),
    "SendsResourceIndicator"
  ).optional(),
  oauthSpecVersion: evidence(specVersion, "OAuthSpecVersion").optional(),
  protocolVersionPinning: evidence(
    pinning,
    "ProtocolVersionPinning"
  ).optional(),
  dcrIdentity: evidence(dcrIdentity, "DcrIdentity").optional(),
  /** Every auth model the client supports, in preference order. */
  authModel: evidence(
    z.array(z.enum(OAUTH_AUTH_MODELS)),
    "AuthModel"
  ).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
};

const profileV1 = z
  .object({ profileVersion: z.literal(1), ...v1Fields })
  .strict()
  .meta({ id: "OAuthProfileV1" });

const profileV2 = z
  .object({
    profileVersion: z.literal(2),
    ...v1Fields,
    scopeRequest: evidence(scopeRequest, "ScopeRequest").optional(),
    tokenEndpointAuthMethod: evidence(
      z.enum(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS),
      "TokenEndpointAuthMethod"
    ).optional(),
  })
  .strict()
  .meta({ id: "OAuthProfileV2" });

/** An evidence-backed OAuth client profile, as `deriveOAuthEmulation` takes it. */
const profile = z
  .discriminatedUnion("profileVersion", [profileV1, profileV2])
  .meta({ id: "OAuthProfile" });

type _V1Keys = Expect<
  KeysCovered<z.infer<typeof profileV1>, HostConfigOAuthProfileV1, never>
>;
type _V1Passes = Expect<
  PassesThrough<z.infer<typeof profileV1>, HostConfigOAuthProfileV1>
>;
type _V2Keys = Expect<
  KeysCovered<z.infer<typeof profileV2>, HostConfigOAuthProfileV2, never>
>;
type _V2Passes = Expect<
  PassesThrough<z.infer<typeof profileV2>, HostConfigOAuthProfileV2>
>;

const DIVERGENCE_KINDS = [
  "version-narrowed",
  "redirect-uri-appended",
  "dcr-retried",
  "identity-substituted",
  "not-enforced",
] as const;

type _DivergenceKinds = Expect<
  Equal<(typeof DIVERGENCE_KINDS)[number], OAuthEmulationDivergence["kind"]>
>;

/** A declared difference between the real client and the emulated run. */
const divergence = z
  .object({
    kind: z.enum(DIVERGENCE_KINDS),
    detail: z.string(),
    requested: z.string().optional(),
    used: z.string().optional(),
  })
  .strict()
  .meta({ id: "OAuthEmulationDivergence" });

/** The machine knobs a profile compiles to. */
const emulationConfig = z
  .object({
    sendResourceIndicator: z.boolean().optional(),
    mcpProtocolVersion: z.string().optional(),
    scopeRequest: scopeRequest.optional(),
    dcrClientName: z.string().optional(),
    userAgent: z.string().optional(),
    tokenEndpointAuthMethod: z
      .enum(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)
      .optional(),
    dcrRedirectUris: names.optional(),
  })
  .strict()
  .meta({ id: "OAuthEmulationConfig" });

const authAttempt = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("oauth"),
      registrationPreference: z.array(z.enum(REGISTRATION_STRATEGIES)),
    })
    .strict(),
  z.object({ kind: z.literal("api-key") }).strict(),
  z.object({ kind: z.literal("none") }).strict(),
]);

/** What `deriveOAuthEmulation` returns and the preflight takes. */
const derivedEmulation = z
  .object({
    protocolVersion: z.enum(OAUTH_PROTOCOL_VERSIONS),
    emulation: emulationConfig,
    authAttempts: z.array(authAttempt),
    capturedRedirectUris: names.optional(),
    coverage: z.record(
      z.enum(OAUTH_EMULATION_FIELDS),
      z.enum(["modeled", "not_modeled"])
    ),
    coverageSummary: z.enum(["complete", "partial"]),
    divergences: z.array(divergence),
  })
  .strict()
  .meta({ id: "DerivedOAuthEmulation" });

type _EmulationKeys = Expect<
  KeysCovered<z.infer<typeof emulationConfig>, OAuthEmulationConfig, never>
>;
type _DerivedKeys = Expect<
  KeysCovered<z.infer<typeof derivedEmulation>, DerivedOAuthEmulation, never>
>;
type _DerivedPasses = Expect<
  PassesThrough<z.infer<typeof derivedEmulation>, DerivedOAuthEmulation>
>;

/** What a request executor answers. */
export const requestResult = z
  .object({
    status: z.number().int(),
    statusText: z.string(),
    headers: z.record(z.string(), z.string()),
    body: z.unknown(),
    ok: z.boolean(),
  })
  .strict();

type _ResultKeys = Expect<
  KeysCovered<z.infer<typeof requestResult>, OAuthRequestResult, never>
>;
type _RequestKeys = Expect<
  KeysCovered<
    Record<"method" | "url" | "headers" | "body" | "redirect", unknown>,
    OAuthHttpRequest,
    never
  >
>;

/** What `completeAuthorization` answers: the authorization code. */
export const authorizationAnswer = z.object({ code: z.string() }).strict();

const preflightConfig = z
  .object({
    serverUrl: z.string(),
    serverName: z.string().optional(),
    /** What `deriveOAuthEmulation` returned. */
    emulation: derivedEmulation,
    callbackUrl: z.string(),
    clientIdMetadataUrl: z.string().optional(),
    preregistered: z
      .object({ clientId: z.string(), clientSecret: z.string().optional() })
      .strict()
      .optional(),
    staticCredential: z
      .object({ headerName: z.string(), value: z.string() })
      .strict()
      .optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    customScopes: z.string().optional(),
    timeoutMs: z.number().int().positive().optional(),
    maxSteps: z.number().int().positive().optional(),
    /** Called with `{authorizationUrl, callbackUrl}`; answers `{code}`. */
    completeAuthorization: callbackRef.optional(),
    /** Called with each request; answers the response. */
    requestExecutor: callbackRef.optional(),
    allowLoopbackMetadataFetch: z.boolean().optional(),
    allowPrivateMetadataFetch: z.boolean().optional(),
    resourceIndicatorEnforcement: z
      .enum(["warn", "reject", "reject-rfc9728"])
      .optional(),
  })
  .strict()
  .meta({ id: "EmulatedOAuthPreflightConfig" });

type _ConfigKeys = Expect<
  KeysCovered<
    z.infer<typeof preflightConfig>,
    EmulatedOAuthPreflightConfig,
    never
  >
>;
type _ConfigPasses = Expect<
  PassesThrough<
    z.infer<typeof preflightConfig>,
    EmulatedOAuthPreflightConfig,
    "completeAuthorization" | "requestExecutor"
  >
>;

const redirectInput = z
  .object({ capturedRedirectUris: names.optional(), callbackUrl: z.string() })
  .strict()
  .meta({ id: "CompletionSafeRedirectInput" });

const registrationResponse = z
  .object({ status: z.number(), body: z.unknown() })
  .strict()
  .meta({ id: "RegistrationResponse" });

type _RedirectKeys = Expect<
  KeysCovered<
    z.infer<typeof redirectInput>,
    Parameters<typeof planCompletionSafeRedirects>[0],
    never
  >
>;
type _ResponseKeys = Expect<
  KeysCovered<
    z.infer<typeof registrationResponse>,
    Parameters<typeof isInvalidRedirectUriRejection>[0],
    never
  >
>;

export type OAuthEmulationDriftChecks = [
  _DivergenceKinds,
  _EmulationKeys,
  _DerivedKeys,
  _DerivedPasses,
  _V1Keys,
  _V1Passes,
  _V2Keys,
  _V2Passes,
  _ResultKeys,
  _RequestKeys,
  _ConfigKeys,
  _ConfigPasses,
  _RedirectKeys,
  _ResponseKeys,
];

export const oauthEmulationMethods = {
  "functions.deriveOAuthEmulation": {
    params: z.object({ profile }).strict(),
    result: z.unknown(),
  },
  "functions.runEmulatedOAuthPreflight": {
    params: z.object({ config: preflightConfig }).strict(),
    result: z.unknown(),
  },
  "functions.planCompletionSafeRedirects": {
    params: z.object({ input: redirectInput }).strict(),
    result: z.unknown(),
  },
  /** True only for exactly HTTP 400 with `{error: "invalid_redirect_uri"}`. */
  "functions.isInvalidRedirectUriRejection": {
    params: z.object({ response: registrationResponse }).strict(),
    result: z.boolean(),
  },
} as const;
