import { resolveClientSessionCapabilities } from "./capabilities";
import { createClientSession } from "./session";
import type { ClientIntent, SessionView } from "./types";

export function createFakeClientSession(now: () => number = Date.now) {
  let view: SessionView = {
    sessionId: "session", selectionId: "selection", status: "waiting",
    client: { profileId: "profile", harness: "mcpjam", surface: "evals" },
    messages: [], notices: [], pending: [], apps: { open: [] },
    skills: { available: [], attached: [] }, events: { connections: [], recent: [] },
    ...resolveClientSessionCapabilities({
      profile: {}, surface: "evals", approvalOrigin: "eval", driverAdmitted: true,
      connected: { conversation: true, approvals: true, questions: true }, status: "waiting",
    }),
  };
  const listeners = new Set<() => void>();
  const executions: ClientIntent[] = [];
  return {
    session: createClientSession({
      now, view: () => view,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      execute: async (intent) => {
        executions.push(intent);
        return { ok: true, outcome: "executed" };
      },
    }),
    executions,
    update(next: Partial<SessionView>) {
      view = { ...view, ...next };
      for (const listener of listeners) listener();
    },
  };
}
