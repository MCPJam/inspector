/**
 * browserd's HTTP control plane — the pure request handler.
 *
 * It wraps PR (a)'s command queue with the wire concerns the daemon boundary
 * owns, and NOTHING else:
 *
 *   - per-request bearer auth (every endpoint is public over `getHost`);
 *   - `bootId` identity: the daemon mints one per process start and echoes it on
 *     every response, and REJECTS a command whose caller expected a different
 *     boot (`command_unknown_boot`) rather than re-running it — the first
 *     execution's fate across a restart is unknowable, so replaying would lie;
 *   - mapping the queue's `BrowserCommandOutcome` to an HTTP status;
 *   - surfacing the L3 stale-observation refusal as `409 stale_observation`.
 *
 * It is transport-agnostic: it takes a parsed `DaemonRequest` and returns a
 * `DaemonResponse`, so it is unit-testable without a socket. The thin Node-http
 * adapter that reads the body and writes the response lives in `server.ts`.
 */
import {
  parseAnchor,
  paneCommandToAction,
  parsePaneCommand,
} from "./pane-command";
import { shortHash } from "./state-token";
import { randomUUID } from "node:crypto";
import {
  BROWSERD_OBSERVATION_VIEWPORT,
  BROWSERD_PROTOCOL_VERSION,
  BROWSERD_WEBMCP_FEATURES,
  type WebMcpToolsRevision,
  formatBrowserdError,
  parseBrowserdErrorCode,
  type BrowserCommand,
  type BrowserCommandOutcome,
  type BrowserCommandSecret,
} from "../protocol";
import { isWebOrigin } from "./secret-substitution";
import type {
  BrowserLedgerActor,
  BrowserLedgerRow,
  CommandLedger,
} from "./command-ledger";
import type { CommandQueue } from "./command-queue";
import type { BrowserDriver } from "./browser-driver";
import type {
  ViewportCounters,
  ViewportFrame,
  ViewportInputEvent,
} from "./viewport";
import { constantTimeEquals, presentedBearer } from "./auth";
import {
  parsePreviewGrant,
  WORKSPACE_PREVIEW_FEATURE,
  type WorkspacePreviewRelay,
} from "./workspace-preview";
import {
  DEFAULT_RECORD_FPS,
  MAX_RECORD_FPS,
  MIN_RECORD_FPS,
  type VideoRecorder,
} from "./video-recorder";
import {
  HandoffLease,
  leaseRefusalFor,
  type LeaseHolderKind,
  type LeaseRefusal,
  type LeaseState,
} from "./lease";

/**
 * The most input events one request may carry.
 *
 * Mirrors `INPUT_BATCH_LIMIT` at the inspector's own edge
 * (`routes/mcp/computers.ts`), deliberately duplicated rather than shared: this
 * daemon answers on a public host of its own, so a cap enforced only by the
 * caller is a cap that is not enforced.
 */
const MAX_INPUT_EVENTS = 64;

/**
 * The frame interval activity buys, and for how long.
 *
 * 33ms is 30fps — the ceiling the transports can actually carry — and 1.5s is
 * long enough to cover the echo of a gesture and the settle after it without
 * keeping a page at full rate because somebody clicked once.
 *
 * Named for ACTIVITY rather than for input, because the frame rate should not
 * depend on whose hands moved the page. The throttle's 100ms floor is 10fps,
 * and a scroll at 10fps is a slideshow whether a person drove it or the agent
 * did — a watcher seeing the model work deserves the same picture the person
 * driving gets.
 */
const ACTIVITY_BOOST_INTERVAL_MS = 33;
const ACTIVITY_BOOST_WINDOW_MS = 1_500;

/**
 * The actions that move the picture, and so are worth the boost.
 *
 * `observe` is the deliberate omission: it reads the page and changes nothing
 * on it, so raising the frame rate after one buys 45 extra JPEG encodes of a
 * picture that did not move. The `webmcp_*` verbs are omitted for the same
 * reason — they call a page's own tool, which may repaint or may not, and the
 * repaint (if any) arrives through the ordinary screencast.
 */
const MOTION_ACTIONS: ReadonlySet<string> = new Set([
  "navigate",
  "back",
  "forward",
  "reload",
  "act",
]);

/** A parsed inbound request; the adapter fills this from a Node req. */
export interface DaemonRequest {
  method: string;
  path: string;
  /** The `origin` header value, if any. Any value fails the rebinding check. */
  origin: string | undefined;
  /** The raw `authorization` header value, if any. */
  authorization: string | undefined;
  browserdToken?: string;
  /** The raw request body (already size-limited by the adapter). */
  body: string;
  /**
   * The URL's query, when the adapter bothered to parse it.
   *
   * Optional because nothing routed through `handle` reads it — the JSON API
   * takes its arguments in the body. It exists for the STREAMING route, which
   * the adapter serves itself (a chunked response cannot come back as a
   * `DaemonResponse`) and which needs `tabId`/`holder` before it can subscribe.
   */
  query?: URLSearchParams;
}

/** What the handler wants written back. `body` undefined → empty response. */
export interface DaemonResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** The shape of a `POST /v1/commands` body. */
interface CommandRequestBody {
  command: BrowserCommand;
  /**
   * The bootId the caller believes it is talking to. Absent on first contact
   * (the caller learns the current bootId from the response); present on a retry
   * so a replay against a fresh boot is rejected rather than re-executed.
   */
  expectedBootId?: string;
  /**
   * Values for the command's `{{secret:NAME}}` placeholders. Outside `command`
   * so no ledger, trace or mirror writer is ever handed them.
   */
  secrets?: BrowserCommandSecret[];
}

/** How many secrets one command may carry. */
const MAX_COMMAND_SECRETS = 32;
/** How many origins one secret may be typed on. */
const MAX_SECRET_ORIGINS = 8;
/** The backend's own charset for a secret name. */
const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;

/**
 * A secret's `origins`, keeping only exact web origins. Anything that is not a
 * list still limits the secret, to no page: dropping it would lift the limit.
 */
function readSecretOrigins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_SECRET_ORIGINS)
    .filter((origin): origin is string => typeof origin === "string" && isWebOrigin(origin));
}

/**
 * Read the `secrets` sibling. Malformed entries are dropped, not refused, so
 * the act fails later with the more precise `secret_unresolved`.
 */
function readCommandSecrets(
  raw: unknown,
): BrowserCommandSecret[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const secrets: BrowserCommandSecret[] = [];
  for (const entry of raw.slice(0, MAX_COMMAND_SECRETS)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, value, origins } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !SECRET_NAME.test(name)) continue;
    if (typeof value !== "string" || value.length === 0) continue;
    const limit = origins === undefined ? {} : { origins: readSecretOrigins(origins) };
    secrets.push({ name, value, ...limit });
  }
  return secrets.length > 0 ? secrets : undefined;
}

export interface BrowserdHandlerDeps {
  queue: Pick<CommandQueue, "submit"> & Partial<Pick<CommandQueue, "isIdle">>;
  driver: Pick<
    BrowserDriver,
    | "health"
    | "viewport"
    | "viewportIfWatched"
    | "tabsSnapshot"
    | "webmcpToolsSnapshot"
  > &
    /**
     * PARTIAL, so a driver that predates the browser shell is still a driver.
     * Every one of these is answered with a documented refusal when absent —
     * `state_unsupported`, `viewport_unsupported`, an unchecked anchor — which
     * is what lets a unit fake and an older engine keep working unchanged.
     */
    Partial<
      Pick<
        BrowserDriver,
        | "sessionViewportState"
        | "stateSnapshot"
        | "requestViewport"
        | "currentStateToken"
        | "interactionAnchor"
      >
    >;
  /** Minted once per daemon process start; echoed on every response. */
  bootId: string;
  /** A static bearer or a pass verifier returning the signed expiry. */
  token: import("./desktop-pass").Credential;
  /**
   * The human-handoff lease. While a person holds (or has parked) it, every
   * model-driven command is refused HERE — before the queue, before the
   * driver, before anything captures a frame. Enforcing it at the daemon is
   * the whole privacy guarantee: a filter further downstream would already
   * hold the screenshot of someone's password field.
   */
  lease?: HandoffLease;
  authority?: "lease" | "shared";
  /**
   * What this daemon can do beyond the baseline protocol.
   *
   * Additive capabilities are ANNOUNCED, never assumed: a relay that asked for
   * `codec=h264` from a daemon too old to encode it would get an error stream
   * instead of a picture, and the reader has no way to tell that apart from a
   * dead browser. Empty here; `"h264"` arrives with the video encoder.
   */
  features?: readonly string[];
  /**
   * The sha256 of the running bundle, for OBSERVABILITY and the lazy-upgrade
   * decision — never for admission. See `BROWSERD_PROTOCOL_VERSION`.
   */
  bundleHash?: string;
  /** Which profile mode this daemon launched with. */
  contextMode?: "persistent" | "ephemeral";
  /**
   * Did the box start this daemon itself (baked into the image), or did an
   * inspector replica boot it? Only `"prelaunch"` is adoptable without a boot.
   */
  startedBy?: "prelaunch" | "inspector";
  /**
   * Re-encode at a different tier.
   *
   * Absent on a box with no encoder, where `/v1/policy` is a no-op that still
   * answers 200 — the caller's picture is a JPEG, whose quality this endpoint
   * does not govern.
   */
  setVideoTier?: (tier: "auto" | "sharp" | "saver") => void;
  /**
   * The command ledger, written HERE and nowhere else.
   *
   * At the command entry rather than around the executor because this is the
   * only place that sees every disposition: the lease refusal below, the
   * bootId rejection below that, and the queue's own `busy`/`expired`/
   * `at_capacity` outcomes never reach an executor at all. A ledger that wrapped
   * `CommandExecutor` would record exactly the commands that RAN and silently
   * lose every command that was refused — and "the agent tried to drive while
   * a person held the browser" is the row the whole trace exists for.
   *
   * Optional: a daemon built without one still works, it just remembers
   * nothing. Nothing in the command path may depend on its presence.
   */
  ledger?: CommandLedger;
  /**
   * May the ledger keep `type` values verbatim for this browser?
   *
   * A property of the SESSION, decided by the door (ephemeral profiles only),
   * not of any one command — so it is configured once here rather than
   * travelling on an envelope a caller controls.
   */
  captureTypedText?: boolean;
  /**
   * Record the display to a file, as run evidence.
   *
   * Absent on a box with no recorder (no display, or the operator's kill
   * switch), where `/v1/record` answers 503 `record_unavailable` — and
   * `features` omits `"record"` in the first place, so a caller that reads the
   * status before asking never gets there.
   */
  recorder?: Pick<VideoRecorder, "start" | "stop" | "status">;
  /**
   * Export the persistent profile while the queue is drained, first clearing
   * the cookies and site storage of each origin in `excludeOrigins`.
   */
  profileExport?: (options: { excludeOrigins: readonly string[] }) => Promise<Uint8Array>;
  stopForSnapshot?: () => Promise<void>;
  /** Serves workspace ports on this box's loopback; hosted daemons only. */
  preview?: Pick<WorkspacePreviewRelay, "grant">;
}

/**
 * The actor a command with no stamped identity is recorded against.
 *
 * Not "unknown" and not omitted: a row has to say something, and the honest
 * something is that this command reached the daemon through a path that does
 * not attribute — which is a fact about our own plumbing, worth seeing in a
 * trace rather than smoothing over.
 */
const UNATTRIBUTED_ACTOR: BrowserLedgerActor = {
  kind: "inspector",
  id: "unattributed",
};

/** A recording id is a FILENAME. Nothing outside this may reach the path. */
const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export class BrowserdRequestHandler {
  private readonly queue: BrowserdHandlerDeps["queue"];
  private readonly driver: BrowserdHandlerDeps["driver"];
  private readonly bootId: string;
  private readonly token: import("./desktop-pass").Credential;
  private readonly lease: HandoffLease;
  private readonly authority: "lease" | "shared";
  private readonly features: readonly string[];
  private readonly bundleHash: string | undefined;
  private readonly contextMode: "persistent" | "ephemeral" | undefined;
  private readonly startedBy: "prelaunch" | "inspector";
  private readonly setVideoTier: BrowserdHandlerDeps["setVideoTier"];
  private readonly ledger: CommandLedger | undefined;
  private readonly captureTypedText: boolean;
  private readonly recorder: BrowserdHandlerDeps["recorder"];
  private readonly profileExport: BrowserdHandlerDeps["profileExport"];
  private readonly stopForSnapshot: BrowserdHandlerDeps["stopForSnapshot"];
  private readonly preview: BrowserdHandlerDeps["preview"];
  /**
   * How many frame streams are open, asked of the stream host.
   *
   * A FUNCTION set after construction, because the stream host is built from
   * this handler (it borrows `authorize` and `subscribeFrames`) and so cannot
   * exist yet when the constructor runs. Absent until then, which reads as
   * "unknown" rather than as zero: an upgrade decision must not conclude
   * "nobody is watching" from a wire that was never connected.
   */
  private watchers: (() => number) | undefined;
  /**
   * When a command or a person's input last touched the page.
   *
   * `null` until something does. The number itself is never interpreted here —
   * it goes out on `/v1/status` and the INSPECTOR decides what counts as
   * quiet, so changing that threshold does not need a daemon deploy (which is
   * the very thing this whole compatibility mechanism exists to avoid).
   */
  private lastActivityAt: number | null = null;
  private retiring = false;
  private snapshotState?: "stopping_for_snapshot" | "stopped_for_snapshot";
  private suspensionId: string | null = null;
  private readonly completedSuspensions = new Set<string>();
  private activeOperations = 0;

  /** Atomic admission barrier held through teardown; a read of isIdle alone races. */
  tryRetireIfIdle(disconnected = false): boolean {
    if (
      this.retiring ||
      this.activeOperations > 0 ||
      !this.queue.isIdle?.() ||
      (!disconnected && this.lease.state().state === "held")
    )
      return false;
    this.retiring = true;
    return true;
  }

  constructor(deps: BrowserdHandlerDeps) {
    this.queue = deps.queue;
    this.driver = deps.driver;
    this.bootId = deps.bootId;
    this.token = deps.token;
    this.lease = deps.lease ?? new HandoffLease();
    this.authority = deps.authority ?? "lease";
    // MERGED HERE, not at a call site. These describe what this daemon's CODE
    // can do, which is not something an assembler should be able to forget to
    // announce: the hosted `main.ts`, the local in-process session and a test
    // stack all construct this handler, and a capability missing from one of
    // them reads to the server as "fall back to the old path" on an engine
    // that supports the new one.
    this.features = [
      "sharp-stream-v1",
      ...new Set([...(deps.features ?? []), ...BROWSERD_WEBMCP_FEATURES]),
      ...(deps.preview ? [WORKSPACE_PREVIEW_FEATURE] : []),
    ];
    this.bundleHash = deps.bundleHash;
    this.contextMode = deps.contextMode;
    this.startedBy = deps.startedBy ?? "inspector";
    this.setVideoTier = deps.setVideoTier;
    this.ledger = deps.ledger;
    this.captureTypedText = deps.captureTypedText === true;
    this.recorder = deps.recorder;
    this.profileExport = deps.profileExport;
    this.stopForSnapshot = deps.stopForSnapshot;
    this.preview = deps.preview;
  }

  /**
   * What is open and which tab is on screen, for a stream's heartbeat.
   *
   * `undefined` from a driver that has no concept of tabs, which the pane
   * reads as "this engine cannot tell you" rather than as "no tabs".
   */
  tabsSnapshot():
    | { active?: string; list?: Array<{ id: string; url: string }> }
    | undefined {
    return this.driver.tabsSnapshot?.();
  }

  /**
   * The driven tab's page-tool set as a CHANGE SIGNAL, for a heartbeat.
   *
   * A cache read: it touches no page, which is the property that makes it safe
   * on a beat that fires several times a second. `undefined` from a driver with
   * no WebMCP, which the pane reads as "this engine cannot tell you" rather
   * than as "no tools".
   */
  webmcpSnapshot(tabId?: string): WebMcpToolsRevision | undefined {
    return this.driver.webmcpToolsSnapshot?.(tabId);
  }

  /** Let the stream host report itself on `/v1/status`. See `watchers`. */
  attachFrameCounters(watchers: () => number): void {
    this.watchers = watchers;
  }

  /**
   * The gate every route but `/healthz` sits behind: `undefined` to proceed, or
   * the refusal to write back.
   *
   * Extracted so the STREAMING route can share it. That route cannot go through
   * `handle` — its response is a chunked body, not a `DaemonResponse` — and a
   * second copy of an auth check is how one of them quietly stops matching the
   * other. Order matters and is preserved: an unauthenticated request carrying
   * an Origin gets 401, not 403, so a caller learns nothing about the second
   * check from failing the first.
   */
  authorize(
    req: DaemonRequest,
    onExpiry?: (expiresAt: number) => void,
  ): DaemonResponse | undefined {
    // No `WWW-Authenticate` (browserd is not an OAuth resource server) and no
    // body — a 401 says nothing about why.
    // A proxy may strip Authorization. Never override one it did forward.
    const presented =
      req.authorization === undefined
        ? (req.browserdToken ?? "")
        : presentedBearer(req.authorization);
    const valid =
      typeof this.token === "string"
        ? constantTimeEquals(presented, this.token)
        : this.token(presented, req.path);
    if (!valid) {
      return { status: 401 };
    }
    // DNS-rebinding defence: every legitimate caller is server-side and sends no
    // Origin, so any Origin at all is rejected.
    if (req.origin !== undefined) {
      return { status: 403, body: { error: "cross_origin_forbidden" } };
    }
    if (this.retiring)
      return {
        status: 503,
        body: { error: "browser_stopped", bootId: this.bootId },
      };
    if (
      this.suspensionId &&
      req.path !== "/v1/status" &&
      req.path !== "/v1/lifecycle"
    )
      return {
        status: 503,
        body: { error: "browser_sleeping", bootId: this.bootId },
      };
    if (typeof valid === "number") onExpiry?.(valid);
    return undefined;
  }

  async handle(req: DaemonRequest): Promise<DaemonResponse> {
    // Admission and retirement run synchronously on this daemon's event loop.
    // Count input, lease changes, and profile/viewport work as well as commands.
    const operation = req.method === "POST" && req.path !== "/v1/lifecycle";
    if (operation) this.activeOperations += 1;
    try {
      return await this.dispatch(req);
    } finally {
      if (operation) this.activeOperations -= 1;
    }
  }

  private async dispatch(req: DaemonRequest): Promise<DaemonResponse> {
    // `/healthz` is unauthenticated liveness and carries NO secrets — not the
    // token, not the bootId. The supervisor polls it to decide kill/relaunch on
    // wake (M0 recovery posture), so browser-down is a 503, not a thrown error.
    if (req.path === "/healthz") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return { status: 405, headers: { allow: "GET, HEAD" } };
      }
      // A liveness restart would reopen the volume mid-snapshot. Commands
      // stay fenced by retirement even though the daemon itself is healthy.
      if (this.snapshotState)
        return { status: 200, body: { ok: true, state: this.snapshotState } };
      const health = await this.driver.health();
      return health.ok
        ? { status: 200, body: { ok: true } }
        : { status: 503, body: { ok: false, detail: health.detail } };
    }

    let expiresAt: number | undefined;
    const refusal = this.authorize(req, (expiry) => { expiresAt = expiry; });
    if (refusal) return refusal;

    if (req.path === "/v1/lifecycle" && req.method === "POST") {
      let body: { action?: string; operationId?: string; bootId?: string };
      try {
        body = JSON.parse(req.body ?? "");
      } catch {
        return { status: 400 };
      }
      if (!body || body.bootId !== this.bootId)
        return { status: 409, body: { error: "stale_boot" } };
      if (
        typeof body.operationId !== "string" ||
        !body.operationId ||
        body.operationId.length > 128
      )
        return { status: 400 };
      if (body.action === "resume") {
        if (this.suspensionId && this.suspensionId !== body.operationId)
          return { status: 409 };
        if (
          !this.suspensionId &&
          !this.completedSuspensions.has(body.operationId) &&
          this.completedSuspensions.size >= 4096
        )
          return { status: 409 };
        this.suspensionId = null;
        this.completedSuspensions.add(body.operationId);
        return { status: 200, body: { ok: true, bootId: this.bootId } };
      }
      if (body.action === "stop_for_snapshot" && this.stopForSnapshot) {
        if (
          (this.suspensionId && this.suspensionId !== body.operationId) ||
          this.completedSuspensions.has(body.operationId) ||
          !this.tryRetireIfIdle()
        )
          return { status: 409 };
        // Terminal even on failure: Chromium may already be partway down.
        this.snapshotState = "stopping_for_snapshot";
        try {
          await this.stopForSnapshot();
          this.snapshotState = "stopped_for_snapshot";
          return { status: 200, body: { ok: true, bootId: this.bootId } };
        } catch {
          this.snapshotState = undefined;
          return { status: 503, body: { error: "snapshot_not_ready" } };
        }
      }
      if (body.action !== "prepare_sleep") return { status: 400 };
      if (
        this.completedSuspensions.has(body.operationId) ||
        this.completedSuspensions.size >= 4096
      )
        return { status: 409 };
      if (this.suspensionId === body.operationId)
        return { status: 200, body: { ok: true, bootId: this.bootId } };
      if (
        this.suspensionId ||
        this.activeOperations > 0 ||
        !this.queue.isIdle?.() ||
        this.lease.state().state === "held"
      ) {
        return {
          status: 409,
          body: { error: "browser_busy", bootId: this.bootId },
        };
      }
      this.suspensionId = body.operationId;
      return { status: 200, body: { ok: true, bootId: this.bootId } };
    }
    if (this.suspensionId && req.path !== "/v1/status") {
      return {
        status: 503,
        body: { error: "browser_sleeping", bootId: this.bootId },
      };
    }

    if (req.path === "/v1/commands") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handleCommand(req);
    }

    // Authenticated status: liveness PLUS boot identity, in one probe. This is
    // what the durable-session reuse path polls — presenting the stored bearer
    // verifies the credential at the same time (a 401 means the row describes
    // a previous boot's secret), and `bootId` lets the caller distinguish "the
    // same daemon I recorded" from "something else is listening on that port".
    // `/healthz` above deliberately stays secret-free; this endpoint is the
    // authenticated counterpart.
    if (req.path === "/v1/vnc" && typeof this.token !== "string") {
      if (req.method !== "GET") return { status: 405 };
      const { ok } = await this.driver.health();
      return { status: ok ? 200 : 503, body: { ok, bootId: this.bootId, expiresAt } };
    }
    if (req.path === "/v1/status") {
      if (req.method !== "GET") {
        return { status: 405, headers: { allow: "GET" } };
      }
      const health = await this.driver.health();
      // The compatibility fields ride on BOTH answers. An unhealthy daemon is
      // still a daemon of a particular protocol, and the caller's next decision
      // — reuse, upgrade when idle, or relaunch now — needs the number whether
      // or not Chromium is currently answering.
      const identity = {
        bootId: this.bootId,
        protocolVersion: BROWSERD_PROTOCOL_VERSION,
        features: this.features,
        startedBy: this.startedBy,
        ...(this.bundleHash ? { bundleHash: this.bundleHash } : {}),
        ...(this.contextMode ? { contextMode: this.contextMode } : {}),
        // What "nobody is using this browser" is made of. Reported as FACTS,
        // never as a verdict: the caller applies its own quiet threshold, so
        // changing that threshold does not need a daemon deploy.
        lease: this.lease.state().state,
        leaseHeld: this.lease.state().state !== "free",
        ...(this.watchers ? { watchers: this.watchers() } : {}),
        ...(this.lastActivityAt === null
          ? {}
          : { msSinceActivity: Math.max(0, Date.now() - this.lastActivityAt) }),
        ...(this.tabsSnapshot()?.list
          ? { tabs: this.tabsSnapshot()!.list }
          : {}),
      };
      return health.ok && !this.suspensionId
        ? { status: 200, body: { ok: true, ...identity } }
        : {
            status: 503,
            body: { ok: false, detail: health.detail, ...identity },
          };
    }

    // The human-handoff lease: acquire / heartbeat / resume, plus a plain read.
    // Never gated by the lease itself — the whole point is that a person can
    // take and hand back control while model commands are blocked.
    if (req.path === "/v1/lease") {
      if (req.method !== "POST" && req.method !== "GET") {
        return { status: 405, headers: { allow: "GET, POST" } };
      }
      return this.handleLease(req);
    }

    // The quality tier a watcher asked for.
    //
    // NOT a lease-gated path: it changes how the picture is ENCODED, not what
    // it shows, and a person watching over somebody else's shoulder on a bad
    // link needs to be able to turn the bitrate down. Last writer wins across
    // the (at most four) subscribers, which is the honest shape of one shared
    // encoder — a per-subscriber tier would need a per-subscriber encoder.
    if (req.path === "/v1/policy") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handlePolicy(req);
    }

    // Recording control.
    //
    // NOT lease-gated, for the same reason `/v1/policy` is not: it governs
    // whether the run leaves evidence behind, not what anything observes, and
    // a person taking control mid-run must not end the recording of the run
    // they took it during. Nor is it a `BrowserAction`: a recording outlives
    // lease handoffs and must never enter the at-most-once command queue,
    // where a retried `stop` would be answered from a cache instead of
    // stopping anything.
    if (req.path === "/v1/record") {
      if (req.method !== "POST" && req.method !== "GET") {
        return { status: 405, headers: { allow: "GET, POST" } };
      }
      return this.handleRecord(req);
    }

    // Profile export is a snapshot of the on-disk Chromium user-data-dir. It
    // is deliberately outside the command queue, but only available once the
    // queue has drained and while nobody holds the human lease. Otherwise a
    // click or a password entry can land halfway through the archive.
    if (req.path === "/v1/profile/export") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handleProfileExport(req);
    }

    // Human input, which does NOT travel with the frames.
    //
    // One direction each: frames stream out over `/v1/frames`, input comes back
    // as ordinary requests. That split is the local engine's (its pane POSTs to
    // `/local-browser/input` while its socket only ever receives), and it is why
    // the frame transport can be a one-way body instead of a socket.
    if (req.path === "/v1/input") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handleInput(req);
    }

    // The ledger, read forward from a cursor.
    //
    // NOT lease-gated, and deliberately: the rows carry no page content — the
    // artifacts live behind `/v1/artifact` and are never captured for a command
    // the lease refused — and a person who has taken the browser should still be
    // able to see what the agent was doing before they took it. The one thing
    // this endpoint could leak is a URL, which is already stripped of its query.
    if (req.path === "/v1/trace") {
      // POST records an INSPECTOR-SIDE refusal — a command the inspector's own
      // policy stopped before it ever reached the daemon (an origin outside the
      // allowlist, an op the session's toolAllowlist excludes).
      //
      // It goes through the daemon rather than into a second log because the
      // ring is the single ordered ledger with ONE seq minter. Two minters
      // produce two internally-consistent orders and no way to interleave them,
      // and "the agent was refused, then the person clicked" is exactly the
      // ordering a trace exists to show. When policy enforcement moves into the
      // daemon (I-11a, `POST /v1/policy`) the handler will see these natively
      // and this path goes away.
      if (req.method === "POST") return this.handleTraceRecord(req);
      if (req.method !== "GET") {
        return { status: 405, headers: { allow: "GET, POST" } };
      }
      return this.handleTrace(req);
    }

    // One artifact payload, by the id a row names.
    //
    // Separate from the trace read because a screenshot is a hundred kilobytes
    // and a trace page is a hundred rows: inlining them would make the common
    // read — "what has happened lately" — the expensive one.
    if (req.path === "/v1/artifact") {
      if (req.method !== "GET" && req.method !== "DELETE") {
        return { status: 405, headers: { allow: "GET, DELETE" } };
      }
      return this.handleArtifact(req);
    }

    // What the browser IS: every tab, which one is on screen, whether the
    // history has anywhere to go, who holds it, and how big the page is.
    //
    // ITS OWN ENDPOINT rather than more fields on `/v1/status`, because it is
    // asked at a completely different rate by a completely different caller: a
    // status probe decides whether to reuse a daemon and runs once, while this
    // backs a tab strip and runs several times a minute for as long as somebody
    // is looking. Bolting it onto status would make the reuse probe pay for a
    // CDP round trip per tab.
    if (req.path === "/v1/state") {
      if (req.method !== "GET") {
        return { status: 405, headers: { allow: "GET" } };
      }
      return this.handleState(req);
    }

    // A PERSON's navigation, as distinct from the agent's `/v1/commands`.
    //
    // The separation is the attribution. Every command reaching `/v1/commands`
    // is refused while a lease is held; a pane command ACQUIRES the lease as
    // its first act, because that is what "click the page and it is yours"
    // means. Sharing one path and deciding by which fields were present is the
    // ambiguity the ledger's `source` column exists to remove.
    if (req.path === "/v1/pane-command") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handlePaneCommand(req);
    }

    // The panel measured a size.
    //
    // A REQUEST, and the daemon's answer is the size it ended up at — which
    // for a `fixed` session is the size it was already at. The caller does not
    // get to distinguish "you were refused" from "somebody else's measurement
    // won", because both mean the same thing to it: read the viewport out of
    // the answer and use that.
    if (req.path === "/v1/viewport") {
      if (req.method !== "POST") {
        return { status: 405, headers: { allow: "POST" } };
      }
      return this.handleViewport(req);
    }

    // A workspace port on this box's loopback, so the page keeps its literal
    // `http://localhost:<port>` origin. Outside the command queue: it changes
    // where a later navigation lands, not what the browser shows.
    if (req.path === "/v1/preview" && this.preview) {
      if (req.method !== "POST") return { status: 405, headers: { allow: "POST" } };
      let grant;
      try {
        grant = parsePreviewGrant(JSON.parse(req.body || "null"));
      } catch {
        grant = undefined;
      }
      if (!grant) return { status: 400, body: { error: "invalid_grant" } };
      const result = await this.preview.grant(grant);
      return result.ok
        ? { status: 200, body: { ok: true, port: result.port } }
        : { status: 409, body: { error: result.error } };
    }

    return { status: 404 };
  }

  /**
   * The browser's whole state, for the pane's shell.
   *
   * LEASE-GATED exactly as the frames are, and for exactly the same reason:
   * the tab titles and URLs of a browser somebody has taken over describe the
   * page they are signing into. "Reset your password | Acme" is not a
   * screenshot, but it is not nothing either, and a second pane that could
   * read it while the frames were withheld would be a hole in a wall that is
   * otherwise complete.
   */
  private async handleState(req: DaemonRequest): Promise<DaemonResponse> {
    const holder = req.query?.get("holder") ?? undefined;
    const refusal = this.watcherRefusal(holder);
    if (refusal) {
      return { status: 423, body: { error: refusal, bootId: this.bootId } };
    }
    if (!this.driver.stateSnapshot) {
      return {
        status: 501,
        body: { error: "state_unsupported", bootId: this.bootId },
      };
    }
    const snapshot = await this.driver.stateSnapshot();
    const webmcp = this.webmcpSnapshot(snapshot.activeTabId ?? undefined);
    const lease = this.lease.state();
    return {
      status: 200,
      body: {
        bootId: this.bootId,
        ...snapshot,
        ...(webmcp ? { webmcp } : {}),
        control:
          lease.state === "free"
            ? { kind: "agent" }
            : {
                kind: lease.holderKind === "script" ? "script" : "human",
                holder: lease.holder,
                ...(lease.state === "parked" ? { parked: true } : {}),
              },
      },
    };
  }

  /**
   * One human navigation, taking the browser first if it is free.
   *
   * The order is the whole design and it is not negotiable: acquire, THEN
   * re-check the anchor, THEN dispatch. Acquiring is a round trip — to another
   * continent on the hosted engine — and a page that finished loading during
   * it is a different page. Dispatching first would race the agent; checking
   * the anchor first would check a page that could still move.
   */
  private async handlePaneCommand(req: DaemonRequest): Promise<DaemonResponse> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body || "{}");
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    const body = parsed as {
      holder?: unknown;
      command?: unknown;
      commandId?: unknown;
      anchor?: unknown;
    };
    if (typeof body?.holder !== "string" || !body.holder) {
      return {
        status: 400,
        body: { error: "holder_required", bootId: this.bootId },
      };
    }
    const command = parsePaneCommand(body.command);
    if (!command) {
      return {
        status: 400,
        body: { error: "invalid_command", bootId: this.bootId },
      };
    }
    const holder = body.holder;
    // AUTOMATIC TAKEOVER. `acquire` is idempotent for the same holder and
    // refuses a different one, so this is both "take it" and "confirm I still
    // have it" in one call — which is what lets the pane send a command
    // without first knowing whether it is the holder.
    const lease =
      this.authority === "shared"
        ? this.lease.state()
        : this.lease.acquire(holder);
    if (
      this.authority === "lease" &&
      (lease.state === "free" || lease.holder !== holder)
    ) {
      return {
        status: 423,
        body: {
          error: "lease_held",
          holder:
            lease.state === "free"
              ? undefined
              : {
                  kind: lease.holderKind === "script" ? "script" : "human",
                  id: lease.holder,
                },
          bootId: this.bootId,
        },
      };
    }
    this.lastActivityAt = Date.now();
    // The anchor, checked AFTER the acquire. @see handlePaneCommand's docstring
    const anchor = parseAnchor(body.anchor);
    if (anchor) {
      const fresh = await this.currentAnchor(anchor.tabId);
      // A driver that cannot mint a token is not consulted; see currentAnchor.
      const moved =
        fresh !== "unsupported" &&
        // HASHED on this side. The pane sends the URL it saw; the daemon's
        // token carries a digest of the URL it has. Comparing in the digest's
        // space keeps the hashing scheme internal — the pane never learns it —
        // and costs one hash of a string the pane already sent.
        (!fresh ||
          fresh.urlHash !== shortHash(anchor.url) ||
          fresh.navCounter !== anchor.navCounter);
      if (moved) {
        return {
          status: 409,
          body: { error: "page_changed", bootId: this.bootId },
        };
      }
    }
    const mapped = paneCommandToAction(command);
    mapped.tabId ??= this.driver.tabsSnapshot?.().active;
    const outcome = await this.queue.submit({
      // `manual` is the one source `leaseRefusalFor` admits while a lease is
      // held, which is what lets this run at all now that the pane owns the
      // browser.
      source: "manual",
      holder,
      commandId:
        typeof body.commandId === "string" && body.commandId
          ? body.commandId
          : `pane-${Math.random().toString(36).slice(2)}-${Date.now()}`,
      ...(mapped.tabId !== undefined ? { tabId: mapped.tabId } : {}),
      action: mapped.action,
    });
    const viewport = this.driver.sessionViewportState
      ? this.driver.sessionViewportState()
      : undefined;
    if (outcome.status !== "ok") {
      return {
        status: outcome.status === "busy" ? 429 : 409,
        body: {
          error: `command_${outcome.status}`,
          ...(viewport ? { viewport } : {}),
          bootId: this.bootId,
        },
      };
    }
    return {
      status: outcome.result.ok ? 200 : 409,
      body: {
        ok: outcome.result.ok,
        ...(outcome.result.ok ? {} : { error: outcome.result.error }),
        ...(viewport ? { viewport } : {}),
        bootId: this.bootId,
      },
    };
  }

  /**
   * The tab's identity as the pane's anchor describes it.
   *
   * The DRIVER's token rather than a fresh CDP read: it already carries the
   * nav counter and the URL, it is the number the staleness guard compares,
   * and asking twice would let the two disagree.
   */
  private async currentAnchor(
    tabId: string,
  ): Promise<{ urlHash: string; navCounter: number } | null | "unsupported"> {
    // UNSUPPORTED IS NOT NULL, and the difference is the whole point of this
    // return type. A driver with no `currentStateToken` has not told us the
    // page moved — it has told us nothing, and it is optional precisely so
    // that older drivers keep working. Answering `null` there made the caller
    // refuse EVERY anchored command with `page_changed`, so on such a driver
    // clicking the page could never take the browser: the pane would report a
    // page that had changed, forever, on a page sitting perfectly still.
    if (!this.driver.currentStateToken) return "unsupported";
    const token = await this.driver.currentStateToken(tabId);
    // Null still means what it meant: the driver CAN answer and could not read
    // this tab, which is a tab that has gone or is mid-navigation. Refusing is
    // right there.
    if (!token) return null;
    return { urlHash: token.urlHash, navCounter: token.navCounter };
  }

  /** The panel measured a size; answer with the size the session is at. */
  private async handleViewport(req: DaemonRequest): Promise<DaemonResponse> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body || "{}");
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    const body = parsed as {
      width?: unknown;
      height?: unknown;
      policy?: unknown;
    };
    if (typeof body?.width !== "number" || typeof body?.height !== "number") {
      return {
        status: 400,
        body: { error: "invalid_viewport", bootId: this.bootId },
      };
    }
    if (!this.driver.requestViewport) {
      return {
        status: 501,
        body: { error: "viewport_unsupported", bootId: this.bootId },
      };
    }
    // NOT `lastActivityAt`. A panel that is being resized is a panel somebody
    // can see, but the idle reap is about a browser nobody is USING, and a
    // window left open on a second monitor sends a measurement every time the
    // OS reflows it. Watching already defers the reap; this must not be a
    // second, quieter way to keep a metered box awake forever.
    const viewport = await this.driver.requestViewport({
      ...(body.policy === "fixed" || body.policy === "followPane"
        ? { policy: body.policy }
        : {}),
      width: body.width,
      height: body.height,
    });
    return { status: 200, body: { viewport, bootId: this.bootId } };
  }

  private async handleProfileExport(req: DaemonRequest): Promise<DaemonResponse> {
    if (!this.profileExport) {
      // A daemon built without an export capability is not BUSY. `main.ts`
      // wires `profileExport` for persistent contexts only, so on an ephemeral
      // one this is permanent — and a caller that retries a 409 waits forever
      // for a state that can never arrive. 501, exactly as `/v1/trace` answers
      // for a daemon that keeps no ledger.
      return { status: 501, body: { error: "profile_export_unavailable" } };
    }
    const excludeOrigins = parseExcludeOrigins(req.body);
    if (!excludeOrigins) {
      // Refused rather than ignored: an exclusion the caller asked for and
      // didn't get would leave that site's session in the archive.
      return { status: 400, body: { error: "invalid_exclude_origins", bootId: this.bootId } };
    }
    if (!this.queue.isIdle?.()) {
      return { status: 409, body: { error: "profile_busy" } };
    }
    if (this.lease.state().state !== "free") {
      return { status: 423, body: { error: "lease_held" } };
    }
    // Reserve the browser synchronously with the idle check. Expiry parks the
    // lease, so even a long archive cannot reopen admission midway through it.
    const holder = `profile-export:${randomUUID()}`;
    const claim = this.lease.acquire(holder, undefined, "script");
    if (claim.state === "free" || claim.holder !== holder) {
      return { status: 423, body: { error: "lease_held" } };
    }
    try {
      const archive = await this.profileExport({ excludeOrigins });
      return {
        status: 200,
        body: archive,
        headers: {
          "content-type": "application/gzip",
          "content-disposition": "attachment; filename=browser-profile.tar.gz",
        },
      };
    } catch (error) {
      return {
        status: 500,
        body: {
          error:
            error instanceof Error ? error.message : "profile_export_failed",
        },
      };
    } finally {
      this.lease.resume(holder);
    }
  }

  private handleTrace(req: DaemonRequest): DaemonResponse {
    if (!this.ledger) {
      // A daemon built without a ledger says so, rather than answering with an
      // empty list — "nothing happened" and "I am not recording" are different
      // answers and a caller acts differently on each.
      return {
        status: 501,
        body: { error: "ledger_unavailable", bootId: this.bootId },
      };
    }
    const query = req.query;
    const afterSeq = readNumber(query?.get("afterSeq"));
    const limit = readNumber(query?.get("limit"));
    const commandId = query?.get("commandId") ?? undefined;
    const { entries, headSeq } = this.ledger.read({
      ...(afterSeq === undefined ? {} : { afterSeq }),
      ...(limit === undefined ? {} : { limit }),
      ...(commandId ? { commandId } : {}),
    });
    return {
      status: 200,
      body: { entries, headSeq, bootId: this.bootId },
    };
  }

  private handleTraceRecord(req: DaemonRequest): DaemonResponse {
    if (!this.ledger) {
      return {
        status: 501,
        body: { error: "ledger_unavailable", bootId: this.bootId },
      };
    }
    let parsed: {
      command?: unknown;
      errorCode?: unknown;
      durationMs?: unknown;
    };
    try {
      parsed = JSON.parse(req.body || "{}") as typeof parsed;
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    if (!isValidCommand(parsed?.command)) {
      return {
        status: 400,
        body: { error: "invalid_command", bootId: this.bootId },
      };
    }
    const row = this.ledger.record({
      command: parsed.command,
      actor: parsed.command.actor ?? UNATTRIBUTED_ACTOR,
      ...(parsed.command.sessionId
        ? { sessionId: parsed.command.sessionId }
        : {}),
      ...(parsed.command.correlation
        ? { correlation: parsed.command.correlation }
        : {}),
      ts: Date.now(),
      durationMs:
        typeof parsed.durationMs === "number"
          ? Math.max(0, parsed.durationMs)
          : 0,
      // Record-only means exactly one thing: NOTHING RAN. The inspector refused
      // it, so there is no page and no artifact to attach, and `capturePage`
      // stays off.
      outcome: "refused",
      ...(typeof parsed.errorCode === "string"
        ? { errorCode: parsed.errorCode }
        : {}),
      ...(this.captureTypedText ? { captureTypedText: true } : {}),
    });
    return { status: 200, body: { seq: row.seq, bootId: this.bootId } };
  }

  private handleArtifact(req: DaemonRequest): DaemonResponse {
    if (!this.ledger) {
      return {
        status: 501,
        body: { error: "ledger_unavailable", bootId: this.bootId },
      };
    }
    const id = req.query?.get("id") ?? "";
    if (!id) {
      return {
        status: 400,
        body: { error: "artifact_id_required", bootId: this.bootId },
      };
    }
    if (req.method === "DELETE") {
      // The mirror saying "I have this on disk now". Idempotent: releasing an
      // id twice, or one that already aged out, is a success — the postcondition
      // the caller wants (the daemon is not holding this payload) is true either
      // way.
      this.ledger.releaseArtifact(id);
      return { status: 200, body: { released: true, bootId: this.bootId } };
    }
    const artifact = this.ledger.artifact(id);
    if (!artifact) {
      // 410 for an id this ledger MINTED whose payload has aged out — that
      // points the caller at the row's `evicted` marker. 404 for one it never
      // minted, which is a typo or a stale id from another boot. Answering both
      // with 410 tells a caller to go looking for a row that was never there.
      const known = this.ledger.knowsArtifact(id);
      return {
        status: known ? 410 : 404,
        body: {
          error: known ? "artifact_evicted" : "artifact_unknown",
          id,
          bootId: this.bootId,
        },
      };
    }
    return { status: 200, body: { artifact, bootId: this.bootId } };
  }

  private handlePolicy(req: DaemonRequest): DaemonResponse {
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body || "{}");
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    // `JSON.parse("null")` is a successful parse of a non-object, and reading
    // a property off it throws — a 500 where this endpoint has a 400 to give.
    const tier =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { tier?: unknown }).tier
        : undefined;
    if (tier !== "auto" && tier !== "sharp" && tier !== "saver") {
      return {
        status: 400,
        body: { error: "invalid_tier", bootId: this.bootId },
      };
    }
    // A box with no encoder answers 200 and does nothing: the caller's picture
    // is a JPEG, whose quality this endpoint does not govern, and reporting a
    // failure would send a pane looking for a problem it does not have.
    this.setVideoTier?.(tier);
    return { status: 200, body: { ok: true, tier, bootId: this.bootId } };
  }

  /**
   * Start or stop a recording.
   *
   * EVERY argument is validated before any spawn. A recording id becomes a
   * filename and an fps becomes an x11grab rate: getting either wrong after
   * the process is running means a file in the wrong place or an encoder at a
   * rate the box cannot sustain, and neither is visible from the 200 that
   * would come back. `fps` and `id` are echoed on every answer — including the
   * refusals — so a caller never has to remember what it asked for to make
   * sense of what it got.
   */
  private async handleRecord(req: DaemonRequest): Promise<DaemonResponse> {
    if (req.method === "GET") {
      // The state, on a box with a recorder or without one. `active:false`
      // rather than a 503: "nothing is recording" is the honest answer either
      // way, and the caller learns it can record from `features`.
      const status = this.recorder?.status() ?? { active: false };
      return { status: 200, body: { ...status, bootId: this.bootId } };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body || "{}");
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    if (typeof parsed !== "object" || parsed === null) {
      return {
        status: 400,
        body: { error: "invalid_record_action", bootId: this.bootId },
      };
    }
    const { action, id, fps } = parsed as {
      action?: unknown;
      id?: unknown;
      fps?: unknown;
    };
    if (action !== "start" && action !== "stop") {
      return {
        status: 400,
        body: { error: "invalid_record_action", bootId: this.bootId },
      };
    }

    if (action === "stop") {
      if (!this.recorder) {
        return {
          status: 503,
          body: { error: "record_unavailable", bootId: this.bootId },
        };
      }
      const result = await this.recorder.stop();
      // `null` means nothing was recording. 200, not 409: stopping a take that
      // has already ended is what a caller collecting evidence on a teardown
      // path does when the encoder hit its size cap five minutes ago, and it
      // needs an answer it can read rather than an error it must special-case.
      return {
        status: 200,
        body: { ok: true, recording: result, bootId: this.bootId },
      };
    }

    // `fps` FIRST, before the id, so a caller fixing one error at a time is
    // told about the rate it cannot have before the daemon starts caring what
    // the file is called.
    const resolvedFps = fps === undefined ? DEFAULT_RECORD_FPS : fps;
    if (
      typeof resolvedFps !== "number" ||
      !Number.isInteger(resolvedFps) ||
      resolvedFps < MIN_RECORD_FPS ||
      resolvedFps > MAX_RECORD_FPS
    ) {
      return {
        status: 400,
        body: { error: "invalid_fps", fps, bootId: this.bootId },
      };
    }
    if (typeof id !== "string" || !RECORD_ID_PATTERN.test(id)) {
      // It is a FILENAME. A `..` or a slash here is a path the caller chose,
      // and the daemon writes wherever it points.
      return {
        status: 400,
        body: { error: "invalid_record_id", id, bootId: this.bootId },
      };
    }
    if (!this.recorder) {
      return {
        status: 503,
        body: {
          error: "record_unavailable",
          id,
          fps: resolvedFps,
          bootId: this.bootId,
        },
      };
    }
    const started = this.recorder.start({ id, fps: resolvedFps });
    if (!started.ok) {
      return {
        status: started.error === "record_active" ? 409 : 503,
        body: {
          error: started.error,
          id,
          fps: resolvedFps,
          bootId: this.bootId,
        },
      };
    }
    return {
      status: 200,
      body: { ok: true, id, fps: resolvedFps, bootId: this.bootId },
    };
  }

  private async handleInput(req: DaemonRequest): Promise<DaemonResponse> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body || "{}");
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    if (typeof parsed !== "object" || parsed === null) {
      return {
        status: 400,
        body: { error: "invalid_input", bootId: this.bootId },
      };
    }
    const { holder, tabId, events, anchor } = parsed as {
      anchor?: unknown;
      holder?: unknown;
      tabId?: unknown;
      events?: unknown;
    };
    if (typeof holder !== "string" || holder.length === 0) {
      return {
        status: 400,
        body: { error: "holder_required", bootId: this.bootId },
      };
    }
    if (!Array.isArray(events)) {
      return {
        status: 400,
        body: { error: "invalid_input", bootId: this.bootId },
      };
    }
    // CAPPED HERE, not only at the inspector's edge. The daemon is reachable on
    // its own public host, so a cap that lives only in the caller is a cap an
    // attacker skips — and each event is a synchronous CDP round trip.
    if (events.length > MAX_INPUT_EVENTS) {
      return {
        status: 413,
        body: { error: "too_many_events", bootId: this.bootId },
      };
    }
    this.lastActivityAt = Date.now();
    const outcome = await this.dispatchInput({
      ...(typeof tabId === "string" ? { tabId } : {}),
      holder,
      events: events as ViewportInputEvent[],
      ...(anchor !== undefined ? { anchor } : {}),
    });
    if (outcome.ok)
      return { status: 200, body: { ok: true, bootId: this.bootId } };
    return {
      status:
        outcome.error === "page_changed"
          ? 409
          : outcome.error === "unknown_tab"
          ? 404
          : 423,
      body: { error: outcome.error, bootId: this.bootId },
    };
  }

  private async handleCommand(req: DaemonRequest): Promise<DaemonResponse> {
    const startedAt = Date.now();
    let parsed: CommandRequestBody;
    try {
      parsed = JSON.parse(req.body) as CommandRequestBody;
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    if (!isValidCommand(parsed?.command)) {
      return {
        status: 400,
        body: { error: "invalid_command", bootId: this.bootId },
      };
    }
    // Protocol check first. Before the lease gate, so a mismatch is not
    // answered `lease_held`; before `lastActivityAt`, so a caller that will
    // relaunch this daemon does not keep it looking busy.
    if (
      parsed.command.protocolVersion !== undefined &&
      parsed.command.protocolVersion !== BROWSERD_PROTOCOL_VERSION
    ) {
      this.recordRow(parsed.command, startedAt, {
        outcome: "refused",
        errorCode: "protocol_mismatch",
      });
      return {
        status: 409,
        body: {
          error: "protocol_mismatch",
          protocolVersion: BROWSERD_PROTOCOL_VERSION,
          bootId: this.bootId,
        },
      };
    }

    // Recorded BEFORE the lease gate, on purpose. A command the lease refuses
    // is still evidence that somebody is trying to use this browser right now,
    // and an upgrade that relaunched the daemon between an agent's refusal and
    // its retry would be exactly as disruptive as one taken mid-turn.
    this.lastActivityAt = Date.now();

    // HANDOFF GATE. A person holds (or has parked) the browser, so nothing
    // model-driven runs and — just as importantly — nothing OBSERVES: this
    // refusal happens before the queue, before the driver, before any frame is
    // captured, so a password being typed right now cannot reach a trace.
    //
    // `manual` is the person's own command, the one thing that must still work
    // while they hold it — but only THEIRS. A `manual` command that names no
    // holder, or names someone else, is the bypass this gate exists to close:
    // without the check, anything able to reach the daemon could drive and
    // observe a browser someone is signing into by simply claiming the source.
    // And a `manual` command while the lease is FREE is refused too: with
    // nobody holding it the agent may be mid-turn, and two drivers on one page
    // is precisely what the lease is for. Take the lease first.
    const leaseState = this.lease.state();
    const refusal: LeaseRefusal | undefined =
      this.authority === "shared"
        ? undefined
        : leaseRefusalFor(leaseState, parsed.command);
    if (refusal) {
      // Recorded, and recorded WITHOUT a page: the gate above captured nothing,
      // so there is nothing to attach and nothing to leak. The row is the point
      // — an agent that got refused while somebody was signing in is exactly
      // what a person reading this trace is trying to find out.
      this.recordRow(parsed.command, startedAt, {
        outcome: "refused",
        errorCode: refusal,
      });
      return {
        status: 423,
        body: {
          error: refusal,
          ...(leaseState.state === "free"
            ? {}
            : {
                holder: leaseState.holder,
                holderKind: leaseState.holderKind,
              }),
          bootId: this.bootId,
        },
      };
    }

    // bootId staleness: a command the caller expected a DIFFERENT boot to run is
    // rejected before it reaches the queue. Never re-execute across a restart.
    if (
      parsed.expectedBootId !== undefined &&
      parsed.expectedBootId !== this.bootId
    ) {
      // UNKNOWN, not refused. This boot did not run it — but the boot the
      // caller was talking to may well have, and the whole reason we refuse
      // rather than re-run is that its fate is unknowable. Recording that as
      // "refused" would tell a caller it is safe to retry a form submission
      // that may already have gone through.
      this.recordRow(parsed.command, startedAt, {
        outcome: "unknown",
        errorCode: "command_unknown_boot",
      });
      return {
        status: 409,
        body: { error: "command_unknown_boot", bootId: this.bootId },
      };
    }

    // A BINDING FROM ANOTHER BOOT is a stale binding, whatever its other
    // fields say. `expectedBootId` above is the CALLER's idea of the daemon it
    // is talking to and is refreshed whenever it re-acquires a handle; the
    // binding's `bootId` is the daemon the tool was LISTED on. After a relaunch
    // the two differ, and the driver — which checks tab, generation, frame and
    // registration but does not know its own boot — would compare a fresh
    // daemon's `navCounter: 0` and `registrationSeq` against a previous life's
    // and could let a stale binding through. Checked here, where the boot is
    // known, as a command RESULT rather than a transport refusal: it is the
    // same `stale_binding` the driver answers, and the caller handles it the
    // same way (re-read the page's tools).
    const action = parsed.command.action;
    if (
      action.kind === "webmcp_invoke" &&
      action.expectedBinding !== undefined &&
      action.expectedBinding.bootId !== this.bootId
    ) {
      return this.mapOutcome({
        status: "ok",
        bootId: this.bootId,
        result: {
          ok: false,
          error: formatBrowserdError(
            "stale_binding",
            "this tool was listed on a previous run of this browser; re-read the page's tools",
          ),
        },
      });
    }

    const secrets = readCommandSecrets(parsed.secrets);
    const outcome = await this.queue.submit(
      parsed.command,
      secrets ? { secrets } : undefined,
    );
    const response = this.mapOutcome(outcome);
    this.recordOutcome(parsed.command, outcome, startedAt);
    // AFTER the command ran, so the boost covers the repaint it caused rather
    // than the frame before it — the same placement `dispatchInput` uses, and
    // for the same reason. Awaited so a test can observe it, but it never
    // decides the response: a boost that cannot be applied is a slower
    // picture, not a failed command.
    await this.boostAfterMotion(parsed.command, outcome);
    return response;
  }

  /**
   * One command, one row — written from the one place that sees them all.
   *
   * The mapping from queue outcome to ledger outcome is the interesting part,
   * and it turns on a single distinction the rest of this file is careful
   * about: `refused` means NOTHING RAN, `unknown` means WE CANNOT SAY. They are
   * never collapsed. A caller that reads "refused" and retries is correct; a
   * caller that reads "unknown" and retries may double-submit a payment, which
   * is why `expired` — a result the queue evicted and therefore may not re-run —
   * is `unknown` rather than the more comfortable-looking `refused`.
   */
  private recordOutcome(
    command: BrowserCommand,
    outcome: BrowserCommandOutcome,
    startedAt: number,
  ): void {
    if (!this.ledger) return;
    if (outcome.status !== "ok") {
      this.recordRow(command, startedAt, {
        // `busy` and `at_capacity` are back-pressure: the queue never admitted
        // the command, so nothing ran and a retry is safe. `expired` is the
        // opposite — it ran once, its result is gone, and re-running it is the
        // thing the tombstone exists to prevent.
        outcome: outcome.status === "expired" ? "unknown" : "refused",
        errorCode:
          outcome.status === "expired"
            ? "command_expired"
            : outcome.status === "busy"
            ? "busy"
            : "daemon_at_capacity",
      });
      return;
    }
    const { result } = outcome;
    // A handoff that landed INSIDE the queue: the command was admitted, then a
    // person took the browser before it could be observed. Same row as the gate
    // refusal above it, because it is the same event from the other side.
    if (result.leaseBlocked) {
      this.recordRow(command, startedAt, {
        outcome: "refused",
        errorCode: parseBrowserdErrorCode(result.error) ?? "lease_held",
      });
      return;
    }
    if (result.staleObservation) {
      // Nothing ran: the page moved under the caller and the act was refused so
      // it can re-decide. The FRESH observation the refusal carries is recorded
      // — it was legitimately captured, and it is what the caller will act on.
      this.recordRow(command, startedAt, {
        outcome: "refused",
        errorCode: "stale_observation",
        result,
        capturePage: true,
      });
      return;
    }
    // A duplicate that resolved to a retained result adds NO row: the execution
    // it resolved to already has one. The exception is a retry whose original
    // row has aged out of the ring, which is recorded as a duplicate rather
    // than as a second click.
    if (outcome.deduped) {
      const known = this.ledger.read({
        commandId: command.commandId,
        limit: 1,
      });
      if (known.entries.length > 0) return;
      this.recordRow(command, startedAt, {
        outcome: "executed",
        deduped: true,
        result,
        capturePage: true,
      });
      return;
    }
    this.recordRow(command, startedAt, {
      outcome: "executed",
      result,
      capturePage: true,
    });
  }

  /** The single call site that turns a disposition into a row. */
  private recordRow(
    command: BrowserCommand,
    startedAt: number,
    what: {
      outcome: BrowserLedgerRow["outcome"];
      errorCode?: string;
      deduped?: boolean;
      result?: {
        ok: boolean;
        error?: string;
        output?: unknown;
        stateToken?: unknown;
        cursors?: { console: number; errors: number };
      };
      /**
       * Artifacts are kept only for a command that actually looked at the page.
       * A refusal has no output by construction — the lease gate runs before
       * anything captures — and a ledger that stored one anyway would be the
       * leak the gate exists to prevent.
       */
      capturePage?: boolean;
    },
  ): void {
    if (!this.ledger) return;
    const result = what.result;
    this.ledger.record({
      command,
      actor: command.actor ?? UNATTRIBUTED_ACTOR,
      ...(command.sessionId ? { sessionId: command.sessionId } : {}),
      ...(command.correlation ? { correlation: command.correlation } : {}),
      ts: startedAt,
      durationMs: Math.max(0, Date.now() - startedAt),
      outcome: what.outcome,
      ...(result ? { ok: result.ok } : {}),
      ...(what.errorCode
        ? { errorCode: what.errorCode }
        : result && !result.ok && parseBrowserdErrorCode(result.error)
        ? { errorCode: parseBrowserdErrorCode(result.error) as string }
        : {}),
      ...(what.deduped ? { deduped: true } : {}),
      ...(what.capturePage && result ? { output: result.output } : {}),
      ...(what.capturePage && result?.stateToken
        ? { stateToken: result.stateToken as never }
        : {}),
      // The SESSION's size, not the constant. The ledger row is what a replay
      // is reconstructed from, so a row that recorded 1024x768 for a command
      // executed at 1400x900 would produce an artifact whose coordinates
      // cannot be read back — and there would be nothing in the row to say so.
      ...(what.capturePage ? { viewport: this.publishedViewport() } : {}),
      ...(result?.cursors ? { cursors: result.cursors } : {}),
      ...(what.capturePage ? { capturePage: true } : {}),
      ...(this.captureTypedText ? { captureTypedText: true } : {}),
    });
  }

  /**
   * The size to stamp on a published result.
   *
   * From the DRIVER, which is the only thing that knows whether a resize
   * landed. A driver that cannot answer — a unit fake, an engine with no
   * session viewport — falls back to the constant, which is the size it is
   * necessarily running at.
   */
  private publishedViewport(): { width: number; height: number } {
    const session = this.driver.sessionViewportState
      ? this.driver.sessionViewportState()
      : undefined;
    return session
      ? { width: session.width, height: session.height }
      : { ...BROWSERD_OBSERVATION_VIEWPORT };
  }

  /**
   * Raise the frame rate for a moment after a command that moved the page.
   *
   * The seam is HERE rather than in the driver because this is where the
   * command's fate is known: a `navigate` the lease refused, or one the queue
   * de-duplicated, never touched the page, and boosting after it would spend a
   * box's cores on a picture nothing changed. It runs for every source —
   * a chat-driven scroll and a person's own `manual` command are the same
   * motion to whoever is watching.
   *
   * `viewportIfWatched` and never `viewport`: on a box where nobody has the
   * pane open there is no viewport, and building one here would attach a CDP
   * screencast and start encoding JPEGs for an audience of nobody — on the
   * same two cores the agent is using. A driver too old to answer the question
   * (or a fake that does not implement it) simply gets no boost.
   */
  private async boostAfterMotion(
    command: BrowserCommand,
    outcome: BrowserCommandOutcome,
  ): Promise<void> {
    if (!MOTION_ACTIONS.has(command.action.kind)) return;
    // NOTHING RAN, so nothing moved: `busy` was refused at the depth cap,
    // `expired` lost its result to eviction, `at_capacity` was never admitted.
    // Boosting after any of them spends 45 JPEG encodes on a picture that did
    // not change, on the cores the agent is using.
    if (outcome.status !== "ok") return;
    // A SUCCESSFUL RESULT, AND NOTHING ELSE — because a failed one is genuinely
    // ambiguous here and this is only a frame-rate hint.
    //
    // `ok: false` covers both "refused before touching the page"
    // (`out_of_viewport`, `unknown_ref`, a stale observation) and "ran, then
    // threw partway" (a click that landed before its follow-up timed out). The
    // driver cannot tell those apart either: its catch classifies by message
    // and snapshots the page either way, so `act_failed` arrives carrying a
    // fresh `stateToken` in BOTH cases. Nothing reaching this method
    // distinguishes them.
    //
    // Given that, the two mistakes are not equal. Boosting a refusal spends
    // 1.5s of 30fps encoding on a page that did not move, on the two cores the
    // agent is using; not boosting a partial act leaves a watcher at 10fps
    // through the settle of a command that failed anyway. The first is a real
    // cost on every refusal, the second a cosmetic one on a rarer path — so
    // the gate takes the side that never spends CPU on a still page.
    //
    // Making this exact would mean the DRIVER reporting whether it dispatched,
    // which is a change across every act path for a hint whose worst case is a
    // choppier second and a half. Named here rather than approximated with a
    // list of error codes, which is how this gate has been wrong twice.
    //
    // A duplicate resolved from the queue's cache still boosts: it reports the
    // original result and the queue does not say which of the two it was. That
    // is the honest limit of what is knowable here, and the cost is a second
    // boost over a repaint that did happen.
    if (!outcome.result.ok) return;
    try {
      const viewport = await this.driver.viewportIfWatched?.(command.tabId);
      viewport?.boost?.(ACTIVITY_BOOST_INTERVAL_MS, ACTIVITY_BOOST_WINDOW_MS);
    } catch {
      // A viewport whose page closed under it rejects here. The command
      // already succeeded and its result is already owed to the caller; a
      // frame-rate hint is never worth turning that into a 500.
    }
  }

  /**
   * Watch a tab.
   *
   * Not an HTTP route: frames are a stream, and the local engine's transport
   * is a function call rather than a socket. It lives on the handler anyway,
   * beside the command gate, because the daemon is where the lease is
   * ENFORCED — "any future path that reads the browser must go through the
   * daemon to inherit that" (the rollout doc's own words). A viewport that
   * subscribed straight to the driver would be exactly the reader that
   * bypasses it.
   *
   * While someone holds the browser, only THEY may watch: a second pane
   * showing a person's password field as they type it is the same leak as an
   * agent screenshotting it, and the lease is the only thing that knows whose
   * hands are on the page.
   */
  async subscribeFrames(args: {
    maxFrameBytes?: number;
    tabId?: string;
    holder?: string;
    listener: (frame: ViewportFrame) => void;
    /**
     * Called once if the subscription is revoked mid-stream because the lease
     * moved. The transport is expected to close the connection: a watcher who
     * has lost the right to watch should be told, not silently starved.
     */
    onRevoked?: (reason: LeaseRefusal) => void;
  }): Promise<
    | {
        ok: true;
        unsubscribe: () => void;
        /**
         * Re-ask the lease question out of band.
         *
         * Revoking on frame delivery covers a page that is painting. A STATIC
         * page paints nothing, so a watcher who lost the lease would sit on a
         * frozen picture indefinitely with no way to tell that apart from a
         * quiet page. The transport calls this on its own heartbeat.
         */
        revalidate: () => void;
        /**
         * Is the tab this subscription was made against still the live one?
         *
         * `TabViewport.dispose()` clears its listeners SILENTLY — no callback,
         * no terminal event — so a closed tab, a crashed renderer or a
         * `driver.close()` leaves a subscriber holding a subscription that will
         * simply never fire again. Over a socket that is indistinguishable from
         * a page nobody is touching. The transport asks on its heartbeat and
         * ends the stream when the answer turns false.
         */
        stillCurrent: () => Promise<boolean>;
        /** This viewport's own drop accounting; see below. */
        counters: () => ViewportCounters;
        noteTransportDrop: () => void;
        subscriberCount: () => number;
      }
    | { ok: false; error: string }
  > {
    const refusal = this.watcherRefusal(args.holder);
    if (refusal) return { ok: false, error: refusal };
    const viewport = await this.driver.viewport?.(args.tabId);
    if (!viewport) return { ok: false, error: "unknown_tab" };
    // Re-checked after the await: resolving the viewport can open a tab and
    // attach a CDP session, and a handoff during that is exactly the case this
    // whole method exists to refuse.
    const afterAwait = this.watcherRefusal(args.holder);
    if (afterAwait) return { ok: false, error: afterAwait };

    // ...and re-checked on EVERY frame. `watcherRefusal` at setup only says
    // who was allowed to watch when the socket opened; a pane that subscribed
    // while the lease was free would otherwise keep receiving frames for the
    // whole time somebody else is typing into the page. This is the only check
    // that tracks the lease rather than sampling it once.
    let live = true;
    let unsubscribe: (() => void) | undefined;
    const revoke = (reason: LeaseRefusal) => {
      if (!live) return;
      live = false;
      // May be called from inside `subscribe` itself, before the returned
      // function exists; the `live` flag holds the line until it does.
      unsubscribe?.();
      args.onRevoked?.(reason);
    };
    unsubscribe = viewport.subscribe((frame) => {
      if (!live) return;
      const lost = this.watcherRefusal(args.holder);
      if (lost) {
        revoke(lost);
        return;
      }
      args.listener(frame);
    }, args.maxFrameBytes);
    if (!live) unsubscribe();
    return {
      ok: true,
      unsubscribe: () => {
        live = false;
        unsubscribe?.();
      },
      revalidate: () => {
        if (!live) return;
        const lost = this.watcherRefusal(args.holder);
        if (lost) revoke(lost);
      },
      // Identity, not existence: `viewport(tabId)` re-creates a viewport for a
      // tab that was closed and reopened, so "something is there" would answer
      // true while this subscription pointed at a dead object.
      //
      // ANSWERS RATHER THAN THROWS, because the only caller is a heartbeat and
      // a heartbeat has nowhere to put an exception. `viewport()` throws on
      // ordinary paths — a closing context says "this browser is shutting
      // down", and the Electron engine refuses past its tab cap — and a
      // rejection escaping into that tick both stopped the tick (so the lease
      // went unchecked for the life of the stream) and, being unhandled, ended
      // the daemon process. "I could not confirm this is still your tab" is
      // false, and false is already the answer that ends the stream cleanly.
      stillCurrent: async () => {
        if (!live) return false;
        try {
          return (await this.driver.viewport?.(args.tabId)) === viewport;
        } catch {
          return false;
        }
      },
      /**
       * What this viewport has seen and thrown away, plus whose it is.
       *
       * Rides the heartbeat rather than a route of its own: the numbers are
       * only interesting to somebody already reading this stream, and a
       * separate endpoint would need its own auth, its own cadence and its own
       * way of naming which viewport it meant.
       */
      counters: () => viewport.counters(),
      /** A frame this viewport published that the transport could not take. */
      noteTransportDrop: () => viewport.noteTransportDrop(),
      subscriberCount: () => viewport.subscriberCount(),
    };
  }

  /**
   * The lease gate, without subscribing to a tab's frames.
   *
   * The VIDEO stream needs exactly this and nothing else: its pixels come from
   * the X display rather than from a tab's screencast, so `subscribeFrames`
   * would start a `Page.startScreencast` and a JPEG encoder that nobody reads —
   * on a box the agent is also using — purely to borrow the lease check.
   *
   * PER SUBSCRIBER, deliberately. One encoder serves every watcher, but who may
   * SEE it is asked of each of them separately: a person taking the browser
   * ends the other watchers' streams with their own `lease_held` while the
   * encoder keeps running for the holder's own pane. End reasons are about who
   * may look, not about who is encoding.
   */
  watchLease(args: {
    holder?: string;
    onRevoked?: (reason: LeaseRefusal) => void;
  }):
    | { ok: true; revalidate: () => void; release: () => void }
    | { ok: false; error: LeaseRefusal } {
    const refusal = this.watcherRefusal(args.holder);
    if (refusal) return { ok: false, error: refusal };
    let live = true;
    return {
      ok: true,
      revalidate: () => {
        if (!live) return;
        const lost = this.watcherRefusal(args.holder);
        if (!lost) return;
        live = false;
        args.onRevoked?.(lost);
      },
      release: () => {
        live = false;
      },
    };
  }

  /**
   * Forward a person's input.
   *
   * Requires the lease, and requires it to be THEIRS — this is the one path
   * that puts keystrokes into the page without a per-action approval, so the
   * question "who is typing" has to have an answer that is not "whoever
   * reached the endpoint".
   */
  async dispatchInput(args: {
    tabId?: string;
    holder: string;
    events: readonly ViewportInputEvent[];
    anchor?: unknown;
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    const stillTheirs = () => {
      const refused =
        this.authority === "shared"
          ? undefined
          : leaseRefusalFor(this.lease.state(), {
              source: "manual",
              holder: args.holder,
            });
      if (refused) return refused;
      if (args.anchor !== undefined) {
        const before = parseAnchor(args.anchor);
        const after = this.driver.interactionAnchor?.();
        if (
          !before ||
          !after ||
          before.bootId !== this.bootId ||
          before.tabId !== after.tabId ||
          before.url !== after.url ||
          before.navCounter !== after.navCounter ||
          before.viewportRevision !== after.viewportRevision
        ) {
          return "page_changed";
        }
      }
      return undefined;
    };
    const refusal = stillTheirs();
    if (refusal) return { ok: false, error: refusal };
    const viewport = await this.driver.viewport?.(
      parseAnchor(args.anchor)?.tabId ?? args.tabId,
    );
    if (!viewport) return { ok: false, error: "unknown_tab" };
    // Re-asked after the await and then before EVERY event: a batch is up to
    // 64 keystrokes and pointer moves, and a lease that expires or is handed
    // on midway through must not let the previous holder keep typing into
    // somebody else's page.
    const afterAwait = stillTheirs();
    if (afterAwait) return { ok: false, error: afterAwait };
    let inputRefusal: string | undefined;
    await viewport.dispatchInput(
      args.events,
      () => {
        inputRefusal = stillTheirs();
        return inputRefusal === undefined;
      },
      args.holder,
    );
    if (inputRefusal === "page_changed")
      return { ok: false, error: inputRefusal };
    // AFTER the dispatch, so the boost covers the repaint it caused rather
    // than the frame before it — and only when there WAS a dispatch: an empty
    // batch changed nothing on the page, and raising the screencast to 30fps
    // for a second and a half over it is a box paying for nothing.
    if (args.events.length > 0) {
      viewport.boost?.(ACTIVITY_BOOST_INTERVAL_MS, ACTIVITY_BOOST_WINDOW_MS);
    }
    return { ok: true };
  }

  /** May this watcher see frames right now? */
  private watcherRefusal(holder: string | undefined): LeaseRefusal | undefined {
    if (this.authority === "shared") return undefined;
    const lease = this.lease.state();
    if (lease.state === "free") return undefined;
    return holder && holder === lease.holder
      ? undefined
      : lease.state === "held"
      ? "lease_held"
      : "lease_parked";
  }

  /**
   * Lease control. Every action names its `holder` so one person's lease
   * cannot be released by another tab that happens to know the endpoint.
   */
  private handleLease(req: DaemonRequest): DaemonResponse {
    if (this.authority === "shared" && req.method !== "GET")
      return {
        status: 409,
        body: { error: "shared_authority", bootId: this.bootId },
      };
    if (req.method === "GET") {
      return { status: 200, body: this.leaseBody(this.lease.state()) };
    }
    let parsed: {
      action?: unknown;
      holder?: unknown;
      ttlMs?: unknown;
      kind?: unknown;
    };
    try {
      parsed = JSON.parse(req.body) as typeof parsed;
    } catch {
      return {
        status: 400,
        body: { error: "invalid_json", bootId: this.bootId },
      };
    }
    const holder = typeof parsed?.holder === "string" ? parsed.holder : "";
    if (!holder) {
      return {
        status: 400,
        body: { error: "holder_required", bootId: this.bootId },
      };
    }
    const ttlMs =
      typeof parsed?.ttlMs === "number" && Number.isFinite(parsed.ttlMs)
        ? parsed.ttlMs
        : undefined;
    // Anything but the exact string is a person: a mislabelled script would
    // make the resume note tell the model a human was here, and the note's
    // whole job is to say what actually touched the page.
    const kind: LeaseHolderKind =
      parsed?.kind === "script" ? "script" : "human";

    let state: LeaseState;
    switch (parsed?.action) {
      case "acquire":
        state = this.lease.acquire(holder, ttlMs, kind);
        break;
      case "heartbeat":
        state = this.lease.heartbeat(holder, ttlMs);
        break;
      case "resume":
      case "release":
        state = this.lease.resume(holder);
        break;
      default:
        return {
          status: 400,
          body: { error: "invalid_lease_action", bootId: this.bootId },
        };
    }
    // An acquire that did not take (someone else holds it) is a 409, not a
    // silent no-op: a UI that thinks it has the browser would show a person a
    // live view while the model kept driving.
    const took =
      parsed.action !== "acquire" ||
      (state.state === "held" && state.holder === holder);
    return {
      status: took ? 200 : 409,
      body: this.leaseBody(state),
    };
  }

  private leaseBody(state: LeaseState): Record<string, unknown> {
    return {
      lease: state,
      bootId: this.bootId,
    };
  }

  /** Map a queue outcome to an HTTP response. */
  private mapOutcome(outcome: BrowserCommandOutcome): DaemonResponse {
    switch (outcome.status) {
      case "ok":
        // A command the lease caught INSIDE the queue (at dequeue, or between
        // an act and its capture) comes back as an ok outcome carrying
        // `leaseBlocked`. Map it to the same 423 the gate returns: one refusal
        // whichever side of the queue the handoff happened on.
        if (outcome.result.leaseBlocked) {
          const lease = this.lease.state();
          // The ENVELOPE carries the bare code, because that is what the client
          // codec matches on: a `lease_parked: <prose>` forwarded whole reads
          // to it as an unknown refusal and gets reported as `held`, which is
          // the wrong word for "the browser is parked mid-handoff". The prose
          // is not lost — it rides along as `detail`.
          const code =
            parseBrowserdErrorCode(outcome.result.error) ?? "lease_held";
          return {
            status: 423,
            body: {
              error: code,
              ...(outcome.result.error && outcome.result.error !== code
                ? { detail: outcome.result.error }
                : {}),
              ...(lease.state === "free"
                ? {}
                : { holder: lease.holder, holderKind: lease.holderKind }),
              bootId: outcome.bootId,
            },
          };
        }
        // An `act` refused for a stale observation (L3) rides back as an OK
        // outcome carrying a `staleObservation` result; surface it as a 409 with
        // the fresh state so the caller re-decides.
        if (outcome.result.staleObservation) {
          return {
            status: 409,
            body: {
              error: "stale_observation",
              result: outcome.result,
              bootId: outcome.bootId,
            },
          };
        }
        return {
          status: 200,
          body: {
            status: "ok",
            result: outcome.result,
            bootId: outcome.bootId,
          },
        };
      case "busy":
        return {
          status: 429,
          body: { status: "busy", bootId: outcome.bootId },
        };
      case "expired":
        return {
          status: 409,
          body: { error: "command_expired", bootId: outcome.bootId },
        };
      case "at_capacity":
        return {
          status: 503,
          body: { error: "daemon_at_capacity", bootId: outcome.bootId },
        };
    }
  }
}

function readNumber(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Minimal structural validation — the queue trusts the envelope's shape. */
function isValidCommand(value: unknown): value is BrowserCommand {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<BrowserCommand>;
  return (
    typeof candidate.commandId === "string" &&
    candidate.commandId.length > 0 &&
    typeof candidate.source === "string" &&
    typeof candidate.action === "object" &&
    candidate.action !== null &&
    (candidate.tabId === undefined || typeof candidate.tabId === "string") &&
    (candidate.holder === undefined || typeof candidate.holder === "string")
  );
}

/**
 * The origins a profile export must leave out: `[]` for a bare request, and
 * `undefined` when the body names anything that isn't an http(s) origin.
 */
export function parseExcludeOrigins(body: string | undefined): string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body || "{}");
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const raw = (parsed as { excludeOrigins?: unknown }).excludeOrigins;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 16) return undefined;
  const origins: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") return undefined;
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      return undefined;
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin !== entry) {
      return undefined;
    }
    origins.push(entry);
  }
  return origins;
}
