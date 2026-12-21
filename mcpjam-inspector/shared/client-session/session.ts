import type {
  CapabilityGroup, ClientDecision, ClientIntent, ClientIntentInput, ClientSession,
  IntentReceipt, PendingItem,
} from "./types";

const groupForIntent = {
  send: "conversation", stop: "conversation", edit: "conversation", decide: "approvals",
  answer: "questions", consent: "consents", confirm: "apps", "sign-in": "sign-in",
  "send-draft": "apps", "open-app": "plugins", "close-app": "apps", "select-app": "apps",
  "quick-action": "plugins", settings: "plugins", mention: "plugins",
  "retry-discovery": "plugins", navigate: "browser", "invoke-page-tool": "browser",
  "attach-skill": "skills", "detach-skill": "skills", "test-event": "events",
} as const satisfies Record<ClientIntentInput["kind"], CapabilityGroup>;

const pendingKind = {
  decide: "approval", answer: "question", consent: "consent", confirm: "confirm",
  "sign-in": "sign-in", "send-draft": "draft",
} as const satisfies Record<ClientDecision["kind"], PendingItem["kind"]>;

type SessionPorts = Pick<ClientSession, "view" | "subscribe"> & {
  execute: (intent: ClientIntent) => Promise<IntentReceipt>;
  now?: () => number;
  /**
   * Called once for each decision the owner executed, never for one that was
   * refused, stale or repeated. Recording reads decisions here so a decision
   * the runtime never saw can't become part of a test case.
   */
  onDecided?: (decision: ClientIntent & ClientDecision) => void;
};

/** Runtime owners still enforce authorization and validate through their own protocols. */
export function createClientSession({ view, subscribe, execute, now = Date.now, onDecided }: SessionPorts): ClientSession {
  const applied = new Map<string, Promise<IntentReceipt>>();
  const consumed = new Set<string>();

  async function dispatch(intent: ClientIntent): Promise<IntentReceipt> {
    const state = view();
    const { sessionId, selectionId } = intent.target;
    if (state.sessionId !== sessionId || state.selectionId !== selectionId || state.status === "ended") {
      return { ok: false, reason: "stale" };
    }

    const key = JSON.stringify([sessionId, selectionId, intent.id]);
    const existing = applied.get(key);
    if (existing) return existing;

    const group = groupForIntent[intent.kind];
    if (!state.capabilities[group]?.available) return { ok: false, reason: "unsupported" };

    // Keep unsettled or uncertain attempts reserved for the lifetime of the session.
    // Evicting an attempt could let a delayed duplicate send a second request.
    if (applied.size >= 4096) return { ok: false, reason: "lost" };
    const pendingFailure = (snapshot: ReturnType<typeof view>) => {
      if (!("request" in intent)) return undefined;
      if (snapshot.answeredBy === "nobody") return "denied-by-policy";
      const { ownerId, requestId } = intent.request;
      const kind = pendingKind[intent.kind];
      const pending = snapshot.pending.filter((item) => item.kind === kind && item.ownerId === ownerId && item.requestId === requestId);
      if (pending.length !== 1) return "not-pending";
      if (pending[0].expiresAt !== undefined && now() >= pending[0].expiresAt) return "expired";
      return undefined;
    };
    const failure = pendingFailure(state);
    if (failure) return { ok: false, reason: failure };
    let requestKey: string | undefined;
    if ("request" in intent) {
      const { ownerId, requestId } = intent.request;
      const kind = pendingKind[intent.kind];
      requestKey = JSON.stringify([sessionId, selectionId, kind, ownerId, requestId]);
      if (consumed.has(requestKey)) return { ok: false, reason: "not-pending" };
      consumed.add(requestKey);
    }
    const receipt = Promise.resolve().then((): IntentReceipt | Promise<IntentReceipt> => {
      const latest = view();
      if (latest.sessionId !== sessionId || latest.selectionId !== selectionId || latest.status === "ended") {
        return { ok: false, reason: "stale" };
      }
      const failure = pendingFailure(latest);
      if (failure) return { ok: false, reason: failure };
      return execute(intent);
    }).catch((): IntentReceipt => ({ ok: false, reason: "lost" }));
    applied.set(key, receipt);
    void receipt.then((result) => {
      if (result.ok || result.reason !== "refused") return;
      applied.delete(key);
      if (requestKey) consumed.delete(requestKey);
    });
    if (onDecided && isDecision(intent)) {
      void receipt.then((result) => {
        if (result.ok) onDecided(intent);
      });
    }
    return receipt;
  }

  return { view, subscribe, dispatch };
}

function isDecision(intent: ClientIntent): intent is ClientIntent & ClientDecision {
  return "request" in intent;
}
