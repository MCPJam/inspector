import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { appReducer } from "../app-reducer";
import type { AppAction, AppState } from "../app-types";
import { ACTIONS, firstState, SETTINGS, TOUCHES } from "./app-state-draws";

/**
 * What every action must leave alone, and what each one promises, checked over
 * random runs of actions. States are frozen, so changing one in place throws.
 */
function freeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.values(value).forEach(freeze);
  return Object.freeze(value);
}

const sameKeys = (a: object, b: object) =>
  Object.keys(a).sort().join() === Object.keys(b).sort().join();

/** Whether `now` is `was` with just these fields set. A save moves `updatedAt`. */
const onlyChanged = (was: object, now: object, fields: object) => {
  const { updatedAt: _, ...expected } = { updatedAt: 0, ...was, ...fields };
  const { updatedAt: __, ...actual } = { updatedAt: 0, ...now };
  return JSON.stringify(sorted(expected)) === JSON.stringify(sorted(actual));
};
const sorted = (value: object) => Object.entries(value).sort();

const activeServers = (state: AppState) =>
  state.projects[state.activeProjectId]?.servers ?? {};

/** The server or project an action names, when it cannot act without it. */
function target(state: AppState, action: AppAction): unknown {
  switch (action.type) {
    case "CONNECT_CANCELLED":
    case "PROTOCOL_PIN_UNSUPPORTED":
    case "SET_INITIALIZATION_INFO":
      return state.servers[action.name];
    case "CONNECT_FAILURE":
    case "DISCONNECT":
    case "SET_SERVER_OAUTH_TRACE":
      // A server synced from the cloud may so far exist only in the project.
      return state.servers[action.name] ?? activeServers(state)[action.name];
    case "UPDATE_PROJECT":
    case "UPDATE_PROJECT_SERVER":
    case "UPDATE_PROJECT_CLIENT_CONFIG_SLICE":
    case "SWITCH_PROJECT":
    case "DUPLICATE_PROJECT":
      return state.projects[action.projectId];
    default:
      return true;
  }
}

/** What an action promises about the server it names. */
function serverPromises(
  before: AppState,
  after: AppState,
  action: Extract<AppAction, { name: string }>,
): Record<string, boolean> {
  const { name } = action;
  const known = before.servers[name] ?? activeServers(before)[name];
  const now = after.servers[name];
  const status = now?.connectionStatus;
  const inBothPlaces = activeServers(after)[name] === now;
  const unselected = {
    "is not the selected server":
      after.selectedServer ===
      (before.selectedServer === name ? "none" : before.selectedServer),
    "is not in the multi-selection":
      after.selectedMultipleServers.join() ===
      before.selectedMultipleServers.filter((n) => n !== name).join(),
  };
  switch (action.type) {
    case "UPSERT_SERVER":
      return { "is stored": now === action.server };
    case "SELECT_SERVER":
      return { "is selected": after.selectedServer === name };
    case "CONNECT_REQUEST":
    case "RECONNECT_REQUEST": {
      const quiet =
        action.type === "RECONNECT_REQUEST" && action.preserveConnected;
      const stays = quiet && known?.connectionStatus === "connected";
      const selected = action.select ? name : before.selectedServer;
      return {
        "starts connecting, or stays connected for a quiet check":
          status === (stays ? "connected" : "connecting"),
        "is enabled": now?.enabled === true,
        "is selected only when asked": after.selectedServer === selected,
        "takes the config it connects with":
          action.type === "RECONNECT_REQUEST" || now?.config === action.config,
      };
    }
    case "CONNECT_SUCCESS": {
      const usedOAuth = known?.useOAuth === true || action.tokens !== undefined;
      return {
        "is connected": status === "connected",
        "is enabled": now?.enabled === true,
        "forgets past failures":
          now?.retryCount === 0 &&
          now.lastError === undefined &&
          now.lastNormalizedError === undefined,
        "takes the config, tokens and trace":
          now?.config === action.config &&
          now.oauthTokens === action.tokens &&
          now.lastOAuthTrace === action.oauthTrace,
        "believes an explicit answer about OAuth over a past one":
          now?.useOAuth === (action.useOAuth ?? usedOAuth),
        "is the same in the project": inBothPlaces,
      };
    }
    case "CONNECT_FAILURE":
      return {
        "is failed": status === "failed",
        "says why":
          now?.lastError === action.error && !!now.lastNormalizedError,
        "keeps its retry count": now?.retryCount === known?.retryCount,
      };
    case "CONNECT_CANCELLED":
      return {
        "goes back to what it was":
          status === (action.wasConnected ? "connected" : "disconnected"),
      };
    case "PROTOCOL_PIN_UNSUPPORTED":
      return {
        "remembers the pin": now?.unsupportedHostProtocolPin === action.pin,
        "keeps its connection": status === known?.connectionStatus,
      };
    case "SET_INITIALIZATION_INFO":
      return {
        "stores what the server said":
          now?.initializationInfo === action.initInfo,
        "is the same in the project": inBothPlaces,
      };
    case "SET_SERVER_OAUTH_TRACE":
      return {
        "stores the trace": now?.lastOAuthTrace === action.oauthTrace,
        "keeps its connection": status === known?.connectionStatus,
        "is the same in the project": inBothPlaces,
      };
    case "DISCONNECT":
      return {
        "is off": status === "disconnected" && now?.enabled === false,
        "keeps the last error unless there is a new one":
          now?.lastError === (action.error ?? known?.lastError),
        "explains a new error":
          action.error === undefined || !!now?.lastNormalizedError,
        ...unselected,
      };
    case "REMOVE_SERVER":
      return {
        "is gone here and from the project":
          !now && !activeServers(after)[name],
        ...unselected,
      };
    case "UPDATE_PROJECT_SERVER":
      return {
        "is stored in that project":
          after.projects[action.projectId]?.servers[name] === action.server,
      };
  }
}

/** What an action that names no server promises. */
function promises(
  before: AppState,
  after: AppState,
  action: AppAction,
): Record<string, boolean> {
  if ("name" in action) return serverPromises(before, after, action);
  const list = Object.values(after.servers);
  const nothingSelected =
    after.selectedServer === "none" && !after.selectedMultipleServers.length;
  switch (action.type) {
    case "HYDRATE_STATE":
      return { "the state is replaced": after === action.payload };
    case "CLEAR_RUNTIME_STATE":
      return { "every server is forgotten": !list.length && nothingSelected };
    case "SET_MULTI_SELECTED":
      return { "the names": after.selectedMultipleServers === action.names };
    case "SET_MULTI_MODE":
      return {
        "the mode": after.isMultiSelectMode === action.enabled,
        "turning it on starts empty, turning it off keeps the selection":
          after.selectedMultipleServers.join() ===
          (action.enabled ? "" : before.selectedMultipleServers.join()),
      };
    case "SWITCH_PROJECT":
      return {
        "the project is active": after.activeProjectId === action.projectId,
        "its servers are listed, all off":
          sameKeys(after.servers, activeServers(after)) &&
          list.every((server) => server.connectionStatus === "disconnected"),
        "nothing is selected": nothingSelected,
      };
    case "SET_DEFAULT_PROJECT":
      return {
        "one project is the default": Object.values(after.projects).every(
          (project) => project.isDefault === (project.id === action.projectId),
        ),
      };
    case "CREATE_PROJECT":
    case "IMPORT_PROJECT":
      return {
        "the project is stored":
          after.projects[action.project.id] === action.project,
      };
    case "DELETE_PROJECT":
      return { "the project is gone": !(action.projectId in after.projects) };
    case "UPDATE_PROJECT":
      return {
        "it takes the updates and keeps the rest": onlyChanged(
          before.projects[action.projectId]!,
          after.projects[action.projectId]!,
          { ...action.updates },
        ),
      };
    case "UPDATE_PROJECT_CLIENT_CONFIG_SLICE": {
      const { kind, ...slice } = action.slice;
      const now = after.projects[action.projectId]!.clientConfig;
      const blank = {
        version: 1,
        connectionDefaults: undefined,
        clientCapabilities: {},
        hostContext: {},
      };
      const was = before.projects[action.projectId]!.clientConfig ?? blank;
      return {
        [`saving the ${kind} settings keeps the others`]:
          now !== undefined && onlyChanged(was, now, slice),
      };
    }
    case "DUPLICATE_PROJECT": {
      const source = before.projects[action.projectId]!;
      const added = Object.values(after.projects).filter(
        (project) => !(project.id in before.projects),
      );
      const copy = added[0];
      return {
        "one copy appears, under a new name, and is not the default":
          added.length === 1 &&
          copy?.name === action.newName &&
          copy.isDefault === false &&
          copy.servers === source.servers,
      };
    }
    case "SYNC_AGENT_STATUS": {
      const saved = activeServers(before);
      const found: Record<string, boolean> = {};
      const holds = (promise: string, kept: boolean) => {
        found[promise] = (found[promise] ?? true) && kept;
      };
      for (const name of new Set([
        ...Object.keys(before.servers),
        ...action.servers.map(({ id }) => id),
      ])) {
        const was = before.servers[name];
        const now = after.servers[name];
        const listed = action.servers.find(({ id }) => id === name);
        if (
          was?.connectionStatus === "connecting" ||
          action.keep?.includes(name)
        ) {
          if (was) holds("a server it is out of date for is kept", now === was);
        } else if (was || listed?.config) {
          holds(
            "the list decides who is connected",
            now?.connectionStatus === (listed?.status ?? "disconnected"),
          );
          holds(
            "a listed config replaces the old one",
            now?.config === (listed?.config ?? was?.config),
          );
          holds(
            "what the server hid is remembered",
            !(listed?.config && "hasEnv" in listed.config) ||
              !!(now?.hasEnv && now.hasHeaders && now.hasBearerToken),
          );
        } else holds("a stranger without a config is not added", !now);
        const project = activeServers(after)[name];
        holds(
          "a saved server is not overwritten",
          !saved[name] || project === saved[name],
        );
        if (listed?.config && !saved[name]) {
          holds(
            "a new server is saved, off and without tokens",
            project?.connectionStatus === "disconnected" &&
              project.oauthTokens === undefined &&
              project.config === after.servers[name]?.config,
          );
          const settings = ["enabled", "useOAuth", ...Object.keys(SETTINGS)];
          holds(
            "a new server is saved with every setting",
            settings.every(
              (key) => Reflect.get(project!, key) === Reflect.get(now!, key),
            ),
          );
        }
      }
      return found;
    }
  }
  return {};
}

it("keeps every action's promises and touches nothing else", async () => {
  const report = await checkProperty(
    (draw) => {
      let before = freeze(firstState(draw));
      for (const step of draw.list(5, () =>
        draw.pick(Object.values(ACTIONS)),
      )) {
        const action = freeze(step(draw));
        const after = freeze(appReducer(before, action));
        draw.note(JSON.stringify(action));
        if (!target(before, action)) {
          draw.saw("an unknown target");
          if (after !== before) return "an unknown target changes nothing";
          continue;
        }
        draw.saw(action.type);
        for (const [promise, kept] of Object.entries(
          promises(before, after, action),
        )) {
          if (!kept) return `${action.type}: ${promise}`;
        }
        const touches = TOUCHES[action.type];
        for (const part of TOUCHES.HYDRATE_STATE) {
          if (!touches.includes(part) && after[part] !== before[part]) {
            return `${action.type} leaves ${part} alone`;
          }
        }
        const projectId = "projectId" in action && action.projectId;
        if (projectId && action.type !== "SET_DEFAULT_PROJECT") {
          const others = Object.keys(before.projects).filter(
            (id) => id !== projectId,
          );
          if (others.some((id) => before.projects[id] !== after.projects[id])) {
            return `${action.type} leaves other projects alone`;
          }
        }
        if ("name" in action) {
          for (const servers of [
            [before.servers, after.servers],
            ...Object.keys(before.projects).map((id) => [
              before.projects[id]!.servers,
              after.projects[id]?.servers ?? {},
            ]),
          ]) {
            const others = Object.keys(servers[0]!).filter(
              (name) => name !== action.name,
            );
            if (
              others.some((name) => servers[0]![name] !== servers[1]![name])
            ) {
              return `${action.type} leaves other servers alone`;
            }
          }
        }
        before = after;
      }
    },
    { runs: 8_000, seed: 20261226 },
  );
  // Every action ran on a real target often enough to mean something.
  const { "an unknown target": unknown, ...ran } = report.saw;
  expect(unknown).toBeGreaterThan(200);
  expect(Object.keys(ran).sort()).toEqual(Object.keys(ACTIONS).sort());
  expect(Math.min(...Object.values(ran))).toBeGreaterThan(200);
});
