import { randomUUID } from "node:crypto";
import { resolveClientSessionCapabilities } from "../../shared/client-session/capabilities";
import { createClientSession } from "../../shared/client-session/session";
import type { ClientDecision, PendingItem, SessionView } from "../../shared/client-session/types";
import { effectiveHarnessId } from "../../shared/harness-descriptors";
import type { HarnessPresentation } from "../../shared/unattended-workspace";
import type { ScriptedClientAction } from "../utils/browser-harness/drive-client-control";
import type { RunAppCatalogHost } from "./run-app-catalog";

export function createRunClientSession(input: {
  sessionId: string;
  host?: RunAppCatalogHost;
  surface: "evals" | "swarms";
  presentation: () => HarnessPresentation;
  perform: (action: ScriptedClientAction, signal?: AbortSignal) => Promise<void>;
  ended: () => boolean;
}) {
  const { sessionId, host, surface, presentation, perform, ended } = input;
  const target = { sessionId, selectionId: sessionId };
  const listeners = new Set<() => void>();
  let active: { item: PendingItem; run: () => Promise<void> } | undefined;
  function notify() {
    for (const listener of listeners) listener();
  }
  const session = createClientSession({
    view(): SessionView {
      const status = ended() ? "ended" : active ? "waiting" : "idle";
      return {
        ...target, status,
        client: { profileId: sessionId, harness: effectiveHarnessId(host) ?? "mcpjam", surface },
        messages: [], notices: [], pending: active ? [active.item] : [],
        apps: { entries: presentation().appCatalog, open: [] },
        browser: undefined, skills: { available: [], attached: [] }, events: { connections: [], recent: [] },
        ...resolveClientSessionCapabilities({
          profile: host ?? {}, surface, approvalOrigin: surface === "swarms" ? "synthetic" : "eval",
          driverAdmitted: !!active, status,
          connected: { approvals: active?.item.kind === "approval", questions: active?.item.kind === "question" },
        }),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async execute(intent) {
      const action = active;
      if (!action || (intent.kind !== "answer" && intent.kind !== "decide") ||
          action.item.requestId !== intent.request.requestId || action.item.ownerId !== intent.request.ownerId) {
        return { ok: false, reason: "not-pending" };
      }
      await action.run();
      return { ok: true, outcome: "accepted" };
    },
  });

  return {
    session,
    async drive(action: ScriptedClientAction, signal?: AbortSignal) {
      const { control, expected } = action;
      let item: PendingItem;
      let decision: ClientDecision;
      if (control.kind === "question" && typeof expected !== "boolean") {
        const { rendezvousId, serverId, mode, expiresAt } = control.request;
        const request = { requestId: rendezvousId, ownerId: serverId };
        item = { ...request, kind: "question", mode, expiresAt };
        decision = { kind: "answer", request, action: expected.action, content: expected.content };
      } else if (control.kind === "approval" && typeof expected === "boolean") {
        const request = { requestId: control.requestId, ownerId: sessionId };
        item = { ...request, kind: "approval", source: "mcp" };
        decision = { kind: "decide", request, approved: expected };
      } else {
        throw new Error("This client decision is unavailable.");
      }
      let execution: Promise<void> | undefined;
      active = { item, run: () => (execution = (async () => perform(action, signal))()) };
      notify();
      try {
        const receipt = await session.dispatch({ ...decision, target, id: randomUUID() });
        signal?.throwIfAborted();
        if (!receipt.ok) {
          await execution;
          throw new Error(`Client decision could not be submitted (${receipt.reason}).`);
        }
      } finally {
        active = undefined;
        notify();
      }
    },
  };
}
