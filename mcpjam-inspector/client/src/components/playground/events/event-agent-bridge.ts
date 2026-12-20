import { useEffect } from "react";
import { create } from "zustand";
import type { EventAgent } from "./event-dispatch";

export const useEventAgentBridge = create<{
  agent: EventAgent | null;
  panes: Record<string, EventAgent>;
  set: (agent: EventAgent | null, paneId?: string) => void;
}>((set) => ({
  agent: null,
  panes: {},
  set: (agent, paneId) => {
    if (!paneId) return set({ agent });
    set((state) => {
      const panes = { ...state.panes };
      if (agent) panes[paneId] = agent;
      else delete panes[paneId];
      return { panes };
    });
  },
}));

export function eventAgent(paneId?: string) {
  const state = useEventAgentBridge.getState();
  return paneId ? (state.panes[paneId] ?? null) : state.agent;
}

export function usePublishEventAgent(
  agent: EventAgent,
  paneId?: string,
  enabled = true,
) {
  const publish = useEventAgentBridge((state) => state.set);
  const { scope, blockedReason, send } = agent;
  useEffect(() => {
    if (!enabled) return;
    publish({ scope, blockedReason, send }, paneId);
    return () => publish(null, paneId);
  }, [scope, blockedReason, send, publish, paneId, enabled]);
}
