import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import type { Draw } from "@mcpjam/testing/property";
import type { OAuthTrace } from "@/lib/oauth/oauth-trace";
import { EMPTY_OAUTH_TEST_PROFILE } from "@/lib/oauth/profile";
import type {
  AppAction,
  AppState,
  Project,
  ServerWithName,
} from "../app-types";

/** Random app states and actions, for the reducer's rules. */
const THEN = new Date(0);
const NAMES = ["a", "b", "c"];
const PROJECT_IDS = ["p1", "p2", "gone"];
const TRACE: OAuthTrace = {
  version: 1,
  source: "hosted_callback",
  currentStep: "idle",
  steps: [],
  httpHistory: [],
};

type Action<T extends AppAction["type"]> = Extract<AppAction, { type: T }>;

/** What belongs to a connection rather than to the server someone saved. */
type Runtime =
  | "connectionStatus"
  | "retryCount"
  | "lastError"
  | "lastNormalizedError"
  | "lastOAuthTrace"
  | "unsupportedHostProtocolPin"
  | "oauthTokens";
type Always = "name" | "config" | "lastConnectionTime" | "enabled" | "useOAuth";

/** Every optional setting. Typed so that a new one has to be added here. */
export const SETTINGS: Required<Omit<ServerWithName, Runtime | Always>> = {
  publishedPluginId: "plugin",
  oauthFlowProfile: EMPTY_OAUTH_TEST_PROFILE,
  initializationInfo: { protocolVersion: "2025-11-25" },
  oauthProtocolMode: "2025-11-25",
  hasClientSecret: true,
  hasEnv: true,
  hasHeaders: true,
  hasBearerToken: true,
  xaaAuthzIssuer: "https://issuer.example",
  xaaAllowPathScopedIssuer: true,
  oauthAllowPathScopedIssuer: true,
  useXaa: false,
  authServerMode: "own",
  xaaSubject: "subject",
  xaaEmail: "person@example.com",
  xaaIdentityAssertionFormat: "saml",
  registrationMode: "dcr",
  xaaClientAuth: "private_key_jwt",
  xaaDcrClientId: "client",
  xaaDcrTokenEndpointAuthMethod: "none",
  xaaDcrIssuer: "https://issuer.example",
  xaaDcrClientSecretExpiresAt: 0,
  xaaDcrRegisteredAt: 0,
  xaaDcrStatus: "registered",
  hasXaaDcrRegistration: false,
  authMethod: "oauth",
};

const SECRET_FLAGS = { hasEnv: true, hasHeaders: true, hasBearerToken: true };
const config = (draw: Draw): MCPServerConfig => ({
  url: `https://${draw.pick(["one", "two"])}.example/mcp`,
  // The server names what it hid from the browser on the config it returns.
  ...draw.pick([{}, SECRET_FLAGS]),
});

function server(draw: Draw, name: string): ServerWithName {
  return {
    name,
    config: { url: "https://saved.example/mcp" },
    lastConnectionTime: THEN,
    connectionStatus: draw.pick([
      "disconnected",
      "connected",
      "connecting",
      "failed",
    ]),
    retryCount: draw.pick([0, 2]),
    enabled: draw.pick([true, false]),
    lastError: draw.pick([undefined, "old error"]),
    useOAuth: draw.pick([undefined, true, false]),
    ...draw.pick([{}, SETTINGS]),
  };
}

const servers = (draw: Draw) =>
  Object.fromEntries(
    NAMES.filter(() => draw.choice(1) === 1).map((name) => [
      name,
      server(draw, name),
    ]),
  );

const project = (draw: Draw, id: string): Project => ({
  id,
  name: id,
  servers: servers(draw),
  createdAt: THEN,
  updatedAt: THEN,
  isDefault: id === "p1",
  clientConfig: draw.pick([
    undefined,
    {
      version: 1,
      clientCapabilities: { old: true },
      hostContext: { old: true },
    },
  ]),
});

export function firstState(draw: Draw): AppState {
  return {
    projects: { p1: project(draw, "p1"), p2: project(draw, "p2") },
    activeProjectId: "p1",
    servers: servers(draw),
    selectedServer: draw.pick(["none", ...NAMES]),
    selectedMultipleServers: draw.pick([[], ["a"], ["a", "b"]]),
    isMultiSelectMode: draw.pick([false, true]),
  };
}

/** Draws each action. Typed by name, so a new action has to be added here. */
export const ACTIONS: { [T in AppAction["type"]]: (draw: Draw) => Action<T> } =
  {
    HYDRATE_STATE: (draw) => ({
      type: "HYDRATE_STATE",
      payload: firstState(draw),
    }),
    CLEAR_RUNTIME_STATE: () => ({ type: "CLEAR_RUNTIME_STATE" }),
    UPSERT_SERVER: (draw) => {
      const name = draw.pick(NAMES);
      return { type: "UPSERT_SERVER", name, server: server(draw, name) };
    },
    CONNECT_REQUEST: (draw) => ({
      type: "CONNECT_REQUEST",
      name: draw.pick(NAMES),
      config: config(draw),
      select: draw.pick([undefined, false, true]),
    }),
    CONNECT_SUCCESS: (draw) => ({
      type: "CONNECT_SUCCESS",
      name: draw.pick(NAMES),
      config: config(draw),
      tokens: draw.pick([undefined, { access_token: "t", refresh_token: "r" }]),
      useOAuth: draw.pick([undefined, true, false]),
      oauthTrace: draw.pick([undefined, TRACE]),
    }),
    CONNECT_FAILURE: (draw) => ({
      type: "CONNECT_FAILURE",
      name: draw.pick(NAMES),
      error: "refused",
    }),
    CONNECT_CANCELLED: (draw) => ({
      type: "CONNECT_CANCELLED",
      name: draw.pick(NAMES),
      wasConnected: draw.pick([false, true]),
    }),
    PROTOCOL_PIN_UNSUPPORTED: (draw) => ({
      type: "PROTOCOL_PIN_UNSUPPORTED",
      name: draw.pick(NAMES),
      pin: draw.pick([undefined, "2025-11-25"]),
    }),
    RECONNECT_REQUEST: (draw) => ({
      type: "RECONNECT_REQUEST",
      name: draw.pick(NAMES),
      config: config(draw),
      select: draw.pick([undefined, false, true]),
      preserveConnected: draw.pick([undefined, true]),
    }),
    DISCONNECT: (draw) => ({
      type: "DISCONNECT",
      name: draw.pick(NAMES),
      error: draw.pick([undefined, "lost"]),
    }),
    REMOVE_SERVER: (draw) => ({
      type: "REMOVE_SERVER",
      name: draw.pick(NAMES),
    }),
    SYNC_AGENT_STATUS: (draw) => ({
      type: "SYNC_AGENT_STATUS",
      servers: NAMES.filter(() => draw.choice(1) === 1).map((id) => ({
        id,
        status: draw.pick(["connected", "disconnected", "failed"] as const),
        config: draw.pick([undefined, config(draw)]),
      })),
      keep: draw.pick([undefined, [], ["a"]]),
    }),
    SELECT_SERVER: (draw) => ({
      type: "SELECT_SERVER",
      name: draw.pick(NAMES),
    }),
    SET_MULTI_SELECTED: (draw) => ({
      type: "SET_MULTI_SELECTED",
      names: draw.pick([[], ["a", "b"]]),
    }),
    SET_MULTI_MODE: (draw) => ({
      type: "SET_MULTI_MODE",
      enabled: draw.pick([false, true]),
    }),
    SET_INITIALIZATION_INFO: (draw) => ({
      type: "SET_INITIALIZATION_INFO",
      name: draw.pick(NAMES),
      initInfo: { protocolVersion: "2025-11-25" },
    }),
    SET_SERVER_OAUTH_TRACE: (draw) => ({
      type: "SET_SERVER_OAUTH_TRACE",
      name: draw.pick(NAMES),
      oauthTrace: TRACE,
    }),
    CREATE_PROJECT: (draw) => ({
      type: "CREATE_PROJECT",
      project: project(draw, "p3"),
    }),
    UPDATE_PROJECT: (draw) => ({
      type: "UPDATE_PROJECT",
      projectId: draw.pick(PROJECT_IDS),
      updates: { description: "new" },
    }),
    UPDATE_PROJECT_SERVER: (draw) => {
      const name = draw.pick(NAMES);
      const projectId = draw.pick(PROJECT_IDS);
      return {
        type: "UPDATE_PROJECT_SERVER",
        projectId,
        name,
        server: server(draw, name),
      };
    },
    UPDATE_PROJECT_CLIENT_CONFIG_SLICE: (draw) => ({
      type: "UPDATE_PROJECT_CLIENT_CONFIG_SLICE",
      projectId: draw.pick(PROJECT_IDS),
      slice: draw.pick([
        { kind: "hostContext", hostContext: { new: true } },
        {
          kind: "connection",
          connectionDefaults: undefined,
          clientCapabilities: { new: true },
        },
      ] as const),
    }),
    // The app switches away before it deletes the project on screen.
    DELETE_PROJECT: () => ({ type: "DELETE_PROJECT", projectId: "p3" }),
    SWITCH_PROJECT: (draw) => ({
      type: "SWITCH_PROJECT",
      projectId: draw.pick(PROJECT_IDS),
    }),
    SET_DEFAULT_PROJECT: (draw) => ({
      type: "SET_DEFAULT_PROJECT",
      projectId: draw.pick(["p1", "p2"]),
    }),
    IMPORT_PROJECT: (draw) => ({
      type: "IMPORT_PROJECT",
      project: project(draw, "p3"),
    }),
    DUPLICATE_PROJECT: (draw) => ({
      type: "DUPLICATE_PROJECT",
      projectId: draw.pick(PROJECT_IDS),
      newName: "copy",
    }),
  };

/** The parts of the state each action may touch. The rest must be the same object. */
export const TOUCHES: { [T in AppAction["type"]]: (keyof AppState)[] } = {
  HYDRATE_STATE: [
    "projects",
    "activeProjectId",
    "servers",
    "selectedServer",
    "selectedMultipleServers",
    "isMultiSelectMode",
  ],
  CLEAR_RUNTIME_STATE: ["servers", "selectedServer", "selectedMultipleServers"],
  UPSERT_SERVER: ["servers"],
  CONNECT_REQUEST: ["servers", "selectedServer"],
  CONNECT_SUCCESS: ["servers", "projects"],
  CONNECT_FAILURE: ["servers"],
  CONNECT_CANCELLED: ["servers"],
  PROTOCOL_PIN_UNSUPPORTED: ["servers"],
  RECONNECT_REQUEST: ["servers", "selectedServer"],
  DISCONNECT: ["servers", "selectedServer", "selectedMultipleServers"],
  REMOVE_SERVER: [
    "servers",
    "selectedServer",
    "selectedMultipleServers",
    "projects",
  ],
  SYNC_AGENT_STATUS: ["servers", "projects"],
  SELECT_SERVER: ["selectedServer"],
  SET_MULTI_SELECTED: ["selectedMultipleServers"],
  SET_MULTI_MODE: ["isMultiSelectMode", "selectedMultipleServers"],
  SET_INITIALIZATION_INFO: ["servers", "projects"],
  SET_SERVER_OAUTH_TRACE: ["servers", "projects"],
  CREATE_PROJECT: ["projects"],
  UPDATE_PROJECT: ["projects"],
  UPDATE_PROJECT_SERVER: ["projects"],
  UPDATE_PROJECT_CLIENT_CONFIG_SLICE: ["projects"],
  DELETE_PROJECT: ["projects"],
  SWITCH_PROJECT: [
    "activeProjectId",
    "servers",
    "selectedServer",
    "selectedMultipleServers",
  ],
  SET_DEFAULT_PROJECT: ["projects"],
  IMPORT_PROJECT: ["projects"],
  DUPLICATE_PROJECT: ["projects"],
};
