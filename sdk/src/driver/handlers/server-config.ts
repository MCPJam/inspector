import type { OAuthClientProvider } from "@modelcontextprotocol/client";
import { z } from "zod";

import type {
  MCPServerConfig,
  UnauthorizedRefreshHandler,
} from "../../mcp-client-manager/types.js";
import type { DriverContext, MethodParams } from "../context.js";
import type { CallbackRef } from "../protocol/common.js";
import {
  unauthorizedRefreshResult,
  type WireOAuthClientProvider,
} from "../protocol/auth.js";

type WireServerConfig =
  MethodParams<"MCPClientManager.connectToServer">["config"];

/**
 * A callback whose answer is checked against `schema`; the client is another
 * process, so its answer is data to validate, not a value to trust. A client
 * that answers `None`/`null` means "nothing", as `undefined` does in TS.
 */
function asking<T extends z.ZodType>(
  ctx: DriverContext,
  ref: CallbackRef,
  schema: T
): (...args: unknown[]) => Promise<z.output<T>> {
  const call = ctx.callback(ref);
  return async (...args) => schema.parse((await call(...args)) ?? undefined);
}

function maybe(
  ctx: DriverContext,
  ref: CallbackRef | undefined
): ((...args: unknown[]) => Promise<void>) | undefined {
  if (!ref) return undefined;
  const call = ctx.callback(ref);
  return async (...args) => {
    await call(...args);
  };
}

const tokens = z
  .looseObject({ access_token: z.string(), token_type: z.string() })
  .optional();
const clientInformation = z.looseObject({ client_id: z.string() }).optional();
const optionalString = z.string().optional();
const discoveryState = z
  .looseObject({ authorizationServerUrl: z.string() })
  .optional();

/** Builds the engine's provider from the client's getters and callbacks. */
function oauthProvider(
  ctx: DriverContext,
  wire: WireOAuthClientProvider
): OAuthClientProvider {
  const { methods } = wire;
  const optional = <T extends z.ZodType>(
    ref: CallbackRef | undefined,
    schema: T
  ) => (ref ? asking(ctx, ref, schema) : undefined);
  const state = optional(methods.state, z.string());
  const authorizationServerUrl = optional(
    methods.authorizationServerUrl,
    optionalString
  );
  const resourceUrl = optional(methods.resourceUrl, optionalString);
  const loadDiscoveryState = optional(methods.discoveryState, discoveryState);
  const saveClientInformation = maybe(ctx, methods.saveClientInformation);
  const invalidateCredentials = maybe(ctx, methods.invalidateCredentials);
  const saveAuthorizationServerUrl = maybe(
    ctx,
    methods.saveAuthorizationServerUrl
  );
  const saveResourceUrl = maybe(ctx, methods.saveResourceUrl);
  const saveDiscoveryState = maybe(ctx, methods.saveDiscoveryState);
  const saveTokens = maybe(ctx, methods.saveTokens);
  const saveCodeVerifier = maybe(ctx, methods.saveCodeVerifier);
  const redirect = maybe(ctx, methods.redirectToAuthorization);

  return {
    get redirectUrl() {
      return wire.redirectUrl;
    },
    get clientMetadata() {
      return wire.clientMetadata;
    },
    ...(wire.clientMetadataUrl && {
      clientMetadataUrl: wire.clientMetadataUrl,
    }),
    tokens: asking(ctx, methods.tokens, tokens),
    clientInformation: asking(
      ctx,
      methods.clientInformation,
      clientInformation
    ),
    codeVerifier: asking(ctx, methods.codeVerifier, z.string()),
    async saveTokens(value) {
      await saveTokens?.(value);
    },
    async saveCodeVerifier(value) {
      await saveCodeVerifier?.(value);
    },
    async redirectToAuthorization(url) {
      await redirect?.(url.href);
    },
    ...(state && { state }),
    ...(saveClientInformation && { saveClientInformation }),
    ...(invalidateCredentials && { invalidateCredentials }),
    ...(saveAuthorizationServerUrl && { saveAuthorizationServerUrl }),
    ...(authorizationServerUrl && { authorizationServerUrl }),
    ...(saveResourceUrl && { saveResourceUrl }),
    ...(resourceUrl && { resourceUrl }),
    ...(saveDiscoveryState && { saveDiscoveryState }),
    ...(loadDiscoveryState && { discoveryState: loadDiscoveryState }),
  };
}

function refreshHandler(
  ctx: DriverContext,
  ref: CallbackRef
): UnauthorizedRefreshHandler {
  const ask = asking(ctx, ref, unauthorizedRefreshResult);
  // The error is an engine object; the client gets its name and message.
  return ({ serverId, error }) =>
    ask({
      serverId,
      error:
        error instanceof Error
          ? { name: error.name, message: error.message }
          : { message: String(error) },
    });
}

/**
 * Turns the auth callbacks in any server fields into functions: a full HTTP
 * config, or partial server options such as `runConformance`'s `apps`.
 */
export function serverOptionsFromWire<
  T extends {
    authProvider?: WireOAuthClientProvider;
    onUnauthorized?: CallbackRef;
  },
>(ctx: DriverContext, { authProvider, onUnauthorized, ...rest }: T) {
  return {
    ...rest,
    ...(authProvider && { authProvider: oauthProvider(ctx, authProvider) }),
    ...(onUnauthorized && {
      onUnauthorized: refreshHandler(ctx, onUnauthorized),
    }),
  };
}

/** Turns the wire config into the engine's: callbacks become functions. */
export function serverConfigFromWire(
  ctx: DriverContext,
  config: WireServerConfig
): MCPServerConfig {
  if (!("url" in config)) return config;
  return serverOptionsFromWire(ctx, config);
}
