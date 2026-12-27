import { desktopViewer, viewerInfo, type DesktopViewer } from "../../services/browserd/desktop-viewer.js";
/**
 * Browser Panel data plane (`/api/web/computers/browser/*`).
 *
 * Three endpoints behind one auth check, backing the panel that lets a person
 * WATCH the browser an agent is driving and, when they need to, TAKE it:
 *
 *   GET  /session?ensure=1   → where to watch, and who holds the browser
 *   POST /lease              → take control / keep it / hand it back
 *   POST /input              → the held browser gets this person's pointer/keys
 *   POST /keepalive          → "this panel is still open"
 *   GET  /page-tools         → the WebMCP tools the current page declares, read
 *                              with the same observation the model's
 *                              the chat turn's page-tool peek sends (Tools pane)
 *   POST /page-tools/invoke  → run one of those tools as this person (manual)
 *
 * Auth mirrors `computer-upload.ts`: the browser mints a ~60s Convex browser
 * token (`projectComputers.mintBrowserToken`) and sends it as
 * `Authorization: Bearer <jwt>`; we verify its RS256 signature against the
 * backend-published JWKS and re-check the row's CURRENT owner and project
 * against the token's claims before touching anything. That recheck is not
 * redundant with the mint: the token is valid for a minute, and ownership can
 * change inside it.
 *
 * VIEW BY DEFAULT (L10). `GET /session` returns the stream URL whether or not
 * anyone holds the lease. Watching is the safe, common case — the whole point
 * of the panel is that a person can see what the agent is doing — and gating
 * the view behind "take control" would push people into taking control just to
 * look, which is the disruptive action.
 *
 * The panel PERSISTS NOTHING. It is a live view: no frames, no DOM, no
 * recording. In particular it does not write `browserInteractionSteps` — that
 * table is the eval-replay envelope anchored to chat sessions, and a human
 * poking at a browser is not a replayable agent step. If durable panel history
 * is ever wanted it needs its own table, not a borrowed one.
 */
import type { Context } from "hono";
import { Hono } from "hono";
import { verifyComputerBrowserToken } from "../../utils/computers/browser-token.js";
import type { ComputerBrowserClaims } from "../../utils/computers/browser-token.js";
import {
  computerUnavailableError,
  getComputerSandboxInfo,
  isComputersDataPlaneConfigured,
  touchComputerActivity,
  wakeComputer as wakeComputerViaControlPlane,
  wakePlaygroundSandbox,
  type ComputerSandboxInfo,
} from "../../utils/computers/control-plane-client.js";
import {
  lookupBrowserSession,
  touchBrowserSession,
  type BrowserSessionRecord,
} from "../../services/browserd/browser-sessions-client.js";
import {
  BrowserdClient,
  BrowserdClientError,
  type BrowserdLeaseState,
} from "../../services/browserd/browserd-client.js";
import {
  browserdBundleHash,
  liveBrowserSessionDeps,
} from "../../services/browserd/live-session-deps.js";
import { attachBrowserSession } from "../../services/browserd/browser-session.js";
import {
  parseAnchor,
  parsePaneCommand,
} from "../../services/browserd/daemon/pane-command.js";
import {
  pageToolInvokeFromBody,
  pageToolInvokeFromCommandResponse,
  pageToolsFromCommandResponse,
  sendPageToolInvoke,
  webmcpToolsObserveCommand,
} from "../../services/browserd/page-tools.js";
import type { ViewportInputEvent } from "../../services/browserd/daemon/viewport.js";
import {
  BROWSER_INPUT_BATCH_LIMIT,
  isBrowserPaneInputEvent,
} from "../../../shared/browser-pane-input.js";
import {
  shouldTouchActivity,
  shouldTouchSessionCommand,
  shouldTouchSessionPanel,
} from "../../utils/computers/activity-touch.js";
import { browserBoxAwake } from "../../utils/computers/browser-box-awake.js";
import { logger } from "../../utils/logger.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { registerBrowserInputPing } from "./computer-browser-input-ping.js";
import { browserProfileArchiveResponse } from "../../../shared/browser-session-header.js";

/** How long a panel's lease lives without a heartbeat. The panel beats every
 *  ~30s while visible; this is generous enough to survive a slow tab wake but
 *  short enough that a closed laptop parks the lease rather than holding the
 *  browser hostage. */
const LEASE_TTL_MS = 2 * 60_000;

/**
 * How long `ensure=1` waits for a hibernating computer to come back.
 *
 * E2B pause→resume keeps the whole desktop process tree, so a resume is about
 * a second; this is sized for a slow one rather than for a wedged one. Past
 * the ceiling the pane is told to retry, which it already does on its own
 * visibility-gated backoff — much better than holding the request open.
 */
const WAKE_POLL_TIMEOUT_MS = 10_000;
const WAKE_POLL_INTERVAL_MS = 500;

/**
 * The most events one input request may carry, and what counts as one.
 *
 * Both now live in `shared/browser-pane-input.ts`, because the frame socket
 * validates the same shape (V-2) and the local route validates it too. Three
 * copies drifted silently: an event type added in one place was dropped by the
 * others with a 200 and no page change.
 */
const INPUT_BATCH_LIMIT = BROWSER_INPUT_BATCH_LIMIT;
const isInputEvent = isBrowserPaneInputEvent as (
  value: unknown,
) => value is ViewportInputEvent;

type Claims = ComputerBrowserClaims;

type AuthFailure = { status: 401 | 503; error: string };
type AuthResult =
  | { ok: true; claims: Claims; viewer?: DesktopViewer; status: ComputerSandboxInfo["status"] }
  | ({ ok: false } & AuthFailure);

/** Deps seam so the route is testable without E2B or a live Convex. */
export interface BrowserPanelDeps {
  verifyToken?: typeof verifyComputerBrowserToken;
  sandboxInfo?: typeof getComputerSandboxInfo;
  lookupSession?: typeof lookupBrowserSession;
  touchSession?: typeof touchBrowserSession;
  touchActivity?: typeof touchComputerActivity;
  wakeSandbox?: typeof wakePlaygroundSandbox;
  /** Resume a hibernating COMPUTER through the control plane (`ensure=1`). */
  wakeComputer?: typeof wakeComputerViaControlPlane;
  bundleHash?: () => string;
  /**
   * Establish a session on an already-owned computer (`ensure=1`).
   *
   * Returns nothing on purpose. The recorded ROW is the source of truth for
   * what the panel then reports — an attach may have adopted another
   * replica's session rather than booting its own — so the route re-reads it
   * either way. A richer return type here would just be data nobody reads,
   * and an empty-string placeholder in it is exactly the kind of thing a
   * later caller trusts by mistake.
   */
  attachSession?: (args: {
    computerId: string;
    signal?: AbortSignal;
  }) => Promise<void>;
  /** Build a daemon client for a recorded session. */
  createClient?: (session: {
    publicOrigin: string;
    browserdToken: string;
  }) => Pick<
    BrowserdClient,
    | "status"
    | "lease"
    | "leaseAction"
    | "sendInput"
    | "sendCommand"
    | "paneState"
    | "paneCommand"
    | "paneViewport"
  > & { exportProfile?: () => Promise<Uint8Array> };
  configured?: () => boolean;
}

function bearerFrom(c: Context): string {
  const header = c.req.header("authorization") ?? "";
  return /^bearer\s+/i.test(header)
    ? header.replace(/^bearer\s+/i, "").trim()
    : "";
}

function browserTarget(
  claims: Claims,
): { computerId: string } | { sandboxRowId: string } {
  return claims.computerId
    ? { computerId: claims.computerId }
    : { sandboxRowId: claims.sandboxRowId! };
}

function targetId(claims: Claims): string {
  return claims.computerId ?? claims.sandboxRowId;
}

export function createComputerBrowserPanelRoutes(
  deps: BrowserPanelDeps = {},
): Hono {
  const verifyToken = deps.verifyToken ?? verifyComputerBrowserToken;
  const sandboxInfo = deps.sandboxInfo ?? viewerInfo;
  const lookupSession = deps.lookupSession ?? lookupBrowserSession;
  const touchSession = deps.touchSession ?? touchBrowserSession;
  const touchActivity = deps.touchActivity ?? touchComputerActivity;
  const wakeSandbox = deps.wakeSandbox ?? wakePlaygroundSandbox;
  const wakeComputer = deps.wakeComputer ?? wakeComputerViaControlPlane;
  const bundleHash = deps.bundleHash ?? browserdBundleHash;
  const configured = deps.configured ?? isComputersDataPlaneConfigured;
  const attachSession =
    deps.attachSession ??
    (async (args: { computerId: string; signal?: AbortSignal }) => {
      await attachBrowserSession(liveBrowserSessionDeps(), {
        computerId: args.computerId,
        ...(args.signal ? { signal: args.signal } : {}),
      });
    });
  const createClient =
    deps.createClient ??
    ((session: { publicOrigin: string; browserdToken: string }) =>
      new BrowserdClient({
        baseUrl: session.publicOrigin,
        bearer: session.browserdToken,
      }));

  /** Verify the token and re-check live ownership of the named browser box. */
  async function authorize(c: Context, allowViewer = false): Promise<AuthResult> {
    if (!configured()) {
      return {
        ok: false,
        status: 503,
        error: "Computers are not configured on this server.",
      };
    }
    const claims = await verifyToken(bearerFrom(c));
    // One message for every rejection below: a caller learning WHICH check
    // failed learns whether a computer id exists and who owns it.
    const unauthorized = {
      ok: false as const,
      status: 401 as const,
      error: "Invalid or expired browser token.",
    };
    if (!claims) return unauthorized;
    const info = await sandboxInfo({ ...browserTarget(claims), browserSessionId: claims.sessionId });
    if (!info.ok) {
      return {
        ok: false,
        status: 503,
        error: computerUnavailableError(info, "sandbox-info"),
      };
    }
    if (
      info.value.ownerUserId !== claims.userId ||
      info.value.projectId !== claims.projectId
    ) {
      return unauthorized;
    }
    if (info.value.provider === "agent-sandbox") {
      if (!allowViewer || info.value.browserSessionId !== claims.sessionId || !claims.computerId ||
          info.value.computerId !== claims.computerId) return unauthorized;
      const viewer = desktopViewer(info.value);
      if (!viewer)
        return { ok: false, status: 503, error: "Desktop unavailable" };
      return { ok: true, claims, viewer, status: info.value.status };
    }
    // The status rides along: `ensure=1` needs it to decide whether the box has
    // to be woken, and re-reading it would be a second control-plane round trip
    // on every panel open for an answer we already have.
    return { ok: true, claims, status: info.value.status };
  }

  /** The live session row for this computer, or null. */
  async function currentSession(
    target: { computerId: string } | { sandboxRowId: string },
    sessionId?: string,
  ): Promise<BrowserSessionRecord | null> {
    const options = {
      expectedBundleHash: bundleHash(),
      expectedContextMode: "any" as const,
    };
    const lookup =
      "computerId" in target
        ? await lookupSession({ computerId: target.computerId, ...options })
        : await lookupSession({
            sandboxRowId: target.sandboxRowId,
            watched: true,
            ...options,
          });

    if (!lookup.session) return null;
    if (sessionId && lookup.session.logicalSessionId !== sessionId) return null;
    return lookup.session;
  }

  /** Read the daemon's lease, degrading to `unknown` rather than failing the
   *  whole request: a panel that cannot say who holds the browser is still
   *  useful for watching it. */
  async function readLease(
    // COMPUTER-typed: this route only ever looks a session up by computer, and
    // narrowing here is what keeps the log line below honest about which box
    // could not answer.
    session: BrowserSessionRecord,
  ): Promise<BrowserdLeaseState | { state: "unknown" }> {
    try {
      return await createClient(session).lease();
    } catch (error) {
      logger.warn("[computers] browser panel could not read the lease", {
        target:
          session.target === "computer"
            ? session.computerId
            : session.sandboxRowId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { state: "unknown" };
    }
  }

  /**
   * Is this lease THIS caller's?
   *
   * Answered here because the pane cannot answer it. The holder is the
   * authenticated user id, which the client never sees and must not have to
   * guess: a pane that tracked "I acquired it" in its own state would forget
   * across a reload and then tell somebody who still holds the browser that
   * a stranger has it — with no way to hand it back, since only the holder
   * may. One boolean the server already knows removes that whole class.
   */
  function heldByCaller(
    lease: BrowserdLeaseState | { state: "unknown" },
    userId: string,
  ): boolean {
    return (
      (lease.state === "held" || lease.state === "parked") &&
      "holder" in lease &&
      lease.holder === userId
    );
  }

  /**
   * Make sure a computer is awake before we attach to it.
   *
   * Returns false ONLY when the box is genuinely still on its way up — the
   * caller then tells the pane to retry, which it already knows how to do.
   * Everything else answers true and lets the attach proceed unchanged:
   *   - already `ready` (the common case) — one status read, no wake;
   *   - a control plane without the wake route yet, or any transport failure —
   *     this is a cost optimisation, not a correctness gate, and an inspector
   *     that fails closed here would take the panel down with it;
   *   - `not_wakeable` (mid-provision, errored, or no vendor box) — reserving
   *     is not a panel's decision to make, and the attach reports what it finds.
   */
  async function ensureComputerAwake(
    computerId: string,
    current: ComputerSandboxInfo["status"],
  ): Promise<boolean> {
    if (current === "ready") return true;
    if (current === "hibernating") {
      const woke = await wakeComputer({ computerId });
      // 409 `not_wakeable` and a missing route alike: nothing to wait for.
      if (!woke.ok) return true;
    } else if (current !== "waking") {
      return true;
    }
    // Resume is ~1s (the process tree survives the pause), so this normally
    // costs one or two polls. The ceiling is what stops a wedged wake from
    // holding the request open until the pane's own timeout.
    const deadline = Date.now() + WAKE_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, WAKE_POLL_INTERVAL_MS),
      );
      const next = await sandboxInfo({ computerId });
      if (!next.ok) return true;
      if (next.value.status === "ready") return true;
      if (next.value.status !== "waking") return true;
    }
    return false;
  }

  const app = new Hono();
  registerBrowserInputPing(app, {
    authorize,
    currentSession: (claims) =>
      currentSession(browserTarget(claims), claims.sessionId),
    touchSession,
    touchActivity,
  });

  app.get("/session", async (c) => {
    const auth = await authorize(c, true);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { userId } = auth.claims;
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);

    try {
      if (auth.viewer) {
        const status = await (await auth.viewer.client()).status();
        if (status.kind !== "ok") return c.json({ ok: false, error: "browser_unavailable" }, 503);
        return c.json({
          ok: true, computerId: auth.claims.computerId, bootId: status.bootId,
          sessionId: status.bootId, contextMode: "persistent", viewOnly: true, desktopControl: true,
          lease: { state: "unknown" }, yours: false, asleep: false,
        });
      }
      const ensure = c.req.query("ensure") === "1";
      if (ensure && "sandboxRowId" in target) {
        const woke = await wakeSandbox({
          bearer: bearerFrom(c),
          sandboxRowId: target.sandboxRowId,
          verifiedUserId: auth.claims.userId,
        });
        if (!woke.ok)
          return c.json(
            { ok: false, error: woke.error },
            woke.status === 503 ? 503 : 409,
          );
      }
      if (ensure && "computerId" in target) {
        // WAKE BEFORE ATTACHING, and say so out loud.
        //
        // Attaching connects to the sandbox, and connecting RESUMES a paused
        // E2B box — so this used to happen by accident, with the control plane
        // none the wiser: the row stayed `hibernating` while the box ran, which
        // means unmetered and skipped by every idle sweep. That was survivable
        // while boxes only slept after 30 idle minutes; hosted browsers are now
        // reclaimed within a couple of minutes of nobody watching, so a panel
        // re-show would hit it constantly and cost MORE than doing nothing.
        //
        // Failure here is never fatal to the panel: a control plane that has
        // not deployed the route yet, or a row that is awake already, both fall
        // through to the attach below, which behaves exactly as it did before.
        const ready = await ensureComputerAwake(target.computerId, auth.status);
        if (!ready) {
          return c.json(
            {
              ok: false,
              error: "browser_unavailable",
              detail:
                "This computer is still waking up. Retry connecting in a moment.",
            },
            503,
          );
        }
      }
      let session = await currentSession(target, auth.claims.sessionId);
      if (!session && ensure && "computerId" in target) {
        await attachSession({ computerId: target.computerId });
        session = await currentSession(target, auth.claims.sessionId);
      }
      if (!session) {
        return c.json(
          {
            ok: false,
            error: "no_browser_session",
            detail:
              "No browser is running on this computer yet. Start one from a " +
              "chat turn, or reopen this panel with ensure=1.",
          },
          409,
        );
      }
      // NEITHER `streamUrl` NOR `streamPassword`. They used to be here, and
      // the panel put them straight into an iframe `src` — which made a
      // full desktop-control credential readable from the DOM, from
      // `document.referrer`, and from anything that logs iframe sources. The
      // browser now watches through `/computers/browser/stream`, which
      // authenticates upstream on the server with a password that never
      // leaves it.
      //
      // A paused box answers without its daemon, which is not running. A
      // paused pane reads `asleep` to notice that something else woke it.
      const asleep = !ensure && !browserBoxAwake(target, auth.status);
      if (!asleep && "sandboxRowId" in target) {
        const readiness = await createClient(session).status();
        if (readiness.kind !== "ok" || readiness.bootId !== session.bootId) {
          return c.json(
            {
              ok: false,
              error: "browser_unavailable",
              detail:
                "The existing browser is not ready. Retry connecting; it has not been replaced.",
            },
            503,
          );
        }
      }
      const lease = asleep
        ? { state: "unknown" as const }
        : await readLease(session);
      return c.json({
        ok: true,
        ...(auth.claims.computerId
          ? { computerId: auth.claims.computerId }
          : {}),
        ...(auth.claims.sandboxRowId
          ? { sandboxRowId: auth.claims.sandboxRowId }
          : {}),
        sessionId: session.sessionId,
        bootId: session.bootId,
        contextMode: session.contextMode,
        lease,
        yours: heldByCaller(lease, userId),
        asleep,
        ...(session.idleMs !== undefined ? { idleMs: session.idleMs } : {}),
      });
    } catch (error) {
      reportRouteFailure("browser panel session lookup failed", error, {
        source: "computer-browser-panel.session",
        hop: "mcpjam_internal",
        context: { browserTarget: id },
      });
      return c.json(
        { ok: false, error: "Failed to resolve the browser session." },
        502,
      );
    }
  });

  app.post("/lease", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { userId } = auth.claims;
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);

    let body: { action?: unknown; ttlMs?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json({ ok: false, error: "Expected a JSON body." }, 400);
    }
    const action = body?.action;
    if (action !== "acquire" && action !== "heartbeat" && action !== "resume") {
      return c.json(
        { ok: false, error: "action must be acquire, heartbeat or resume." },
        400,
      );
    }

    try {
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const ttlMs =
        typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs)
          ? body.ttlMs
          : LEASE_TTL_MS;
      // The holder is the authenticated USER, not a client-chosen string: a
      // panel that could name its own holder could hand back a lease it never
      // took, resuming the agent while someone else is still typing.
      const outcome = await createClient(session).leaseAction({
        action,
        holder: userId,
        ttlMs,
      });
      logger.info("[computers] browser panel lease", {
        browserTarget: id,
        action,
        took: outcome.took,
      });
      // Holding the browser keeps the session row fresh, but it is not use:
      // the backend answers `counted: false`, so the desktop still pauses five
      // minutes after the last input. Typing over VNC reaches the backend as
      // `/input-ping`, which does count.
      if (outcome.took && shouldTouchSessionPanel(session.sessionId)) {
        void touchSession({ sessionId: session.sessionId, kind: "panel" })
          .then(({ counted }) => {
            const computerId = auth.claims.computerId;
            if (!counted || !computerId || !shouldTouchActivity(computerId)) {
              return;
            }
            void touchActivity({ computerId }).catch(() => {});
          })
          .catch(() => {});
      }
      return c.json(
        {
          ok: outcome.took,
          lease: outcome.lease,
          bootId: session.bootId,
          yours: heldByCaller(outcome.lease, userId),
        },
        outcome.took ? 200 : 409,
      );
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json(
          { ok: false, error: "The browser did not accept the lease change." },
          502,
        );
      }
      reportRouteFailure("browser panel lease change failed", error, {
        source: "computer-browser-panel.lease",
        hop: "mcpjam_internal",
        context: { browserTarget: id, action },
      });
      return c.json(
        { ok: false, error: "Failed to change the browser lease." },
        502,
      );
    }
  });

  /**
   * Forward a person's pointer and keys to the browser they hold.
   *
   * The hosted twin of `/api/mcp/computers/local-browser/input`, and the other
   * half of the frame socket: frames stream out, input comes back as ordinary
   * requests. The daemon gates every event on the lease being THIS holder's,
   * which is why the holder below cannot come from the caller.
   *
   * NOT a browser command. Input arrives at up to twenty batches a second
   * while somebody drags, and every command spends a slot from an idempotency
   * ledger that stops issuing ids once exhausted.
   */
  app.post("/input", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { userId } = auth.claims;
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);

    // `null` is VALID JSON, so `c.req.json()` resolves rather than throwing —
    // and `body.events` on it then threw a TypeError that escaped every try
    // below and surfaced as a 500 for what is plainly a bad request.
    const parsed: unknown = await c.req.json().catch(() => undefined);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return c.json({ ok: false, error: "Expected a JSON object." }, 400);
    }
    const body = parsed as {
      events?: unknown;
      tabId?: unknown;
      anchor?: unknown;
    };
    // Sliced rather than refused, matching the local route: the daemon caps at
    // the same number and is the enforcement point, since it is reachable on
    // its own public host and a cap that lives only here is one an attacker
    // skips.
    const batch = Array.isArray(body.events)
      ? body.events.slice(0, INPUT_BATCH_LIMIT)
      : [];
    if (batch.length === 0) {
      return c.json(
        { ok: false, error: "At least one event is required." },
        400,
      );
    }
    // Refused whole rather than filtered: dropping the bad ones would deliver
    // a batch that is missing, say, the `mouse_up` of a drag, and the page
    // would be left holding a button down with nothing to say why.
    if (!batch.every(isInputEvent)) {
      return c.json({ ok: false, error: "invalid_input" }, 400);
    }
    const events = batch as ViewportInputEvent[];

    try {
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const outcome = await createClient(session).sendInput({
        // The authenticated USER, exactly as `/lease` derives it. The daemon
        // admits input when `holder === lease.holder`, so a holder read off the
        // request body would let anyone who echoed the right id type into
        // somebody else's held session — which is a password field, mid-login.
        holder: userId,
        ...(body.anchor !== undefined ? { anchor: body.anchor } : {}),
        events,
        ...(typeof body.tabId === "string" ? { tabId: body.tabId } : {}),
      });
      if (!outcome.ok) {
        // The daemon's own codes, unchanged. A 423 is the ORDINARY answer
        // while the agent is driving, not a failure: a pane that showed it as
        // an error would be reporting a browser working exactly as designed.
        //
        // Passed through by name rather than collapsed into 423, because 423
        // means "somebody else has this browser" and answering it to a batch
        // that was merely malformed or oversized would send a pane looking for
        // a lease holder who does not exist.
        //
        // And ONLY the daemon's own 423 becomes a 423. Everything else it can
        // answer — a 401 because the stored bearer no longer matches the boot,
        // a 500, an origin refusal — is an upstream failure, and dressing one
        // up as a lease refusal tells the pane to wait for a hand-back from a
        // holder who does not exist, forever.
        const status =
          outcome.status === 409 ||
          outcome.status === 400 ||
          outcome.status === 404 ||
          outcome.status === 413 ||
          outcome.status === 423
            ? outcome.status
            : 502;
        return c.json({ ok: false, error: outcome.error }, status);
      }
      // A person typing is REAL USE, and `kind: "command"` says so. The panel
      // keepalive stops counting once the last real command is old enough —
      // which is exactly the case here, because somebody who took control to
      // solve a CAPTCHA issues no agent commands at all. Left as a panel
      // touch, their box would hibernate while they were typing into it.
      //
      // BOTH touches are throttled, each on its OWN key, and only on a
      // dispatch that actually landed — refused input reached no page and must
      // not hold a machine awake. Input arrives twenty times a second and every
      // touch is a control-plane write, so an ungated one is tens of writes a
      // second per viewer.
      //
      // Separate keys because they are separate clocks: the session touch
      // patches the browser session row (and, for a sandbox box, that box's
      // `lastUsedAt` in the same transaction) and a watched Playground box has
      // no computer id at all, so keying it by computer would leave the
      // sandbox branch ungated — which is exactly what it used to be. Both are
      // leading-edge, so the first input after a pause still writes at once.
      if (shouldTouchSessionCommand(session.sessionId)) {
        void touchSession({
          sessionId: session.sessionId,
          kind: "command",
        }).catch(() => {});
      }
      if (
        auth.claims.computerId &&
        shouldTouchActivity(auth.claims.computerId)
      ) {
        void touchActivity({ computerId: auth.claims.computerId }).catch(
          () => {},
        );
      }
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json(
          { ok: false, error: "The browser did not accept the input." },
          502,
        );
      }
      reportRouteFailure("browser panel input failed", error, {
        source: "computer-browser-panel.input",
        hop: "mcpjam_internal",
        context: { browserTarget: id },
      });
      return c.json(
        { ok: false, error: "Failed to send input to the browser." },
        502,
      );
    }
  });

  /**
   * What the browser IS — every tab, the history, who is driving, the size.
   *
   * READ-ONLY and cheap enough to poll, which is what the shell does between
   * the events that push changes. It carries the authenticated user as the
   * holder for the same reason `/input` does: the daemon compares it against
   * the lease to decide whether this watcher may see the tab list at all, and
   * a holder read off the request body would let anyone who echoed the right
   * id read the titles of a session somebody else is signing into.
   */
  app.get("/state", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { computerId, userId } = auth.claims;
    try {
      const session = await currentSession(
        browserTarget(auth.claims),
        auth.claims.sessionId,
      );
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const state = await createClient(session).paneState({ holder: userId });
      // NULL is not an error here. A daemon that predates the shell answers
      // 501, and a pane that has lost the browser to somebody else gets a 423
      // — in both cases the shell keeps what it last saw rather than blanking
      // a tab strip that is still accurate.
      if (!state) {
        return c.json({ ok: false, error: "state_unavailable" }, 409);
      }
      return c.json({ ok: true, state });
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json({ ok: false, error: "browser_unreachable" }, 502);
      }
      reportRouteFailure("browser panel state failed", error, {
        source: "computer-browser-panel.state",
        hop: "mcpjam_internal",
        context: { computerId },
      });
      return c.json({ ok: false, error: "state_failed" }, 502);
    }
  });

  /**
   * A person's navigation, which TAKES the browser.
   *
   * `pane-command` rather than `command`, mirroring the daemon's own naming
   * and for the same reason: one path serving both authorities, with the
   * attribution decided by which fields happened to be present, is exactly
   * what the ledger's `source` column exists to prevent.
   */
  app.post("/pane-command", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { computerId, userId } = auth.claims;
    const parsed: unknown = await c.req.json().catch(() => undefined);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return c.json({ ok: false, error: "Expected a JSON object." }, 400);
    }
    const body = parsed as {
      command?: unknown;
      commandId?: unknown;
      anchor?: unknown;
    };
    // Validated HERE as well as at the daemon. This route is reachable with a
    // minted browser token and the daemon is reachable on its own public host;
    // neither check is redundant, because they are checks at different doors.
    const command = parsePaneCommand(body.command);
    if (!command) {
      return c.json({ ok: false, error: "invalid_command" }, 400);
    }
    const anchor = parseAnchor(body.anchor);
    try {
      const session = await currentSession(
        browserTarget(auth.claims),
        auth.claims.sessionId,
      );
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const outcome = await createClient(session).paneCommand({
        // The authenticated USER, exactly as `/lease` and `/input` derive it.
        holder: userId,
        command,
        ...(typeof body.commandId === "string"
          ? { commandId: body.commandId }
          : {}),
        ...(anchor ? { anchor } : {}),
      });
      if (!outcome.ok) {
        const status =
          outcome.reason === "lease_held"
            ? 423
            : outcome.reason === "page_changed"
              ? 409
              : outcome.reason === "unsupported"
                ? 501
                : 502;
        return c.json(
          {
            ok: false,
            error: outcome.reason,
            ...(outcome.reason === "lease_held" && outcome.holder
              ? { holder: outcome.holder }
              : {}),
          },
          status,
        );
      }
      // Driving IS real use — see `/input`'s note. Somebody navigating by hand
      // issues no agent commands at all, and left as a panel touch their box
      // would hibernate underneath them mid-login.
      void touchSession({
        sessionId: session.sessionId,
        kind: "command",
      }).catch(() => {});
      if (computerId) void touchActivity({ computerId }).catch(() => {});
      return c.json({
        ok: true,
        ...(outcome.viewport ? { viewport: outcome.viewport } : {}),
      });
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json({ ok: false, error: "browser_unreachable" }, 502);
      }
      reportRouteFailure("browser pane command failed", error, {
        source: "computer-browser-panel.pane-command",
        hop: "mcpjam_internal",
        context: { computerId },
      });
      return c.json({ ok: false, error: "pane_command_failed" }, 502);
    }
  });

  /**
   * The panel measured a size.
   *
   * Deliberately NOT an activity touch. A resize is something that happens TO
   * a pane rather than something a person did with the browser — a window
   * moved to another monitor sends one, and so does every reflow of the app
   * around it — and counting it would keep a metered box awake for as long as
   * a tab was left open somewhere.
   */
  app.post("/viewport", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { computerId } = auth.claims;
    const parsed: unknown = await c.req.json().catch(() => undefined);
    if (typeof parsed !== "object" || parsed === null) {
      return c.json({ ok: false, error: "Expected a JSON object." }, 400);
    }
    const body = parsed as {
      width?: unknown;
      policy?: unknown;
      height?: unknown;
    };
    if (typeof body.width !== "number" || typeof body.height !== "number") {
      return c.json({ ok: false, error: "invalid_viewport" }, 400);
    }
    try {
      const session = await currentSession(
        browserTarget(auth.claims),
        auth.claims.sessionId,
      );
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const viewport = await createClient(session).paneViewport({
        ...(body.policy === "fixed" || body.policy === "followPane"
          ? { policy: body.policy }
          : {}),
        width: body.width,
        height: body.height,
      });
      if (!viewport) {
        return c.json({ ok: false, error: "viewport_unsupported" }, 501);
      }
      return c.json({ ok: true, viewport });
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json({ ok: false, error: "browser_unreachable" }, 502);
      }
      reportRouteFailure("browser pane viewport failed", error, {
        source: "computer-browser-panel.viewport",
        hop: "mcpjam_internal",
        context: { computerId },
      });
      return c.json({ ok: false, error: "viewport_failed" }, 502);
    }
  });

  app.post("/keepalive", async (c) => {
    const auth = await authorize(c, true);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);

    try {
      if (auth.viewer) return c.json({ ok: true, counted: false });
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      // The backend decides whether an open panel counts. Watching is not use,
      // so it answers `counted: false` and the desktop pauses five minutes
      // after the last command or input, however long the tab stays open.
      const { counted } = await touchSession({
        sessionId: session.sessionId,
        kind: "panel",
      });
      if (
        counted &&
        auth.claims.computerId &&
        shouldTouchActivity(auth.claims.computerId)
      ) {
        // Fire-and-forget: a failed touch only risks an earlier hibernate.
        void touchActivity({ computerId: auth.claims.computerId });
      }
      return c.json({ ok: true, counted });
    } catch (error) {
      reportRouteFailure("browser panel keepalive failed", error, {
        source: "computer-browser-panel.keepalive",
        hop: "mcpjam_internal",
        context: { browserTarget: id },
      });
      return c.json(
        { ok: false, error: "Failed to record panel activity." },
        502,
      );
    }
  });

  app.post("/profile/export", async (c) => {
    const auth = await authorize(c, true);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const target = browserTarget(auth.claims);
    try {
      if (auth.viewer) {
        const client = await auth.viewer.client("cdp");
        return browserProfileArchiveResponse(await client.exportProfile(), auth.claims.sessionId);
      }
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      // Called ON the client, not detached from it. `BrowserdClient` is a
      // class and `exportProfile` reaches `this.request(...)`, so pulling the
      // method off the instance and invoking it bare throws a TypeError that
      // surfaces as a 502 — and only in production, since the injected test
      // client is an object literal that survives losing its receiver.
      const client = createClient(session);
      if (!client.exportProfile) {
        return c.json({ ok: false, error: "profile_export_unavailable" }, 409);
      }
      const archive = await client.exportProfile();
      // The DURABLE identity, never the boot row. `savedFrom` names the browser
      // session an archive came from, and `session.sessionId` is replaced on
      // every relaunch (`recordBrowserSession` hands back a new one), so a
      // profile committed against it records provenance on a row that
      // disappears. `currentSession` above already refused any row whose
      // `logicalSessionId` disagrees with a conversation-scoped token's claim,
      // so nothing needs re-checking here; a browser with no durable identity
      // sends no header, and the Save button says it is not attached to a chat
      // session yet.
      return browserProfileArchiveResponse(archive, session.logicalSessionId);
    } catch (error) {
      reportRouteFailure("browser profile export failed", error, {
        source: "computer-browser-panel.profile-export",
        hop: "mcpjam_internal",
        context: { browserTarget: target },
      });
      return c.json(
        { ok: false, error: "Failed to export the browser profile." },
        502,
      );
    }
  });

  /**
   * The WebMCP tools of the page the browser is on — what the Tools pane lists
   * beside the MCP servers' tools.
   *
   * READ-ONLY, and sent as the same `observe {mode:"webmcp_tools"}` the model's
   * chat turn's own page-tool peek sends, so the pane shows exactly the list the
   * model would be told. Goes through the daemon's ordinary command queue (an
   * observation is admitted between the agent's own commands) and is refused
   * under a held lease like any other observation — UNLESS the lease is this
   * caller's, in which case the read is re-sent as their own `manual` command,
   * because a person signing in should still be able to see what the page
   * offers. Never touches activity: a pane polling a tool list is not use, and
   * must not hold a metered box awake.
   */
  app.get("/page-tools", async (c) => {
    const auth = await authorize(c, true);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { userId } = auth.claims;
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);
    const tabId = c.req.query("tabId");

    try {
      if (auth.viewer) {
        const client = await auth.viewer.client();
        const status = await client.status();
        if (status.kind !== "ok") return c.json({ ok: false, error: "unreachable" }, 502);
        const outcome = await client.sendCommand(
          webmcpToolsObserveCommand({ source: "inspector", ...(tabId ? { tabId } : {}) }),
          status.bootId,
        );
        const mapped = pageToolsFromCommandResponse(outcome);
        return c.json(mapped.body.ok ? { ...mapped.body, viewOnly: true } : mapped.body, mapped.status);
      }
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const client = createClient(session);
      const observe = (source: "inspector" | "manual", holder?: string) =>
        client.sendCommand(
          webmcpToolsObserveCommand({
            source,
            ...(holder ? { holder } : {}),
            ...(tabId ? { tabId } : {}),
          }),
          session.bootId,
        );
      let response = await observe("inspector");
      if (response.status === "lease_blocked") {
        const lease = await readLease(session);
        if (heldByCaller(lease, userId)) {
          response = await observe("manual", userId);
        }
      }
      const mapped = pageToolsFromCommandResponse(response);
      return c.json(mapped.body, mapped.status);
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json({ ok: false, error: "unreachable" }, 502);
      }
      reportRouteFailure("browser panel page-tools read failed", error, {
        source: "computer-browser-panel.page-tools",
        hop: "mcpjam_internal",
        context: { browserTarget: id },
      });
      return c.json({ ok: false, error: "unreachable" }, 502);
    }
  });

  /**
   * Invoke a page tool the Tools pane is showing.
   *
   * A person clicked Run on a tool they can see. Same hop as the read:
   * `inspector` first so it runs while the agent is driving, then this
   * caller's `manual` if they hold the lease. Never a body-supplied source.
   * Counts as real use (unlike the read): the command touches the page.
   */
  app.post("/page-tools/invoke", async (c) => {
    const auth = await authorize(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error }, auth.status);
    const { userId } = auth.claims;
    const target = browserTarget(auth.claims);
    const id = targetId(auth.claims);
    const parsed = pageToolInvokeFromBody(await c.req.json().catch(() => null));
    if (!parsed.ok) {
      return c.json({ ok: false, error: parsed.error }, 400);
    }

    try {
      const session = await currentSession(target, auth.claims.sessionId);
      if (!session) {
        return c.json({ ok: false, error: "no_browser_session" }, 409);
      }
      const client = createClient(session);
      const response = await sendPageToolInvoke(
        (command, bootId) => client.sendCommand(command, bootId),
        {
          toolKey: parsed.toolKey,
          input: parsed.input,
          holder: userId,
          bootId: session.bootId,
          ...(parsed.frameId ? { frameId: parsed.frameId } : {}),
          ...(parsed.tabId ? { tabId: parsed.tabId } : {}),
        },
      );
      const mapped = pageToolInvokeFromCommandResponse(response);
      if (mapped.status === 200) {
        if (shouldTouchSessionCommand(session.sessionId)) {
          void touchSession({
            sessionId: session.sessionId,
            kind: "command",
          }).catch(() => {});
        }
        if (
          auth.claims.computerId &&
          shouldTouchActivity(auth.claims.computerId)
        ) {
          void touchActivity({ computerId: auth.claims.computerId }).catch(
            () => {},
          );
        }
      }
      return c.json(mapped.body, mapped.status);
    } catch (error) {
      if (error instanceof BrowserdClientError) {
        return c.json({ ok: false, error: "unreachable" }, 502);
      }
      reportRouteFailure("browser panel page-tools invoke failed", error, {
        source: "computer-browser-panel.page-tools-invoke",
        hop: "mcpjam_internal",
        context: { browserTarget: id },
      });
      return c.json({ ok: false, error: "unreachable" }, 502);
    }
  });

  return app;
}

export { resetActivityThrottleForTests as resetPanelActivityThrottleForTests } from "../../utils/computers/activity-touch.js";

export default createComputerBrowserPanelRoutes();
