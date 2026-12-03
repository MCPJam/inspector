import { useCallback, useEffect, useRef } from "react";
import { confirmAutoOAuthEscalation } from "@/lib/oauth/auto-oauth-escalation";
import { indexProjectServersByName } from "@/lib/project-servers-by-name";
import type { RemoteServer } from "./useProjects";

export function useServerConnectionOperations(
  projectId: string,
  servers: RemoteServer[] | undefined,
  onCrossTabDisconnect: (name: string) => void,
) {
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

  useEffect(() => {
    const serverTokens = tokens.current;
    return () => {
      for (const name of serverTokens.keys()) nextOpToken(name);
    };
  }, [nextOpToken]);

  useEffect(() => {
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
  }, [nextOpToken, projectId, servers]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    // Disconnect only updates runtime state, so there's no Convex update.
    const channel = new BroadcastChannel(
      `mcpjam:server-disconnect:${projectId}`,
    );
    disconnectChannel.current = channel;
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string") return;
      for (const [name, prompt] of prompts.current) {
        if (
          prompt.projectId !== projectId ||
          prompt.serverId !== data ||
          prompt.controller.signal.aborted
        ) {
          continue;
        }
        nextOpToken(name);
        onCrossTabDisconnect(name);
      }
    };
    return () => {
      disconnectChannel.current = null;
      channel.close();
    };
  }, [nextOpToken, onCrossTabDisconnect, projectId]);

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
      if (serverId) disconnectChannel.current?.postMessage(serverId);
    },
    [getSavedServerId],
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
    requestAutoOAuthAuthorization,
    publishDisconnect,
  };
}
