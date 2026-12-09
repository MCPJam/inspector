import type { OAuthClientProvider } from "@modelcontextprotocol/client";
import { z } from "zod";

import type { UnauthorizedRefreshResult } from "../../mcp-client-manager/types.js";
import { callbackRef, type Equal, type Expect } from "./common.js";

/**
 * An OAuth client provider that lives in the client. Its getters are read
 * once, when the config is sent; its methods are client callbacks.
 */
const providerGetters = {
  redirectUrl: z.string().optional(),
  clientMetadataUrl: z.string().optional(),
  clientMetadata: z.looseObject({ redirect_uris: z.array(z.string()) }),
};

const providerMethods = z
  .object({
    tokens: callbackRef,
    saveTokens: callbackRef,
    clientInformation: callbackRef,
    redirectToAuthorization: callbackRef,
    saveCodeVerifier: callbackRef,
    codeVerifier: callbackRef,
    state: callbackRef.optional(),
    saveClientInformation: callbackRef.optional(),
    invalidateCredentials: callbackRef.optional(),
    saveAuthorizationServerUrl: callbackRef.optional(),
    authorizationServerUrl: callbackRef.optional(),
    saveResourceUrl: callbackRef.optional(),
    resourceUrl: callbackRef.optional(),
    saveDiscoveryState: callbackRef.optional(),
    discoveryState: callbackRef.optional(),
  })
  .strict();

export const oauthClientProvider = z
  .object({ ...providerGetters, methods: providerMethods })
  .strict()
  .meta({ id: "OAuthClientProviderWire" });

export type WireOAuthClientProvider = z.infer<typeof oauthClientProvider>;

/**
 * Provider members not carried: each takes or returns a JavaScript object
 * (a URL, URLSearchParams, Headers, or a DPoP key session) rather than data.
 */
type ProviderOmitted =
  | "addClientAuthentication"
  | "dpop"
  | "validateResourceURL"
  | "prepareTokenRequest";

type _ProviderKeys = Expect<
  Equal<
    keyof typeof providerGetters | keyof z.infer<typeof providerMethods>,
    Exclude<keyof OAuthClientProvider, ProviderOmitted>
  >
>;

/** `onUnauthorized` answers with a replacement access token. */
export const unauthorizedRefreshResult = z
  .object({ accessToken: z.string().min(1) })
  .strict();

/** `onRetryRejected` is a function; the client can't send one back. */
type _RefreshKeys = Expect<
  Equal<
    keyof z.infer<typeof unauthorizedRefreshResult>,
    Exclude<keyof UnauthorizedRefreshResult, "onRetryRejected">
  >
>;

export type AuthDriftChecks = [_ProviderKeys, _RefreshKeys];
