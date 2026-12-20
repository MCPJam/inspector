/**
 * The local harness execution controller (Claude Code, Codex — one per
 * harness, each with its own runtime, rollout and authorization): what the user asked for, what the
 * machine is doing about it, and what a turn may actually carry.
 *
 * ── Three pieces of state, deliberately not one ──────────────────────────
 * The previous shape collapsed everything into two booleans, and every bug in
 * it came from that. Here they stay apart:
 *
 *   REQUESTED TARGET — the user's explicit choice. Survives readiness,
 *     sign-out, expiry and install failure. Losing it is how an explicit "run
 *     on my machine" silently became a cloud turn.
 *   RUNTIME OPERATION — what the install is doing, shared across Inspector
 *     windows through the server's own record.
 *   AUTHORIZATION — the stored consent grant, and the in-memory approval that
 *     has been captured but not yet spent.
 *
 * `phase` is DERIVED from those three on every render. It is not a fourth
 * mutable copy: a stored phase and the facts it summarizes drift within one
 * async round trip, and the drift always shows up as a dialog that will not
 * close or a Send that will not enable.
 *
 * ── What happens on its own, and what never does ─────────────────────────
 * A user who has authorized a harness on this machine keeps a working runtime
 * without clicking anything: the readiness renewal below asks the server for a
 * fresh grant, and the server (under the `auto` update policy) installs a newer
 * pinned pack in the BACKGROUND while sessions keep running on the permitted
 * previous one. When the server's selection moves to the new pack, renewal
 * re-mints the grant onto it under the same durable authorization and the
 * same permission profile — an update never widens what was approved.
 *
 * What never happens: polling, remounting, focusing and reconnecting are
 * reads that start no install for a user who has NOT authorized the harness
 * (that is **Install & allow**), and a grant is minted only against an
 * approval a human clicked or the durable authorization it produced, after
 * the context it was clicked under is re-checked.
 *
 * ── Why "unknown" is never resolved to a target ──────────────────────────
 * A failed availability fetch, a 401, and a first render before anything has
 * loaded are all *unknown* — not "cloud is available" and not "cloud is
 * absent". Picking a default from any of them would either hide the local
 * option on a machine that has it, or claim a cloud target that does not
 * exist. So the default is only ever chosen from a SUCCESSFUL response, and
 * everything else shows a loading or recovery state.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HOSTED_MODE } from "@/lib/config";
import { useLocalHarnessRollouts } from "@/hooks/useComputersEnabled";
import { DEFAULT_LOCAL_HARNESS_ID } from "@/shared/harness-descriptors";
import {
  fetchLocalHarnessAvailability,
  fetchLocalHarnessRuntimeStatus,
  mintLocalHarnessConsent,
  parseStoredLocalHarnessConsent,
  persistLocalHarnessConsent,
  ensureLocalHarnessReady,
  readLocalHarnessConsentSnapshot,
  registerLocalHarnessWorkspace,
  revokeLocalHarnessConsent,
  revokeLocalHarnessGrantId,
  startLocalHarnessRuntimeInstall,
  subscribeLocalHarnessConsent,
  asLocalHarnessClientId,
  LOCAL_HARNESS_CLIENT_NAMES,
  type LocalHarnessClientId,
  type LocalHarnessAvailabilityView,
  type LocalHarnessConsentExpectations,
  type LocalHarnessError,
  type LocalHarnessRuntimeStatus,
  type StoredLocalHarnessConsent,
} from "@/lib/local-harness-consent";

export type HarnessExecutionTarget = "hosted" | "local-native";

const STORAGE_PREFIX = "mcp-local-harness-target-v1";
const TARGET_EVENT = "local-harness-target-changed";
/** How often to re-read a running install. Matches the route's Retry-After. */
const POLL_INTERVAL_MS = 1_000;

/**
 * Whether a stored grant still names what this machine would run now. One
 * rule, used by the phase and by the send backstop, so the gate and the
 * backstop cannot disagree.
 *
 * The runtime is compared with the one the server SELECTED — this build's
 * desired pack, or its permitted previous one while an update installs or
 * after a rollback — not with the desired pack alone: a grant on the
 * permitted pack is exactly right while it is the one that runs. Version AND
 * digest, because a pack rebuilt at the same version is a different tree and
 * the tree is what consent named.
 */
export function localHarnessGrantIsCurrent(
  grant: Pick<StoredLocalHarnessConsent, "runtime" | "target">,
  status: LocalHarnessRuntimeStatus | null,
  availability: Pick<
    LocalHarnessAvailabilityView,
    "expectedPack" | "policyVersion" | "permissionProfile" | "machineId"
  >,
): boolean {
  const selected =
    status?.state === "ready" && status.packVersion !== undefined && status.digest !== undefined
      ? { packVersion: status.packVersion, treeDigest: status.digest }
      : availability.expectedPack;
  const staleRuntime =
    selected !== null &&
    (grant.runtime.packVersion !== selected.packVersion ||
      grant.runtime.digest !== selected.treeDigest);
  const stalePolicy =
    grant.target.policyVersion !== availability.policyVersion ||
    grant.target.permissionProfile !== availability.permissionProfile;
  const staleMachine =
    availability.machineId !== null &&
    grant.target.machineId !== availability.machineId;
  return !staleRuntime && !stalePolicy && !staleMachine;
}

function storageKey(
  projectId: string,
  harnessId: LocalHarnessClientId = DEFAULT_LOCAL_HARNESS_ID,
): string {
  // The default runtime keeps its original key; every other harness has its own.
  return harnessId === DEFAULT_LOCAL_HARNESS_ID
    ? `${STORAGE_PREFIX}:${projectId}`
    : `${STORAGE_PREFIX}:${harnessId}:${projectId}`;
}

/**
 * Whether local execution of THIS harness is enabled for the member. Each
 * harness is its own rollout; every flag is read unconditionally (hooks
 * cannot be conditional) and the harness picks its own.
 */
function useLocalHarnessFlag(harnessId: LocalHarnessClientId): boolean {
  return useLocalHarnessRollouts()[harnessId];
}

const availabilityRequests = new Map<string, ReturnType<typeof fetchLocalHarnessAvailability>>();

function fetchScopedAvailability(
  projectId: string | null | undefined,
  harnessId: LocalHarnessClientId,
  userKey: string | null | undefined,
) {
  const key = JSON.stringify([projectId, harnessId, userKey]);
  const pending = availabilityRequests.get(key);
  if (pending) return pending;
  const request = fetchLocalHarnessAvailability(projectId, harnessId);
  availabilityRequests.set(key, request);
  // Share reads from the same effect flush, but don't reuse a read started
  // before a later consent invalidation.
  queueMicrotask(() => availabilityRequests.delete(key));
  return request;
}

/**
 * The target for this session, when `localStorage` will not hold it.
 *
 * A private window, a blocked-site-data setting or a full quota all make
 * `setItem` throw. Without this the write vanished AND the notify vanished with
 * it — `dispatchEvent` sat inside the same `try`, after the call that threw —
 * so every reader kept answering `null`.
 *
 * That is not a cosmetic loss. `requestedTarget` still derives `local-native`
 * on a machine with no cloud target, so the TURN runs on the user's machine
 * while `useLocalHarnessRunsHere` reads no stored target and labels the tools
 * "runs in sandbox". Of everything this feature can get wrong, that sentence is
 * the one it must not: there is no sandbox, and the agent is running as the
 * user's own account.
 *
 * Per-session rather than durable, which is the honest scope of it: nothing
 * here can outlive a reload when the browser refuses to store anything.
 */
const sessionTargets = new Map<string, HarnessExecutionTarget>();

export function loadStoredHarnessTarget(
  projectId: string,
  harnessId: LocalHarnessClientId = DEFAULT_LOCAL_HARNESS_ID,
): HarnessExecutionTarget | null {
  const key = storageKey(projectId, harnessId);
  // The unstored choice FIRST, and it is not shadowing a good stored value:
  // `sessionTargets` only ever holds a key whose write localStorage refused.
  // Reading storage first meant a value it accepted EARLIER — say `hosted`,
  // from before the quota filled — outranked the `local-native` the user has
  // just chosen and storage has just rejected, so the new choice was dropped
  // and the old one kept answering.
  const unstored = sessionTargets.get(key);
  if (unstored !== undefined) return unstored;
  try {
    const raw = localStorage.getItem(key);
    if (raw === "hosted" || raw === "local-native") return raw;
  } catch {
    // A read that throws is a browser that will not answer, not a user who
    // chose nothing.
  }
  return null;
}

export function saveHarnessTarget(
  projectId: string,
  target: HarnessExecutionTarget,
  harnessId: LocalHarnessClientId = DEFAULT_LOCAL_HARNESS_ID,
): void {
  const key = storageKey(projectId, harnessId);
  try {
    localStorage.setItem(key, target);
    // Durably stored, so the fallback must stop speaking for this key —
    // including a failure recorded earlier in this session. A write from
    // ANOTHER tab never reaches here, which is why the `storage` listener
    // below clears it too.
    sessionTargets.delete(key);
  } catch {
    // Kept for this session only. Nothing here survives a reload when the
    // browser refuses to store anything, and a target the user re-confirms is
    // a better answer than one that is quietly wrong.
    sessionTargets.set(key, target);
  }
  // Either way: the notify used to sit inside the `try`, after the call that
  // threw, so the one path that needed subscribers to re-read never told them.
  window.dispatchEvent(new CustomEvent(TARGET_EVENT));
}

/** Test seam: the in-memory fallback is module state. */
export function resetSessionHarnessTargetsForTests(): void {
  sessionTargets.clear();
}

function subscribeTarget(callback: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (!event.key?.startsWith(STORAGE_PREFIX)) return;
    // Another tab just stored this key, so whatever THIS tab could not store
    // for it is now the older answer. Dropping the fallback here is what lets
    // the cross-tab value through: `loadStoredHarnessTarget` reads memory
    // first, and a `storage` event never runs this tab's `saveHarnessTarget`,
    // so nothing else would ever clear it — the stale local choice would keep
    // answering until a reload.
    //
    // Only the key that changed. Other projects' unstored choices are still
    // the newest thing anyone knows about them.
    sessionTargets.delete(event.key);
    callback();
  };
  window.addEventListener(TARGET_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(TARGET_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * What the UI renders, and what the gate reads.
 *
 * One value with a reason beside it, rather than a pile of booleans a caller
 * has to reassemble in the right order.
 */
export type LocalHarnessPhase =
  /** Nothing is known yet, or the last fetch failed and told us nothing. */
  | "loading"
  /** This Inspector cannot run this harness locally at all. */
  | "unavailable"
  /** A member identity is required and there is not one. */
  | "needs-signin"
  /** No folder has been chosen or registered yet. */
  | "needs-workspace"
  /** Everything is in place except a consent grant. */
  | "needs-consent"
  /** A runtime install is running (here or in another window). */
  | "installing"
  /** A grant request is in flight. */
  | "authorizing"
  /** The last install attempt failed with a named reason. */
  | "failed"
  /** The last install attempt was abandoned by its owner. */
  | "interrupted"
  /** A verified runtime and a valid grant: a turn can run. */
  | "ready";

export function localHarnessSetupBlocksSend({ inScope, phase }: {
  inScope: boolean;
  phase: LocalHarnessPhase;
}): boolean {
  return inScope && (phase === "needs-consent" || phase === "needs-workspace");
}


export interface LocalHarnessPendingApproval {
  attemptId: string;
  /** What the human was shown and clicked against. */
  expectations: LocalHarnessConsentExpectations;
  projectId: string;
  workspaceGrantId: string;
  workspaceDisplayRoot: string;
  /** The signed-in user at the moment of approval. */
  /**
   * The signed-in member, `null` when signed OUT, `undefined` while the answer
   * is still loading.
   *
   * The distinction matters: this is a Convex query result on the caller's
   * side, and collapsing "not answered yet" into "signed out" made the phase
   * `needs-signin` for the whole window that query was in flight — telling a
   * signed-in user to sign in, and disabling Allow, on a session that had
   * already passed availability.
   */
  userKey: string | null | undefined;
  /** The host/surface this approval was captured for. */
  scopeKey: string;
  approvedAt: number;
}

export interface LocalHarnessControllerState {
  /** The harness this controller manages, and the name a user reads for it. */
  harnessId?: LocalHarnessClientId;
  harnessName?: string;
  /** The user's explicit choice, preserved through everything below. */
  requestedTarget: HarnessExecutionTarget | null;
  /** What a turn would actually run on right now. */
  effectiveTarget: HarnessExecutionTarget;
  phase: LocalHarnessPhase;
  /** Why the phase is what it is, when there is something to say. */
  reason: string | null;
  availability: LocalHarnessAvailabilityView | null;
  /** True until availability has resolved once, successfully or otherwise. */
  loading: boolean;
  /** Set when the last availability fetch failed. Not "cloud is absent". */
  availabilityError: LocalHarnessError | null;
  runtimeStatus: LocalHarnessRuntimeStatus | null;
  /** A temporary status-fetch failure, distinct from a failed install. */
  statusFetchFailed: boolean;
  consent: StoredLocalHarnessConsent | null;
  workspace: { workspaceGrantId: string; displayRoot: string } | null;
  pendingApproval: LocalHarnessPendingApproval | null;
  /** Only meaningful from a SUCCESSFUL availability response. */
  hostedAvailable: boolean | null;

  /** A first-time setup belongs to the current member, project and client. */
  beginSetup: () => AbortSignal;
  select: (target: HarnessExecutionTarget) => void;
  refresh: () => void;
  chooseWorkspace: (
    selection: { path: string } | { useSuggested: true },
  ) => Promise<
    | { ok: true; workspace: { workspaceGrantId: string; displayRoot: string } }
    | LocalHarnessError
  >;
  /**
   * Adopt a workspace some OTHER trusted caller already registered.
   *
   * The Electron picker runs in the MAIN process: it opens the OS dialog and
   * calls the route itself, and hands the renderer back an opaque id and a
   * tilde-shortened display root. There is no path to re-register — by design,
   * because a renderer that could name a path could name `/`.
   */
  adoptWorkspace: (grant: {
    workspaceGrantId: string;
    displayRoot: string;
  }) => void;
  /** Capture what the human approved. Does not download and does not mint. */
  captureApproval: (args: {
    expectations: LocalHarnessConsentExpectations;
    scopeKey: string;
  }) => LocalHarnessPendingApproval | null;
  /** Discard a captured approval. Setup already running is not stopped. */
  cancelApproval: () => void;
  /** Start (or join) an install for the captured approval. */
  startInstall: () => Promise<
    { ok: true; kind: "accepted" | "ready" } | LocalHarnessError
  >;
  /** Mint and persist a grant for the still-current approval. */
  authorize: () => Promise<
    { ok: true; consent: StoredLocalHarnessConsent } | LocalHarnessError
  >;
  revoke: () => Promise<void>;
  /** A fresh, re-checked snapshot for one send. Null ⇒ do not send local. */
  resolveSendTarget: () => {
      serverAuthorized?: boolean;
    target: StoredLocalHarnessConsent["target"];
    token: string;
  } | null;
}

export interface UseLocalHarnessControllerArgs {
  projectId: string | null | undefined;
  /**
   * The signed-in member, as the surface knows it. Null ⇒ signed out.
   *
   * Not used AS an identity — the server resolves that — but a change to it
   * invalidates a captured approval, because the human who clicked is not
   * necessarily the human who would now run.
   */
  /**
   * The signed-in member, `null` when signed OUT, `undefined` while the answer
   * is still loading.
   *
   * The distinction matters: this is a Convex query result on the caller's
   * side, and collapsing "not answered yet" into "signed out" made the phase
   * `needs-signin` for the whole window that query was in flight — telling a
   * signed-in user to sign in, and disabling Allow, on a session that had
   * already passed availability.
   */
  userKey: string | null | undefined;
  /** True when the previewed host/surface is in local-harness scope. */
  inScope: boolean;
  /** Identifies the host/surface an approval was captured under. */
  scopeKey: string;
  /**
   * The harness this controller manages. Each local harness has its own
   * runtime, rollout, authorization and stored choice. Absent or not a local
   * harness: Claude Code, which is what this controller meant before there
   * was a second one.
   */
  harnessId?: string | null;
}

export function useLocalHarnessController(
  args: UseLocalHarnessControllerArgs,
): LocalHarnessControllerState {
  const { projectId, userKey, inScope, scopeKey } = args;
  const harnessId: LocalHarnessClientId = asLocalHarnessClientId(args.harnessId) ?? DEFAULT_LOCAL_HARNESS_ID;
  const harnessName = LOCAL_HARNESS_CLIENT_NAMES[harnessId];
  const flagEnabled = useLocalHarnessFlag(harnessId);
  const offerable = !HOSTED_MODE && flagEnabled;

  // Availability is shared by clients using the same project and harness.
  // Folder choices and pending approvals also belong to the active client.
  const availabilityScope = useMemo(
    () => ({ projectId, userKey, harnessId, inScope, offerable }),
    [projectId, userKey, harnessId, inScope, offerable],
  );
  const scopeToken = useMemo(
    () => ({ availabilityScope, scopeKey }),
    [availabilityScope, scopeKey],
  );
  const currentScope = useRef(scopeToken);
  currentScope.current = scopeToken;
  const [availabilityResult, setAvailability] = useState<{
    scope: typeof availabilityScope;
    value: LocalHarnessAvailabilityView;
  } | null>(null);
  const availability = availabilityResult?.scope === availabilityScope
    ? availabilityResult.value
    : null;
  const [availabilityError, setAvailabilityError] =
    useState<LocalHarnessError | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);

  const [runtimeStatus, setRuntimeStatus] =
    useState<LocalHarnessRuntimeStatus | null>(null);
  const [statusFetchFailed, setStatusFetchFailed] = useState(false);
  /**
   * The attempt this hook is observing.
   *
   * A REF, not state: nothing renders from it, and a re-render on every poll
   * would be a render per second for a value only the poll compares against.
   * Its job is to let a late response from a superseded attempt be dropped.
   */
  const observedAttemptRef = useRef<string | null>(null);

  const [workspace, setWorkspace] = useState<{
    workspaceGrantId: string;
    displayRoot: string;
  } | null>(null);
  /**
   * The same value, readable synchronously.
   *
   * `captureApproval` runs in the SAME tick as the registration that precedes
   * it — the dialog registers the suggested folder and then captures what the
   * user approved — and a `useState` value does not update until the next
   * render. Reading the render closure there meant the very first
   * **Install & allow** captured nothing and reported "choose a folder" for a
   * folder that had just been registered.
   */
  const workspaceRef = useRef<{
    workspaceGrantId: string;
    displayRoot: string;
  } | null>(null);
  /**
   * A folder chosen for one setup belongs to that member, project and host.
   * A stored consent can still supply the new project's folder.
   */
  const workspaceScope = useRef(scopeToken);
  const mountedSetupScope = useRef<typeof scopeToken | null>(null);
  const setupAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedSetupScope.current = scopeToken;
    if (workspaceScope.current !== scopeToken) {
      workspaceScope.current = scopeToken;
      workspaceRef.current = null;
      setWorkspace(null);
      // Install attempts are per harness too: an id latched from the previous
      // harness's install would read every poll of this one's as a superseded
      // straggler and drop it.
      observedAttemptRef.current = null;
    }
    return () => {
      mountedSetupScope.current = null;
      setupAbort.current?.abort();
      setupAbort.current = null;
    };
  }, [scopeToken]);
  const beginSetup = useCallback(() => {
    if (mountedSetupScope.current !== scopeToken || currentScope.current !== scopeToken) return AbortSignal.abort();
    const controller = new AbortController();
    setupAbort.current = controller;
    return controller.signal;
  }, [scopeToken]);

  const [pendingApproval, setPendingApproval] =
    useState<LocalHarnessPendingApproval | null>(null);
  const pendingApprovalRef = useRef<LocalHarnessPendingApproval | null>(null);
  pendingApprovalRef.current = pendingApproval;

  const [authorizing, setAuthorizing] = useState(false);

  // ── Consent, read through the store so another tab re-renders us ─────────
  //
  // The snapshot is the raw STRING: `useSyncExternalStore` compares snapshots
  // by identity, and a fresh parsed object on every read is an infinite render
  // loop.
  const consentSnapshot = useSyncExternalStore(
    subscribeLocalHarnessConsent,
    () => readLocalHarnessConsentSnapshot(projectId, harnessId),
    () => null,
  );
  const storedTarget = useSyncExternalStore(
    subscribeTarget,
    () => (projectId ? loadStoredHarnessTarget(projectId, harnessId) : null),
    () => null,
  );

  // ── Expiry ───────────────────────────────────────────────────────────────
  //
  // A grant expires by the CLOCK, and no storage event fires when it does. The
  // timer and focus listeners advance the time used to validate the snapshot
  // even when storage hasn't changed.
  const [expiryCheckedAt, setExpiryCheckedAt] = useState(0);
  const consent = useMemo(
    () => parseStoredLocalHarnessConsent(consentSnapshot, Math.max(expiryCheckedAt, Date.now())),
    [consentSnapshot, expiryCheckedAt],
  );

  useEffect(() => {
    if (consent === null) return;
    const expiresAt = Date.parse(consent.expiresAt);
    if (!Number.isFinite(expiresAt)) return;
    const delay = Math.max(0, expiresAt - Date.now());
    // A background tab's timers are throttled and a sleeping laptop's do not
    // run at all, so the timer is a convenience rather than the guarantee. The
    // guarantees are the focus listener below and the pre-send re-check in
    // `resolveSendTarget`.
    const timer = setTimeout(
      () => setExpiryCheckedAt(Date.now()),
      Math.min(delay + 250, 2_147_483_000),
    );
    return () => clearTimeout(timer);
  }, [consent]);

  useEffect(() => {
    const recheck = () => {
      setExpiryCheckedAt(Date.now());
      setRefreshToken((n) => n + 1);
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("online", recheck);
    // Forget may revoke server-side consent without changing the cached grant.
    const unsubscribe = offerable && inScope
      ? subscribeLocalHarnessConsent(recheck)
      : undefined;
    return () => {
      unsubscribe?.();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("online", recheck);
    };
  }, [offerable, inScope]);

  // ── Availability ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!offerable || !inScope) {
      setAvailability(null);
      setAvailabilityError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void fetchScopedAvailability(projectId, harnessId, userKey).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setAvailability({ scope: availabilityScope, value: result.availability });
        setAvailabilityError(null);
        setRuntimeStatus(result.availability.runtimeStatus);
      } else {
        // A refresh error leaves the last reported ownership and grant terms
        // in effect for this scope.
        setAvailabilityError(result);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [offerable, inScope, refreshToken, projectId, harnessId, userKey, availabilityScope]);

  // Windows needs the pack's verified Job Object launcher to prove ownership.
  // A missing pack can still be installed by an eligible member.
  const canInstallBeforeOwnershipProof =
    availability?.status === "ownership-unprovable" &&
    availability.setupAvailable === true &&
    availability.runtimeStatus.state !== "ready";

  // ── Polling a running install ────────────────────────────────────────────
  //
  // Runs whenever the OPERATION is active, regardless of whether a dialog is
  // open or a workspace has been chosen: the install is a machine-wide fact,
  // and a user who closed the dialog still needs the composer to say what is
  // happening. Stops at a terminal result. Never starts work.
  const operationActive =
    runtimeStatus?.state === "downloading" || runtimeStatus?.state === "verifying";

  useEffect(() => {
    if (!offerable || !inScope || !operationActive) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      const result = await fetchLocalHarnessRuntimeStatus({ harnessId });
      if (cancelled) return;
      if (!result.ok) {
        // A status fetch that failed is NOT a failed install. Saying so would
        // turn a flaky loopback read into "your download failed", and the user
        // would retry something that is still running.
        setStatusFetchFailed(true);
      } else {
        setStatusFetchFailed(false);
        const observed = observedAttemptRef.current;
        const incoming = result.status.attemptId ?? null;
        // A late response from a SUPERSEDED attempt is dropped. Without this a
        // slow poll from the previous attempt can overwrite the state of the
        // retry that replaced it.
        //
        // Dropped, and nothing more: this used to `return` out of `tick`, which
        // is where the next poll is scheduled — so one straggler ended the
        // polling loop, and whatever was actually installing went unwatched
        // until a remount.
        const supersededStraggler =
          observed !== null &&
          incoming !== null &&
          incoming !== observed &&
          result.status.state !== "ready";
        if (!supersededStraggler) {
          setRuntimeStatus(result.status);
          // Availability verifies the installed launcher before offering to run.
          if (canInstallBeforeOwnershipProof && result.status.state === "ready") {
            setRefreshToken((n) => n + 1);
          }
          if (incoming !== null && observed === null) {
            observedAttemptRef.current = incoming;
          }
          // Let the latch go at a terminal result. It exists to recognise
          // stragglers from the attempt being watched, and once that attempt
          // has ENDED a different id is necessarily a newer attempt rather
          // than an older straggler. Holding it made a retry started in
          // another Inspector window unobservable here: every poll of it was
          // read as superseded, and this window sat on `failed` while the
          // install it describes was already running.
          if (
            result.status.state === "ready" ||
            result.status.state === "failed" ||
            result.status.state === "interrupted"
          ) {
            observedAttemptRef.current = null;
          }
        }
      }
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [offerable, inScope, operationActive, harnessId, canInstallBeforeOwnershipProof]);

  // ── Invalidating a captured approval ─────────────────────────────────────
  //
  // Everything a human's click was ABOUT. If any of it changes, the click no
  // longer describes what would happen, so the approval is discarded and the
  // dialog is the way back. Kept in one effect so a new invalidation reason is
  // added in one place rather than three.
  useEffect(() => {
    if (pendingApproval === null) return;
    const stale =
      pendingApproval.projectId !== (projectId ?? "") ||
      (userKey !== undefined && pendingApproval.userKey !== userKey) ||
      pendingApproval.scopeKey !== scopeKey ||
      !inScope ||
      !offerable ||
      (workspace !== null &&
        workspace.workspaceGrantId !== pendingApproval.workspaceGrantId);
    if (stale) setPendingApproval(null);
  }, [
    pendingApproval,
    projectId,
    userKey,
    scopeKey,
    inScope,
    offerable,
    workspace,
  ]);

  // A change in the runtime or policy the approval named invalidates it too:
  // approving version 3.4.0 is not approving 3.5.0.
  useEffect(() => {
    if (pendingApproval === null || availability === null) return;
    const expected = availability.expectedPack;
    const drifted =
      (expected !== null &&
        (expected.packVersion !== pendingApproval.expectations.packVersion ||
          expected.treeDigest !== pendingApproval.expectations.treeDigest)) ||
      availability.policyVersion !== pendingApproval.expectations.policyVersion ||
      availability.permissionProfile !==
        pendingApproval.expectations.permissionProfile ||
      (availability.machineId !== null &&
        availability.machineId !== pendingApproval.expectations.machineId);
    if (drifted) setPendingApproval(null);
  }, [pendingApproval, availability]);

  // The runtime the server currently selects. When it moves — a background
  // update activated, or a rollback — the renewal below re-runs at once and
  // re-mints the grant onto it, instead of waiting for the grant to expire.
  const selectedRuntimeDigest =
    (runtimeStatus ?? availability?.runtimeStatus)?.state === "ready"
      ? ((runtimeStatus ?? availability?.runtimeStatus)?.digest ?? null)
      : null;

  // Reopen/reload, credential expiry and a runtime update never require
  // another authorization click.
  useEffect(() => {
    if (!offerable || !inScope || !projectId || !userKey || availability?.preferredVenue !== "local") return;
    let cancelled = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewing = false;
    const renew = async () => {
      if (cancelled || renewing) return;
      renewing = true;
      try {
        const ready = await ensureLocalHarnessReady(projectId, false, abort.signal, undefined, harnessId);
        if (!cancelled) {
          setRefreshToken(value => value + 1);
          timer = setTimeout(renew, Math.max(30_000, Date.parse(ready.expiresAt) - Date.now() - 60_000));
        }
      } catch { /* Existing status and retry controls expose failures. */ }
      finally { renewing = false; }
    };
    void renew();
    const focus = () => { if (timer) clearTimeout(timer); void renew(); };
    window.addEventListener("focus", focus);
    return () => { cancelled = true; abort.abort(); if (timer) clearTimeout(timer); window.removeEventListener("focus", focus); };
  }, [offerable, inScope, projectId, userKey, availability?.preferredVenue, harnessId, selectedRuntimeDigest]);

  // ── The requested target ─────────────────────────────────────────────────
  const hostedAvailable = availability?.hostedAvailable ?? null;

  const requestedTarget: HarnessExecutionTarget | null = useMemo(() => {
    if (!offerable || !inScope) return null;
    return availability?.preferredVenue === "local" || (availabilityError && consent?.serverAuthorized) ? "local-native" : null;
  }, [offerable, inScope, availability?.preferredVenue, availabilityError, consent?.serverAuthorized]);

  useEffect(() => {
    if (availability?.preferredVenue === "local" && offerable && inScope && projectId && storedTarget !== "local-native") saveHarnessTarget(projectId, "local-native", harnessId);
  }, [offerable, inScope, projectId, storedTarget, availability?.preferredVenue, harnessId]);

  const effectiveTarget: HarnessExecutionTarget =
    requestedTarget === "local-native" && consent !== null
      ? "local-native"
      : "hosted";

  // ── The derived phase ────────────────────────────────────────────────────
  const { phase, reason } = useMemo((): {
    phase: LocalHarnessPhase;
    reason: string | null;
  } => {
    if (!offerable || !inScope) return { phase: "unavailable", reason: null };
    if (availabilityError !== null) {
      if (
        availabilityError.kind === "unauthenticated" ||
        availabilityError.kind === "forbidden"
      ) {
        return { phase: "needs-signin", reason: availabilityError.message };
      }
      if (availabilityError.kind === "not-found") {
        return {
          phase: "unavailable",
          reason: `Running ${harnessName} on this machine is off on this server.`,
        };
      }
      // A network failure or a 5xx tells us nothing about this machine, so the
      // honest phase is "we do not know yet", not "unavailable".
      return { phase: "loading", reason: availabilityError.message };
    }
    if (loading || availability === null) return { phase: "loading", reason: null };
    // Not yet known is not signed out.
    if (userKey === undefined) return { phase: "loading", reason: null };
    if (userKey === null) {
      return {
        phase: "needs-signin",
        reason:
          `Sign in to authorize ${harnessName} to run on this machine.`,
      };
    }
    if (
      availability.status === "platform-not-supported" ||
      availability.runtimeStatus.state === "unsupported-platform"
    ) {
      return { phase: "unavailable", reason: availability.message };
    }

    const status = runtimeStatus ?? availability.runtimeStatus;
    if (availability.status === "ownership-unprovable") {
      if (!canInstallBeforeOwnershipProof) {
        return { phase: "unavailable", reason: availability.message };
      }
      if (status.state === "ready") {
        return { phase: "loading", reason: null };
      }
    }
    if (status.state === "downloading" || status.state === "verifying") {
      return { phase: "installing", reason: null };
    }
    if (status.state === "failed") {
      return { phase: "failed", reason: status.message ?? null };
    }
    if (status.state === "interrupted") {
      return { phase: "interrupted", reason: status.message ?? null };
    }
    if (authorizing) return { phase: "authorizing", reason: null };

    // ── `ready` means a turn could actually RUN ──────────────────────────
    //
    // A grant alone is not that. It is one of three things a local turn
    // needs, and the other two can be false while it sits in storage
    // perfectly unexpired:
    //
    //   - the runtime can be `absent` (never installed here, or a version
    //     directory removed) or `corrupt` (installed and no longer
    //     verifying). A grant does not install anything;
    //   - the grant can name a pack or a policy this build no longer
    //     expects, after a server update. The server re-derives both and
    //     refuses to run against a difference.
    //
    // Answering `ready` in either case skips the dialog in
    // `ensureLocalHarnessReadyForSend` and sends a turn the server then
    // refuses — the user gets a failed turn instead of the one screen that
    // would have fixed it.
    if (status.state === "corrupt") {
      return {
        phase: "failed",
        reason:
          status.message ??
          `The installed ${harnessName} runtime no longer matches what MCPJam ` +
            "expects. Reinstall it.",
      };
    }
    if (status.state === "revoked") {
      return {
        phase: "failed",
        reason:
          status.message ??
          `MCPJam withdrew this ${harnessName} runtime. Update the Inspector.`,
      };
    }
    if (consent !== null && status.state === "ready") {
      // Not `failed` when stale: nothing went wrong. The terms simply moved,
      // and the way back is the same dialog a first-time user sees.
      if (localHarnessGrantIsCurrent(consent, status, availability)) {
        return { phase: "ready", reason: null };
      }
      return {
        phase: "needs-consent",
        reason:
          "What you authorized is not what this machine would run now. " +
          "Review and allow it again.",
      };
    }
    if (workspace === null && availability.suggestedWorkspace === null) {
      return { phase: "needs-workspace", reason: null };
    }
    return { phase: "needs-consent", reason: null };
  }, [
    harnessName,
    offerable,
    inScope,
    availabilityError,
    loading,
    availability,
    userKey,
    runtimeStatus,
    canInstallBeforeOwnershipProof,
    authorizing,
    consent,
    workspace,
  ]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const select = useCallback(
    (next: HarnessExecutionTarget) => {
      if (!projectId) return;
      saveHarnessTarget(projectId, next, harnessId);
    },
    [projectId, harnessId],
  );

  const refresh = useCallback(() => setRefreshToken((n) => n + 1), []);

  const chooseWorkspace = useCallback(
    async (
      selection: { path: string } | { useSuggested: true },
    ): Promise<
      | { ok: true; workspace: { workspaceGrantId: string; displayRoot: string } }
      | LocalHarnessError
    > => {
      const result = await registerLocalHarnessWorkspace(selection, harnessId);
      if (!result.ok) return result;
      if (currentScope.current !== scopeToken) {
        return {
          ok: false as const,
          kind: "conflict" as const,
          status: null,
          message: "Setup changed while the folder was being registered. Choose the folder again.",
        };
      }
      const registered = {
        workspaceGrantId: result.workspaceGrantId,
        displayRoot: result.displayRoot,
      };
      workspaceRef.current = registered;
      setWorkspace(registered);
      return { ok: true, workspace: registered };
    },
    [harnessId, scopeToken],
  );

  const adoptWorkspace = useCallback(
    (grant: { workspaceGrantId: string; displayRoot: string }) => {
      if (currentScope.current !== scopeToken) return;
      workspaceRef.current = grant;
      setWorkspace(grant);
    },
    [scopeToken],
  );

  const captureApproval = useCallback(
    (capture: {
      expectations: LocalHarnessConsentExpectations;
      scopeKey: string;
    }): LocalHarnessPendingApproval | null => {
      // The REF first (see `workspaceRef`), then this render's state, then the
      // one a stored grant already names.
      //
      // That last fallback is what a RELOAD needs: the dialog shows the
      // folder from the stored consent, but neither the ref nor the state
      // survives a page load — so Allow answered "choose a folder" for the
      // folder it was displaying.
      const chosen =
        workspaceRef.current ??
        workspace ??
        (consent !== null
          ? {
              workspaceGrantId: consent.target.workspaceGrantId,
              displayRoot: consent.workspaceDisplayRoot,
            }
          : null);
      if (!projectId || chosen === null) return null;
      const approval: LocalHarnessPendingApproval = {
        attemptId: `approval_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
        expectations: capture.expectations,
        projectId,
        workspaceGrantId: chosen.workspaceGrantId,
        workspaceDisplayRoot: chosen.displayRoot,
        userKey,
        scopeKey: capture.scopeKey,
        approvedAt: Date.now(),
      };
      pendingApprovalRef.current = approval;
      setPendingApproval(approval);
      return approval;
    },
    [projectId, workspace, consent, userKey],
  );

  const cancelApproval = useCallback(() => {
    // Only the APPROVAL is discarded. A download that is already authorized
    // and running is left to finish into the shared cache — cancelling a
    // transfer is a separate capability this pass does not add — but without an
    // approval it can no longer mint consent or run a turn for this flow.
    pendingApprovalRef.current = null;
    setPendingApproval(null);
  }, []);

  const startInstall = useCallback(async () => {
    const approval = pendingApprovalRef.current;
    if (approval === null) {
      // A ~200 MB download is a thing a human asks for. There is exactly one
      // gesture that asks — **Install & allow** — and it captures an approval
      // first, so an install with none behind it is a caller that found
      // another way in. Refused rather than trusted to be the dialog.
      return {
        ok: false as const,
        kind: "forbidden" as const,
        status: null,
        message:
          "Nothing was approved for this setup, so no download was started.",
      };
    }
    const result = await startLocalHarnessRuntimeInstall({
      harnessId,
      expectedPack: {
        packVersion: approval.expectations.packVersion,
        treeDigest: approval.expectations.treeDigest,
      },
    });
    // A late acknowledgement belongs to the scope that started the install.
    if (currentScope.current !== scopeToken) {
      return {
        ok: false as const,
        kind: "conflict" as const,
        status: null,
        message: "The client changed while the install was starting.",
      };
    }
    if (!result.ok) return result;
    // The acknowledgement names the attempt to observe. Selecting it here,
    // after awaiting, is what keeps a late poll from a previous attempt from
    // overwriting this one.
    observedAttemptRef.current =
      result.kind === "accepted" ? (result.attemptId ?? null) : null;
    setRuntimeStatus(result.status);
    if (result.kind === "ready") setRefreshToken((n) => n + 1);
    setStatusFetchFailed(false);
    return { ok: true as const, kind: result.kind };
  }, [harnessId, scopeToken]);

  const authorize = useCallback(async () => {
    const approval = pendingApprovalRef.current;
    if (approval === null || !projectId) {
      return {
        ok: false as const,
        kind: "forbidden" as const,
        status: null,
        message:
          "Nothing was approved for this authorization, so none was requested.",
      };
    }
    setAuthorizing(true);
    try {
      const result = await mintLocalHarnessConsent({
        harnessId,
        projectId: approval.projectId,
        workspaceGrantId: approval.workspaceGrantId,
        expect: approval.expectations,
      });
      if (!result.ok) return result;

      // ── Re-check BEFORE persisting ───────────────────────────────────────
      //
      // The mint was a network round trip, and everything can have moved: the
      // approval cancelled, the user switched, the project changed, another tab
      // revoked. A grant that arrives into a context that no longer matches is
      // not consent — it is a capability nobody currently authorizes — so it is
      // discarded and THAT grant id alone is revoked. Clearing storage here
      // would be the cancel silently destroying a newer, valid grant.
      const still = pendingApprovalRef.current;
      const contextHolds =
        still !== null &&
        still.attemptId === approval.attemptId &&
        still.projectId === projectId &&
        // An identity that is not KNOWN cannot be the identity that approved.
        // `undefined` is the caller's member query in flight, and treating it
        // as "no objection" persisted a grant without ever proving the member
        // who clicked is still the member signed in. Every other reader here
        // already refuses on it — `phase` answers `loading`, and
        // `resolveSendTarget` answers null — so this was the one place that
        // spent it.
        userKey !== undefined &&
        still.userKey === userKey;
      if (!contextHolds) {
        void revokeLocalHarnessGrantId(result.consent.grantId);
        return {
          ok: false as const,
          kind: "conflict" as const,
          status: null,
          message:
            "Authorization was cancelled while it was being granted, so " +
            "nothing was stored.",
        };
      }

      if (!persistLocalHarnessConsent(projectId, result.consent, harnessId)) {
        // Storage is disabled or full. Failing to persist leaves the grant
        // unusable next render, so this is an authorization FAILURE rather
        // than a ready state that will mysteriously stop working.
        void revokeLocalHarnessGrantId(result.consent.grantId);
        return {
          ok: false as const,
          kind: "malformed" as const,
          status: null,
          message:
            `This browser would not store the authorization, so ${harnessName} ` +
            "cannot run on this machine from here.",
        };
      }
      pendingApprovalRef.current = null;
      setPendingApproval(null);
      return { ok: true as const, consent: result.consent };
    } finally {
      setAuthorizing(false);
    }
  }, [projectId, userKey, harnessId, harnessName]);

  const revoke = useCallback(async () => {
    if (!projectId) return;
    pendingApprovalRef.current = null;
    setPendingApproval(null);
    await revokeLocalHarnessConsent(projectId, harnessId);
  }, [projectId, harnessId]);

  // ── The send snapshot ────────────────────────────────────────────────────
  //
  // Re-derived from storage at call time rather than read off this render's
  // closure. A transport built before Allow, before a sign-out, or before an
  // expiry holds a value that was true then; the send has to know what is true
  // now.
  const sendContext = useRef({ availability, runtimeStatus, availabilityError });
  sendContext.current = { availability, runtimeStatus, availabilityError };
  const resolveSendTarget = useCallback(() => {
    const { availability, runtimeStatus, availabilityError } = sendContext.current;
    if (!offerable || !inScope || !projectId ||
        currentScope.current !== scopeToken || availability === null ||
        availability.preferredVenue === "hosted" ||
        availability.status === "ownership-unprovable") return null;
    if (availabilityError && ["unauthenticated", "forbidden", "not-found"].includes(availabilityError.kind)) return null;
    if (userKey === null || userKey === undefined) return null;
    const fresh = parseStoredLocalHarnessConsent(
      readLocalHarnessConsentSnapshot(projectId, harnessId),
    );
    if (fresh === null) return null;
    // The same staleness rule the phase applies — against the SELECTED
    // runtime, so a grant on the permitted pack still sends while an update
    // installs in the background. A grant naming a pack, a policy or a machine
    // this build would not run is one the server will refuse — and a clear
    // refusal here beats a round trip that fails, because this one leads back
    // to the dialog rather than to a failed turn.
    if (!localHarnessGrantIsCurrent(fresh, runtimeStatus ?? availability.runtimeStatus, availability)) {
      return null;
    }
    return { target: fresh.target, token: fresh.token, ...(fresh.serverAuthorized ? { serverAuthorized: true } : {}) };
  }, [offerable, inScope, projectId, userKey, harnessId, scopeToken]);

  return {
    harnessId,
    harnessName,
    requestedTarget,
    effectiveTarget,
    phase,
    reason,
    availability,
    loading,
    availabilityError,
    runtimeStatus: runtimeStatus ?? availability?.runtimeStatus ?? null,
    statusFetchFailed,
    consent,
    // A grant already names a workspace, so a reload does not have to re-pick
    // one; an explicit choice this session outranks it.
    workspace:
      (workspaceScope.current === scopeToken ? workspace ?? workspaceRef.current : null) ??
      (consent !== null
        ? {
            workspaceGrantId: consent.target.workspaceGrantId,
            displayRoot: consent.workspaceDisplayRoot,
          }
        : null),
    pendingApproval,
    hostedAvailable,
    beginSetup,
    select,
    refresh,
    chooseWorkspace,
    adoptWorkspace,
    captureApproval,
    cancelApproval,
    startInstall,
    authorize,
    revoke,
    resolveSendTarget,
  };
}

export type { LocalHarnessError };

/**
 * Does this host's harness run HERE, for labelling purposes only?
 *
 * A deliberately tiny read: the tools panel needs to say "runs on this
 * machine" instead of "runs in sandbox", and getting that wrong is the one
 * mistake `targets.ts` forbids by name — `local-native` has no host
 * containment boundary, so calling it a sandbox tells the user their files are
 * protected by something that does not exist.
 *
 * It does NOT mount the controller. A second availability fetch and a second
 * install poll, in a panel that only wants a word, is a real cost for no
 * benefit — and the two facts that decide the label (an explicit local target
 * for this project, and a live grant) are both in local storage and both
 * already have subscriptions. Anything more than "the user asked for local and
 * has authorization" is the send path's business, and the send path re-derives
 * it from scratch anyway.
 */
export function useLocalHarnessRunsHere(args: {
  projectId: string | null | undefined;
  harnessId: string | null | undefined;
}): boolean {
  const harnessId = asLocalHarnessClientId(args.harnessId);
  const flagEnabled = useLocalHarnessFlag(harnessId ?? DEFAULT_LOCAL_HARNESS_ID);
  const consentSnapshot = useSyncExternalStore(
    subscribeLocalHarnessConsent,
    () => (harnessId ? readLocalHarnessConsentSnapshot(args.projectId, harnessId) : null),
    () => null,
  );
  const storedTarget = useSyncExternalStore(
    subscribeTarget,
    () => (args.projectId && harnessId ? loadStoredHarnessTarget(args.projectId, harnessId) : null),
    () => null,
  );
  if (HOSTED_MODE || !flagEnabled) return false;
  if (harnessId === null) return false;
  // BOTH facts, and the stored target is one of them.
  //
  // Accepting "anything but hosted" was an over-correction. It was meant for
  // the Inspector with no cloud target, where the controller defaults to local
  // and nobody clicks anything — that machine used to be labelled "runs in
  // sandbox" while the agent ran as the OS user, which is the one label this
  // product must never get wrong. But it also caught the machine that HAS a
  // cloud target and no choice recorded: there the send goes hosted, and this
  // claimed the tools were running on the user's own machine.
  //
  // The controller now records that default (see `saveHarnessTarget` above),
  // so the strict read covers the case this was widened for, without claiming
  // local for a turn that will not be.
  if (storedTarget !== "local-native") return false;
  return parseStoredLocalHarnessConsent(consentSnapshot) !== null;
}
