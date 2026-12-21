import { randomUUID } from "node:crypto";
import type { UIMessage } from "ai";
import { AUTH_CHALLENGE_DISMISSED_MESSAGE } from "../../shared/auth-challenge";
import { resolveClientSessionCapabilities } from "../../shared/client-session/capabilities";
import { createClientSession } from "../../shared/client-session/session";
import type {
  Capability, CapabilityGroup, ClientDecision, ClientIntent, IntentReceipt, PendingItem, SessionView,
} from "../../shared/client-session/types";
import { effectiveHarnessId } from "../../shared/harness-descriptors";
import type { HarnessPresentation, RunAppCatalog, RunAppPartIntent, RunWorkspaceIntent } from "../../shared/unattended-workspace";
import type { ScriptedClientAction } from "../utils/browser-harness/drive-client-control";
import type { RunAppCatalogHost } from "./run-app-catalog";
import type { RunSignIn } from "./run-sign-in";

/** What the run page's sidebar, side panel and App tabs do. */
export interface RunWorkspaceActions {
  /** Opens an App or retries its discovery; on the client page, also its quick action, settings or @-mention search. */
  open(intent: RunWorkspaceIntent): Promise<void>;
  select(instanceId: string): Promise<void>;
  close(instanceId: string): Promise<void>;
}

/** The run page sends the latest messages, each cut to this many characters, as its text projection did. */
const MAX_MESSAGES = 100;
const MAX_TEXT_CHARS = 8192;

/**
 * The run's transcript as the conversation shows it. A tool call stays out:
 * its App shows in the side panel, and a run's text projection keeps no tool
 * payload.
 */
export function runMessages(presentation: HarnessPresentation): UIMessage[] {
  const messages: UIMessage[] = [];
  for (const [index, message] of (presentation.messages ?? []).slice(-MAX_MESSAGES).entries()) {
    if (message.role === "app" || !message.text.trim()) continue;
    messages.push({
      id: `run-${index}`,
      role: message.role,
      parts: [{ type: "text", text: message.text.slice(0, MAX_TEXT_CHARS) }],
    });
  }
  return messages;
}

/** At most this many servers' sign-ins wait at once, one each, and this many notices show. */
const MAX_SIGN_INS = 4;
const MAX_NOTICES = 3;

type SignInItem = Extract<PendingItem, { kind: "sign-in" }>;

/**
 * Whether the run's catalog offers `intent`'s part on its server. A part the
 * client doesn't show, or the server doesn't declare, is unsupported.
 */
function offersAppPart(catalog: RunAppCatalog | undefined, intent: RunAppPartIntent): boolean {
  const server = catalog?.servers.find(({ serverId }) => serverId === intent.serverId);
  if (intent.kind === "settings") return !!server?.settings;
  if (intent.kind === "mention") return !!server?.mentions;
  return !!server?.entries.some(({ kind, toolName }) => kind === "quick-action" && toolName === intent.toolName);
}

const DECISION_GROUPS = ["approvals", "questions", "consents", "sign-in", "tasks"] as const satisfies readonly CapabilityGroup[];
const DECIDED_ELSEWHERE: Capability = { available: false, reason: "In a run, the persona or script makes this decision." };

/**
 * The view the model under test's page draws. The model can't decide for the
 * person, so its page draws every decision inert, and the persona or script
 * makes it on the separate decision page.
 */
export function modelPageView(view: SessionView): SessionView {
  const capabilities = { ...view.capabilities };
  for (const group of DECISION_GROUPS) capabilities[group] = DECIDED_ELSEWHERE;
  return { ...view, capabilities };
}

export function createRunClientSession(input: {
  sessionId: string;
  host?: RunAppCatalogHost;
  surface: "evals" | "swarms";
  presentation: () => HarnessPresentation;
  /** The Apps the run's page shows, in its tabs' order. */
  openApps?: () => SessionView["apps"]["open"];
  /** Without it, the page's sidebar and tabs show but take no action. */
  workspace?: RunWorkspaceActions;
  perform: (action: ScriptedClientAction, signal?: AbortSignal) => Promise<void>;
  ended: () => boolean;
  now?: () => number;
}) {
  const { sessionId, host, surface, presentation, openApps = () => [], workspace, perform, ended, now } = input;
  // A decision is for the workspace its page shows; another one makes it stale.
  const selection = () => ({ sessionId, selectionId: presentation().sharedWorkspace?.id ?? sessionId });
  const listeners = new Set<() => void>();
  type Run = (decision: ClientIntent & ClientDecision) => Promise<void>;
  let active: { item: PendingItem; run: Run } | undefined;
  // Sign-ins wait beside the decision being made: the call each is about has already failed.
  let signIns: SignInItem[] = [];
  let notices: SessionView["notices"] = [];
  // Servers the person chose Not now for: the client says so instead of asking again.
  const putOff = new Set<string>();
  function notify() {
    for (const listener of listeners) listener();
  }
  /** Shows `item` as pending until the returned function clears it; its decision runs `run`. */
  function present(item: PendingItem, run: Run): () => void {
    const shown = { item, run };
    active = shown;
    notify();
    return () => {
      if (active !== shown) return;
      active = undefined;
      notify();
    };
  }
  /** Connect or Not now on a server's sign-in, from the persona or script. */
  function answerSignIn(intent: Extract<ClientIntent, { kind: "sign-in" }>): IntentReceipt {
    const { ownerId, requestId } = intent.request;
    const item = signIns.find((each) => each.ownerId === ownerId && each.requestId === requestId);
    if (!item) return { ok: false, reason: "not-pending" };
    // No one can finish a server's sign-in page in a run. Nothing was sent,
    // so the card stays and Not now can still answer it.
    if (intent.action === "open") return { ok: false, reason: "refused" };
    putOff.add(item.serverId);
    signIns = signIns.filter((each) => each !== item);
    notify();
    return { ok: true, outcome: "executed" };
  }
  const session = createClientSession({
    now,
    view(): SessionView {
      const status = ended() ? "ended" : active || signIns.length ? "waiting" : "idle";
      const shown = presentation();
      return {
        ...selection(), status,
        client: { profileId: sessionId, harness: effectiveHarnessId(host) ?? "mcpjam", surface },
        messages: runMessages(shown), notices, pending: [...(active ? [active.item] : []), ...signIns],
        apps: { entries: shown.appCatalog, open: openApps() },
        // A run's browser, skills and events stay empty: its page has nothing of them to show.
        browser: undefined, skills: { available: [], attached: [] }, events: { connections: [], recent: [] },
        ...resolveClientSessionCapabilities({
          profile: host ?? {}, surface, approvalOrigin: surface === "swarms" ? "synthetic" : "eval",
          // The run's driver answers each question, task input and approval it shows.
          driverAdmitted: true, status,
          connected: {
            approvals: true, questions: true, tasks: true,
            // Only the client page shows a sign-in, and the persona or script answers it there.
            "sign-in": !!workspace, apps: !!workspace, plugins: !!workspace,
          },
        }),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async execute(intent): Promise<IntentReceipt> {
      if (intent.kind === "answer" || intent.kind === "decide") {
        const action = active;
        if (!action || action.item.requestId !== intent.request.requestId || action.item.ownerId !== intent.request.ownerId) {
          return { ok: false, reason: "not-pending" };
        }
        await action.run(intent);
        return { ok: true, outcome: "accepted" };
      }
      if (intent.kind === "sign-in") return answerSignIn(intent);
      if (!workspace) return { ok: false, reason: "unsupported" };
      if (intent.kind === "open-app") {
        const { serverId, toolName, entrypoint } = intent;
        await workspace.open({ kind: "open-app", serverId, toolName, entrypoint });
      } else if (intent.kind === "retry-discovery") {
        await workspace.open({ kind: "retry-discovery", serverId: intent.serverId });
      } else if (intent.kind === "quick-action" || intent.kind === "settings" || intent.kind === "mention") {
        const part: RunAppPartIntent = intent.kind === "quick-action"
          ? { kind: intent.kind, serverId: intent.serverId, toolName: intent.toolName }
          : intent.kind === "settings"
            ? { kind: intent.kind, serverId: intent.serverId, ...(intent.set && { set: intent.set }) }
            : { kind: intent.kind, serverId: intent.serverId, query: intent.query };
        if (!offersAppPart(presentation().appCatalog, part)) return { ok: false, reason: "unsupported" };
        await workspace.open(part);
      } else if (intent.kind === "select-app" || intent.kind === "close-app") {
        // A tab that closed since the click is no target any more.
        if (!openApps().some((app) => app.id === intent.instanceId)) return { ok: false, reason: "stale" };
        if (intent.kind === "select-app") await workspace.select(intent.instanceId);
        else await workspace.close(intent.instanceId);
      } else {
        return { ok: false, reason: "unsupported" };
      }
      return { ok: true, outcome: "executed" };
    },
  });

  return {
    session,
    present,
    pageView: () => modelPageView(session.view()),
    /** A server asked the person to sign in: its card waits until the persona or script answers. */
    askSignIn({ serverId, requestId, card }: RunSignIn) {
      const id = `sign-in:${serverId}`;
      if (putOff.has(serverId)) {
        if (notices.some((notice) => notice.id === id)) return;
        notices = [...notices, { id, message: AUTH_CHALLENGE_DISMISSED_MESSAGE }].slice(-MAX_NOTICES);
      } else {
        // One card a server; Not now answers it even once it says it expired.
        const item: SignInItem = { kind: "sign-in", serverId, ownerId: serverId, requestId, card };
        signIns = [...signIns.filter((each) => each.serverId !== serverId), item].slice(-MAX_SIGN_INS);
      }
      notify();
    },
    async drive(action: ScriptedClientAction, signal?: AbortSignal) {
      const { control, expected } = action;
      let item: PendingItem;
      let decision: ClientDecision;
      if (control.kind === "question" && typeof expected !== "boolean") {
        const { rendezvousId, serverId, mode, expiresAt } = control.request;
        const request = { requestId: rendezvousId, ownerId: serverId };
        item = { ...request, kind: "question", mode: control.task ? "task-input" : mode, expiresAt, form: control.request };
        decision = { kind: "answer", request, action: expected.action, content: expected.content };
      } else if (control.kind === "approval" && typeof expected === "boolean") {
        const request = { requestId: control.requestId, ownerId: sessionId };
        item = { ...request, kind: "approval", source: "mcp", call: { toolName: control.toolName, input: control.input } };
        decision = { kind: "decide", request, approved: expected };
      } else {
        throw new Error("This client decision is unavailable.");
      }
      let execution: Promise<void> | undefined;
      const clear = present(item, () => (execution = (async () => perform(action, signal))()));
      try {
        const receipt = await session.dispatch({ ...decision, target: selection(), id: randomUUID() });
        signal?.throwIfAborted();
        if (!receipt.ok) {
          await execution;
          throw new Error(`Client decision could not be submitted (${receipt.reason}).`);
        }
      } finally {
        clear();
      }
    },
  };
}
