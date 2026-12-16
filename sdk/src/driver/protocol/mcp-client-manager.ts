import { z } from "zod";

import { MCP_PROTOCOL_VERSIONS } from "../../mcp-client-manager/mcp-protocol-version.js";
import type {
  ClientRequestOptions,
  HttpServerConfig,
  MCPClientManagerOptions,
  StdioServerConfig,
} from "../../mcp-client-manager/types.js";
import { VERSION_NEGOTIATION_PREFERENCES } from "../../mcp-client-manager/version-negotiation.js";
import { oauthClientProvider, type AuthDriftChecks } from "./auth.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type NeverKeys,
  type PassesThrough,
} from "./common.js";

/** Fields every server config shares that the protocol carries today. */
const baseServerConfig = {
  timeout: z.number().int().positive().optional(),
  version: z.string().optional(),
  clientInfo: z
    .object({ name: z.string().optional(), version: z.string().optional() })
    .catchall(z.unknown())
    .optional(),
  supportedProtocolVersions: z.array(z.string()).optional(),
  mirrorToolParamHeaders: z.boolean().optional(),
  firstPageOnly: z.boolean().optional(),
  suppressListenChannel: z.boolean().optional(),
  dropToolListChanged: z.boolean().optional(),
  supportsMrtr: z.boolean().optional(),
  toolCallCancellation: z
    .object({ legacy: z.boolean().optional(), modern: z.boolean().optional() })
    .strict()
    .optional(),
  logJsonRpc: z.boolean().optional(),
  credentialSource: z.literal("mcpjam-backend").optional(),
};

/**
 * Server-config fields not carried: the events wire profile is plan step 17,
 * the capability fields aren't documented, the loggers are undocumented
 * callbacks, and `baseFetch` can't cross a process boundary. Nor, then, can
 * `admissionWaitMs`, which only allows for a `baseFetch` that queues requests.
 */
export type BaseOmitted =
  | "eventsWireProfile"
  | "admissionWaitMs"
  | "capabilities"
  | "clientCapabilities"
  | "modernClientCapabilities"
  | "eraCapabilities"
  | "onError"
  | "rpcLogger"
  | "httpLogger"
  | "baseFetch";

export const stdioServerConfig = z
  .object({
    ...baseServerConfig,
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    stderr: z.enum(["inherit", "pipe", "ignore"]).optional(),
  })
  .strict()
  .meta({ id: "StdioServerConfig" });

type _StdioKeys = Expect<
  KeysCovered<
    z.infer<typeof stdioServerConfig>,
    StdioServerConfig,
    BaseOmitted | NeverKeys<StdioServerConfig>
  >
>;
type _StdioPasses = Expect<
  PassesThrough<z.infer<typeof stdioServerConfig>, StdioServerConfig>
>;

export const httpServerConfig = z
  .object({
    ...baseServerConfig,
    url: z.string(),
    accessToken: z.string().optional(),
    /** Narrowed: only headers cross the pipe. */
    requestInit: z
      .object({ headers: z.record(z.string(), z.string()).optional() })
      .strict()
      .optional(),
    credentialHeaderNames: z.array(z.string()).optional(),
    refreshToken: z.string().optional(),
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    sessionId: z.string().optional(),
    preferSSE: z.boolean().optional(),
    disableSseFallback: z.boolean().optional(),
    mcpProtocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
    versionNegotiation: z.enum(VERSION_NEGOTIATION_PREFERENCES).optional(),
    reconnectionOptions: z
      .object({
        maxReconnectionDelay: z.number(),
        initialReconnectionDelay: z.number(),
        reconnectionDelayGrowFactor: z.number(),
        maxRetries: z.number().int(),
      })
      .strict()
      .optional(),
    authProvider: oauthClientProvider.optional(),
    onUnauthorized: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "HttpServerConfig" });

/**
 * HTTP fields not carried: `eventSourceInit` holds a JavaScript fetch
 * override, and `onTokensRotated` isn't documented.
 */
export type HttpOmitted = "eventSourceInit" | "onTokensRotated";

type _HttpKeys = Expect<
  KeysCovered<
    z.infer<typeof httpServerConfig>,
    HttpServerConfig,
    BaseOmitted | HttpOmitted | NeverKeys<HttpServerConfig>
  >
>;
type _HttpPasses = Expect<
  PassesThrough<
    z.infer<typeof httpServerConfig>,
    HttpServerConfig,
    "authProvider" | "onUnauthorized"
  >
>;

export const serverConfig = z.union([stdioServerConfig, httpServerConfig]);

const retryPolicy = z
  .object({ retries: z.number().int().min(0), retryDelayMs: z.number().min(0) })
  .strict()
  .meta({ id: "RetryPolicy" });

/** Per-call options. Converted: none; every field passes to the engine. */
export const requestOptions = z
  .object({
    timeout: z.number().positive().optional(),
    resetTimeoutOnProgress: z.boolean().optional(),
    maxTotalTimeout: z.number().positive().optional(),
    cacheMode: z.enum(["use", "refresh", "bypass"]).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    allowInputRequired: z.boolean().optional(),
  })
  .strict()
  .meta({ id: "RequestOptions" });

/**
 * Request-option fields not carried: signals can't cross a process boundary,
 * and the progress, stream, resumption and list-error hooks aren't documented.
 */
type RequestOmitted =
  | "signal"
  | "requestSignal"
  | "onprogress"
  | "onRequestStreamEnd"
  | "relatedRequestId"
  | "resumptionToken"
  | "onresumptiontoken"
  | "onMethodUnavailable";

type _RequestKeys = Expect<
  KeysCovered<
    z.infer<typeof requestOptions>,
    ClientRequestOptions,
    RequestOmitted
  >
>;
type _RequestPasses = Expect<
  PassesThrough<z.infer<typeof requestOptions>, ClientRequestOptions>
>;

/** Manager options. Converted: the three loggers, which are callbacks. */
const managerOptions = z
  .object({
    defaultClientName: z.string().optional(),
    defaultClientVersion: z.string().optional(),
    defaultClientInfoExtras: z.record(z.string(), z.unknown()).optional(),
    defaultSupportedProtocolVersions: z.array(z.string()).optional(),
    defaultTimeout: z.number().int().positive().optional(),
    defaultLogJsonRpc: z.boolean().optional(),
    retryPolicy: retryPolicy.optional(),
    lazyConnect: z.boolean().optional(),
    negotiationOutcomeLogger: callbackRef.optional(),
    cacheEventLogger: callbackRef.optional(),
    rpcLogger: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "MCPClientManagerOptions" });

/**
 * Manager options not carried: capabilities, extension handlers and the
 * elicitation timeout are plan step 6; `baseFetch` can't cross a process
 * boundary; the other observers aren't documented.
 */
type ManagerOmitted =
  | "extensionRequestHandlers"
  | "defaultCapabilities"
  | "elicitationTimeoutExtensionMs"
  | "baseFetch"
  | "featureObserver"
  | "httpLogger"
  | "progressHandler"
  | "traceContextProvider";

type _ManagerKeys = Expect<
  KeysCovered<
    z.infer<typeof managerOptions>,
    MCPClientManagerOptions,
    ManagerOmitted
  >
>;
type _ManagerPasses = Expect<
  PassesThrough<
    z.infer<typeof managerOptions>,
    MCPClientManagerOptions,
    "negotiationOutcomeLogger" | "cacheEventLogger" | "rpcLogger"
  >
>;

/** MCP request params: the documented keys, plus any others passed through. */
const meta = z.record(z.string(), z.unknown()).optional();
const cursorParams = z
  .object({ cursor: z.string().optional(), _meta: meta })
  .catchall(z.unknown());

const serverCall = { self: handleRef, serverId: z.string() };

export const mcpClientManagerMethods = {
  "MCPClientManager.new": {
    params: z
      .object({
        servers: z.record(z.string(), serverConfig).optional(),
        options: managerOptions.optional(),
      })
      .strict(),
    result: handleResult,
  },
  "MCPClientManager.connectToServer": {
    params: z
      .object({ self: handleRef, serverId: z.string(), config: serverConfig })
      .strict(),
    result: z.null(),
  },
  "MCPClientManager.listServers": {
    params: z.object({ self: handleRef }).strict(),
    result: z.array(z.string()),
  },
  "MCPClientManager.listTools": {
    params: z.object({ self: handleRef, serverId: z.string() }).strict(),
    result: z.unknown(),
  },
  "MCPClientManager.getTools": {
    params: z
      .object({ self: handleRef, serverIds: z.array(z.string()).optional() })
      .strict(),
    result: z.object({ handle: z.string(), tools: z.array(z.unknown()) }),
  },
  "MCPClientManager.executeTool": {
    params: z
      .object({
        self: handleRef,
        serverId: z.string(),
        toolName: z.string(),
        args: z.record(z.string(), z.unknown()).optional(),
        options: requestOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.pingServer": {
    params: z
      .object({ ...serverCall, options: requestOptions.optional() })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.listResources": {
    params: z
      .object({
        ...serverCall,
        params: cursorParams.optional(),
        options: requestOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.readResource": {
    params: z
      .object({
        ...serverCall,
        params: z
          .object({ uri: z.string(), _meta: meta })
          .catchall(z.unknown()),
        options: requestOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.listPrompts": {
    params: z
      .object({
        ...serverCall,
        params: cursorParams.optional(),
        options: requestOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.getPrompt": {
    params: z
      .object({
        ...serverCall,
        params: z
          .object({
            name: z.string(),
            arguments: z.record(z.string(), z.string()).optional(),
            _meta: meta,
          })
          .catchall(z.unknown()),
        options: requestOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "MCPClientManager.setMrtrInputCollector": {
    params: z
      .object({
        self: handleRef,
        serverId: z.string(),
        collect: callbackRef,
        selectFormSchema: callbackRef.optional(),
        extensionClaims: z.array(z.string()).optional(),
      })
      .strict(),
    result: z.null(),
  },
  "MCPClientManager.clearMrtrInputCollector": {
    params: z.object(serverCall).strict(),
    result: z.null(),
  },
  "MCPClientManager.disconnectServer": {
    params: z.object({ self: handleRef, serverId: z.string() }).strict(),
    result: z.null(),
  },
  "MCPClientManager.disconnectAllServers": {
    params: z.object({ self: handleRef }).strict(),
    result: z.null(),
  },
} as const;

/** Compile-time drift checks; see `KeysCovered` and `PassesThrough`. */
export type DriftChecks = [
  _StdioKeys,
  _StdioPasses,
  _HttpKeys,
  _HttpPasses,
  _RequestKeys,
  _RequestPasses,
  _ManagerKeys,
  _ManagerPasses,
  ...AuthDriftChecks,
];
