import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
} from "react";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import { confirmAutoOAuthEscalation } from "@/lib/oauth/auto-oauth-escalation";
import { indexProjectServersByName } from "@/lib/project-servers-by-name";
import { serverCheckQueue } from "@/lib/server-check-queue";
import type { AppAction, ServerWithName } from "@/state/app-types";
import { subscribeLostSignInSync } from "@/state/lost-sign-in-sync";
import type { RemoteServer } from "./useProjects";

interface SavedServerDisconnect {
  projectId: string;
  serverId: string;
}

export function useServerConnectionOperations(
  projectId: string,
  servers: RemoteServer[] | undefined,
  previewedHostId: string | null | undefined,
  checkWasConnectedRef: RefObject<Map<string, boolean>>,
  dispatch: Dispatch<AppAction>,
  appServersRef: RefObject<Record<string, ServerWithName>>,
) {
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const queueScope = useRef<{ projectId: string; hostId: typeof previewedHostId }>(
    null,
  );
  const tokens = useRef(new Map<string, number>());
  const prompts = useRef(
    new Map<
      string,
      { controller: AbortController; projectId: string; serverId?: string }
    >(),
  );
  const disconnectChannel = useRef<BroadcastChannel | null>(null);
  const previousCatalog = useRef<{
    projectId: string;
    servers: RemoteServer[];
  } | null>(null);

  const getOpToken = useCallback(
    (name: string) => tokens.current.get(name) ?? 0,
    [],
  );
  const nextOpToken = useCallback(
    (name: string) => {
      const token = getOpToken(name) + 1;
      tokens.current.set(name, token);
      prompts.current.get(name)?.controller.abort();
      return token;
    },
    [getOpToken],
  );
  const isStaleOp = useCallback(
    (name: string, token: number) => getOpToken(name) !== token,
    [getOpToken],
  );
  /**
   * Call before requesting the status list. The returned check says whether a
   * server was mid-connect then or has been acted on since, which makes the
   * list's answer for it out of date.
   */
  const watchForOps = useCallback(() => {
    const before = new Map(tokens.current);
    const connecting = new Set(
      Object.values(appServersRef.current)
        .filter((server) => server.connectionStatus === "connecting")
        .map((server) => server.name),
    );
    return (name: string) =>
      connecting.has(name) || isStaleOp(name, before.get(name) ?? 0);
  }, [appServersRef, isStaleOp]);

  useEffect(() => {
    const serverTokens = tokens.current;
    const unsubscribe = serverCheckQueue.onCancel((cancelledProjectId, name) => {
      nextOpToken(name);
      // On a chat handoff the API mappings are already gone. Settle
      // the outgoing project's connecting row before returning to it.
      const mapped = tryResolveProjectServer(name);
      if (
        mapped?.projectId === cancelledProjectId ||
        (!mapped &&
          queueScope.current?.projectId === cancelledProjectId &&
          appServersRef.current[name]?.connectionStatus === "connecting")
      ) {
        dispatch({
          type: "CONNECT_CANCELLED",
          name,
          wasConnected: checkWasConnectedRef.current.get(name) ?? false,
        });
      }
    });
    // Disconnect only updates runtime state, so there's no Convex update.
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("mcpjam:server-disconnect");
    disconnectChannel.current = channel;
    if (channel) {
      channel.onmessage = ({ data }: MessageEvent<SavedServerDisconnect>) => {
        if (
          typeof data?.serverId !== "string" ||
          data.projectId !== queueScope.current?.projectId
        ) {
          return;
        }
        for (const [name, prompt] of prompts.current) {
          if (
            prompt.projectId !== data.projectId ||
            prompt.serverId !== data.serverId ||
            prompt.controller.signal.aborted
          ) {
            continue;
          }
          nextOpToken(name);
          dispatch({ type: "DISCONNECT", name });
        }
      };
    }
    // Another request (Extract cases, tools, export) found a sign-in gone.
    const stopLostSignIn = subscribeLostSignInSync({
      dispatch,
      serversRef: appServersRef,
      remoteServersRef: serversRef,
    });
    return () => {
      unsubscribe();
      stopLostSignIn();
      disconnectChannel.current = null;
      channel?.close();
      for (const name of serverTokens.keys()) nextOpToken(name);
    };
  }, [appServersRef, checkWasConnectedRef, dispatch, nextOpToken]);

  useEffect(() => {
    const scope = queueScope.current;
    if (scope?.projectId !== projectId || scope.hostId !== previewedHostId) {
      queueScope.current = { projectId, hostId: previewedHostId };
      if (projectId) serverCheckQueue.keepProject(projectId);
    }
    if (!servers) return;
    const previous = previousCatalog.current;
    previousCatalog.current = { projectId, servers };
    if (previous?.projectId !== projectId) return;

    // Saved row removals are synced by Convex.
    if (prompts.current.size === 0) return;
    const previousByName = indexProjectServersByName(previous.servers, projectId);
    for (const name of prompts.current.keys()) {
      const row = previousByName.get(name);
      if (
        row &&
        !servers.some((server) => server._id === row._id && server.name === name)
      ) {
        nextOpToken(name);
      }
    }
  }, [nextOpToken, previewedHostId, projectId, servers]);

  const getSavedServerId = useCallback(
    (name: string) => {
      const catalog = previousCatalog.current;
      if (catalog?.projectId !== projectId) return;
      return indexProjectServersByName(catalog.servers, projectId).get(name)?._id;
    },
    [projectId],
  );

  const publishDisconnect = useCallback(
    (name: string) => {
      const serverId = getSavedServerId(name);
      if (serverId) {
        disconnectChannel.current?.postMessage({ projectId, serverId });
      }
    },
    [getSavedServerId, projectId],
  );

  const requestAutoOAuthAuthorization = useCallback(
    async (name: string, token: number) => {
      if (isStaleOp(name, token)) return false;
      const controller = new AbortController();
      const prompt = { controller, projectId, serverId: getSavedServerId(name) };
      prompts.current.set(name, prompt);
      try {
        return await confirmAutoOAuthEscalation(name, controller.signal);
      } finally {
        if (prompts.current.get(name) === prompt) {
          prompts.current.delete(name);
        }
      }
    },
    [getSavedServerId, isStaleOp, projectId],
  );

  return {
    getOpToken,
    nextOpToken,
    isStaleOp,
    watchForOps,
    requestAutoOAuthAuthorization,
    publishDisconnect,
  };
}
