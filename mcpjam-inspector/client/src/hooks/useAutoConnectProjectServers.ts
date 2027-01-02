import { serverCheckQueue, loadServerOrder } from "@/lib/server-check-queue";
import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { toast } from "@/lib/toast";
import type { EnsureServersReadyResult } from "@/hooks/use-server-state";
import { useLogger } from "@/hooks/use-logger";
import { useSharedAppState } from "@/state/app-state-context";
import { useServerActions } from "@/state/server-actions-context";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";

/**
 * Module-level memo of "we already kicked off ensureServersReady for this
 * (project, host-scope, server-name)". Lives outside React state on
 * purpose: navigating Servers → Host → Playground re-mounts the hook
 * three times but should only fire one batch per scope. Cleared per-
 * project on entry so switching projects starts fresh.
 *
 * Granularity is per-server within a scope, not per-candidate-set. That
 * matters for two cases the old per-set keying got wrong: (a) the user
 * manually disconnects one of N required servers, which would otherwise
 * produce a fresh (N−1)-element candidate set and re-fire; (b) the
 * "refresh-keeps-failing" guard — once a server has been attempted in
 * this scope (success, failure, or stalled OAuth) we never auto-retry it.
 * Switching hosts counts as a different scope, so the user can recover
 * from a transient failure by switching hosts; otherwise the per-card
 * connect toggle in the Servers tab is the manual retry path, matching
 * the existing scenario behavior.
 */
const attemptedByProject = new Map<string, Set<string>>();

/**
 * The hostScopeKey we most recently saw for each project. Used to detect a
 * scope-change transition (e.g. user switched hosts) so we can clear the
 * project's prior attempts. Without this, returning to a host you've
 * already visited in the same session would skip reconciliation forever —
 * the dedupe would say "already tried this exact (scope, set) combo" even
 * though the user's host switch is a strong signal they want a fresh
 * attempt.
 */
const lastSeenScopeByProject = new Map<string, string>();

/**
 * Scope transitions waiting for the connected-server recycle pass. The first
 * observed scope is startup hydration, not a client switch, so it is recorded
 * above without being added here.
 */
const pendingRecycleScopeByProject = new Map<
  string,
  { scopeKey: string; quiet: boolean }
>();

/**
 * A lead client that a setup flow picked, not the user (the Playground's
 * first-run comparison lineup puts Claude first). Switching to it still
 * reconnects, since every server must handshake as the new client, but
 * without the progress toast: nobody switched anything, so only a failure
 * is worth telling them about.
 */
const quietScopeByProject = new Map<string, string>();

/**
 * The client-switch reconnect batch still running per project, and the toast
 * it reports on. A switch made before it settles takes the toast over, and
 * only the newest batch reports — so rapid switching shows one toast that ends
 * on the latest outcome, never one per switch.
 */
const recycleBatchByProject = new Map<
  string,
  { toastId: string | number | undefined; interrupted: Set<string> }
>();

/**
 * Client-switch reconnects cut off by a scenario chat or account change, as
 * server name to whether the switch was quiet. They run again.
 */
const interruptedByProject = new Map<string, Map<string, boolean>>();

// Tells every mounted surface that a batch left something to retry.
let retryVersion = 0;
const retryListeners = new Set<() => void>();
function subscribeRetry(listener: () => void) {
  retryListeners.add(listener);
  return () => {
    retryListeners.delete(listener);
  };
}
const getRetryVersion = () => retryVersion;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reconnectFailureToastMessage(count: number): string {
  return count === 1
    ? "Failed to reconnect 1 server."
    : `Failed to reconnect ${count} servers.`;
}

function reconnectingToastMessage(count: number): string {
  return count === 1
    ? "Reconnecting 1 server…"
    : `Reconnecting ${count} servers…`;
}

function reconnectSuccessToastMessage(count: number): string {
  return count === 1
    ? "Reconnected 1 server."
    : `Reconnected ${count} servers.`;
}

function reconnectInterruptedToastMessage(count: number): string {
  return count === 1
    ? "Reconnect interrupted for 1 server."
    : `Reconnect interrupted for ${count} servers.`;
}

function buildAttemptKey(hostScopeKey: string, serverNamesKey: string): string {
  return `${hostScopeKey}${serverNamesKey}`;
}

function markAttempted(
  projectId: string,
  hostScopeKey: string,
  serverNamesKey: string,
) {
  let set = attemptedByProject.get(projectId);
  if (!set) {
    set = new Set();
    attemptedByProject.set(projectId, set);
  }
  set.add(buildAttemptKey(hostScopeKey, serverNamesKey));
}

function isAttempted(
  projectId: string,
  hostScopeKey: string,
  serverNamesKey: string,
): boolean {
  return (
    attemptedByProject
      .get(projectId)
      ?.has(buildAttemptKey(hostScopeKey, serverNamesKey)) ?? false
  );
}

/**
 * Reset the auto-connect attempted set for a project. Use sparingly — the
 * point of the set is to NOT auto-retry. Exposed for tests and for any
 * future "Retry all" affordance.
 */
export function resetAutoConnectAttempts(projectId?: string): void {
  // A dropped batch can no longer report, so close its loading toast now.
  // Sonner loading toasts never close on their own.
  if (projectId === undefined) {
    for (const batch of recycleBatchByProject.values()) {
      if (batch.toastId !== undefined) toast.dismiss(batch.toastId);
    }
    attemptedByProject.clear();
    lastSeenScopeByProject.clear();
    pendingRecycleScopeByProject.clear();
    quietScopeByProject.clear();
    recycleBatchByProject.clear();
    interruptedByProject.clear();
  } else {
    const batch = recycleBatchByProject.get(projectId);
    if (batch?.toastId !== undefined) toast.dismiss(batch.toastId);
    attemptedByProject.delete(projectId);
    lastSeenScopeByProject.delete(projectId);
    pendingRecycleScopeByProject.delete(projectId);
    quietScopeByProject.delete(projectId);
    recycleBatchByProject.delete(projectId);
    interruptedByProject.delete(projectId);
  }
}

/**
 * Call right before a setup flow, not the user, makes `hostScopeKey` the
 * project's lead client, so the reconnect that switch triggers stays quiet.
 */
export function markQuietClientSwitch(
  projectId: string,
  hostScopeKey: string,
): void {
  quietScopeByProject.set(projectId, hostScopeKey);
}

interface UseAutoConnectProjectServersResult {
  enabled: boolean;
  /** Last batch result; null until a batch has been attempted. */
  lastResult: EnsureServersReadyResult | null;
}

/**
 * Mount once per surface (Servers tab, host page, Playground) with the
 * names of every server in the project catalog. On first mount with
 * `serverNames` non-empty, fires `ensureServersReady` for every name whose
 * runtime status is not already connected/connecting/oauth-flow. Dedupes
 * across re-mounts and surfaces via a module-level Set keyed by
 * `(projectId, hostScope, serverName)`.
 *
 * Auto-connect is a PERSONAL, per-device preference: disabled entirely when
 * `autoConnectServersEnabled` is false in the preferences store, which the
 * Servers-tab header switch writes. It only touches this browser's runtime
 * pool (Playground + debugger tabs); evals, swarms and user testing connect
 * their own servers in the cloud from their own server groups.
 *
 * Server-set semantics: the caller passes the whole project catalog, not a
 * per-client list — a client's stored `serverIds` is no longer what decides
 * what connects here. A server added to the catalog therefore joins the
 * candidate set on its own and connects without any toggle round-trip.
 *
 * Client-switch recycle: switching the active/lead client (a `hostScopeKey`
 * change) reconnects EVERY currently-connected server so each re-runs the MCP
 * `initialize` handshake under the new client identity. It calls the real
 * reconnect path (`reconnectServer` → backend `/api/mcp/servers/reconnect`,
 * which closes and reopens the transport with the new `clientInfo`) once per
 * scope per server — NOT an in-memory disconnect, which left the backend
 * connection alive and made re-handshakes flaky. Required-but-not-connected
 * servers are additionally auto-connected via the candidate path. Gated on a
 * host being active (`hostScopeKey` non-null). Selection is NOT managed here:
 * the connected set is the active set, mirrored by
 * `ActiveHostServerReconciler`.
 */
export function useAutoConnectProjectServers({
  projectId,
  hostScopeKey,
  serverNames,
  suspendAutoConnect = false,
  catalogLoaded = true,
  serverOrder,
}: {
  projectId: string | null;
  /**
   * Identifies the scope this batch belongs to — typically the previewed
   * host id. Switching to a different host changes this key, so a batch
   * that already failed on one host gets a fresh shot on the next one.
   * Pass `null` when no host is active; the hook still dedupes within
   * that "no host" scope.
   */
  hostScopeKey: string | null;
  /** Every server in the project catalog, by runtime name. */
  serverNames: ReadonlyArray<string>;
  /** True only after the project catalog query has returned, including an empty result. */
  catalogLoaded?: boolean;
  serverOrder?: readonly string[];
  /**
   * Ignore host transitions while a blocking flow, such as first-run
   * onboarding, owns the screen. Those transitions come from hydration and
   * must not interrupt the flow with reconnect work or toasts.
   */
  suspendAutoConnect?: boolean;
}): UseAutoConnectProjectServersResult {
  const enabled = usePreferencesStore((s) => s.autoConnectServersEnabled);
  const sharedAppState = useSharedAppState();
  const { ensureServersReady, reconnectServer } = useServerActions();
  const logger = useLogger("AutoConnectProjectServers");
  const lastResultRef = useRef<EnsureServersReadyResult | null>(null);

  const retrySignal = useSyncExternalStore(subscribeRetry, getRetryVersion);

  const scopeKey = hostScopeKey ?? "-";
  useEffect(() => {
    if (!projectId) return;
    if (!suspendAutoConnect && hostScopeKey != null) serverCheckQueue.setScope(projectId, hostScopeKey);
    if (serverOrder !== undefined || catalogLoaded) {
      const order = serverOrder ?? serverCheckQueue.getOrder(projectId) ??
        loadServerOrder(sharedAppState.activeProjectId) ?? serverNames;
      serverCheckQueue.setOrder(projectId, [...order]);
    }
    if (catalogLoaded) serverCheckQueue.keepServers(projectId, [...serverNames]);
    serverCheckQueue.setAutomaticEnabled(projectId, enabled);
  }, [projectId, enabled, serverNames, sharedAppState.activeProjectId, hostScopeKey, suspendAutoConnect, catalogLoaded, serverOrder]);
  // Stable key for the catalog, so reordering never looks like a change.
  const catalogNamesKey = useMemo(
    () => serverNames.slice().sort().join("\0"),
    [serverNames],
  );
  const catalogNames = useMemo(
    () => (catalogNamesKey ? catalogNamesKey.split("\0") : []),
    [catalogNamesKey],
  );

  // Build the candidate name list. Skip servers that are already connected,
  // currently connecting, or in an OAuth flow — connecting/oauth-flow would
  // be interrupted; connected has nothing to do. This is the "connect the
  // catalog" path; reconnecting the ALREADY-connected set on a client switch
  // is handled separately below.
  const candidateNamesKey = useMemo(() => {
    if (
      !enabled ||
      suspendAutoConnect ||
      !projectId ||
      catalogNames.length === 0
    ) {
      return null;
    }
    const candidates = catalogNames.filter((name) => {
      const status = sharedAppState.servers[name]?.connectionStatus;
      return (
        status !== "connected" &&
        status !== "connecting" &&
        status !== "oauth-flow"
      );
    });
    if (candidates.length === 0) return null;
    // Stable key: sorted and joined with NUL so reordering doesn't trigger a
    // fresh batch.
    return candidates.sort().join("\0");
  }, [
    enabled,
    suspendAutoConnect,
    projectId,
    catalogNames,
    sharedAppState.servers,
  ]);

  // Detect a scope transition (user switched the active/lead client) and
  // clear the prior attempt log so revisiting a previously-tried host
  // re-fires reconciliation. Without this, the dedupe set would say
  // "already tried (Claude, [E,b,l])" and skip the second visit forever,
  // even though leaving and coming back is a clear user-intent signal to
  // try again. Sitting on the same host doesn't trigger this — only the
  // actual scope change does. Gated on a host being active (hostScopeKey
  // non-null), not on the required set, so recycling fires even for hosts
  // that declare no required servers.
  useEffect(() => {
    if (!projectId || hostScopeKey == null) return;
    const previousScopeKey = lastSeenScopeByProject.get(projectId);
    if (previousScopeKey === scopeKey) return;

    attemptedByProject.delete(projectId);
    lastSeenScopeByProject.set(projectId, scopeKey);
    const quiet = quietScopeByProject.get(projectId) === scopeKey;
    quietScopeByProject.delete(projectId);
    if (previousScopeKey === undefined || suspendAutoConnect) {
      pendingRecycleScopeByProject.delete(projectId);
      return;
    }
    pendingRecycleScopeByProject.set(projectId, { scopeKey, quiet });
  }, [projectId, scopeKey, hostScopeKey, suspendAutoConnect]);

  // Reconnect-on-client-switch: fires at most once per (project, scopeKey).
  // On switching the active/lead client, every currently-connected server must
  // re-run the MCP `initialize` handshake as the new client. We hit the real
  // reconnect path (`reconnectServer` → backend closes + reopens the transport
  // with the new clientInfo) rather than an in-memory disconnect, which left
  // the backend connection alive and made the re-handshake flaky. We snapshot
  // the connected set at scope entry; servers connected later in the same scope
  // already used the current client, so they're left alone. The module-level
  // scope dedupe makes this fire exactly once even though the hook mounts on
  // several surfaces. The same pass retries interrupted reconnects on the
  // client selected by then; ordinary failures are not retried.
  useEffect(() => {
    if (!projectId) return;
    if (!enabled) {
      interruptedByProject.delete(projectId);
      return;
    }
    if (hostScopeKey == null) return;
    // A server disconnected or removed since its interruption stays that way.
    const interrupted = interruptedByProject.get(projectId);
    for (const name of interrupted?.keys() ?? []) {
      if (
        sharedAppState.servers[name]?.connectionStatus === "disconnected" ||
        (catalogLoaded && !catalogNames.includes(name))
      ) {
        interrupted?.delete(name);
      }
    }
    if (suspendAutoConnect) {
      pendingRecycleScopeByProject.delete(projectId);
      return;
    }
    let pending = pendingRecycleScopeByProject.get(projectId);
    if (pending?.scopeKey !== scopeKey) pending = undefined;
    if (pending) {
      pendingRecycleScopeByProject.delete(projectId);
      if (isAttempted(projectId, scopeKey, "recycle")) pending = undefined;
      else markAttempted(projectId, scopeKey, "recycle");
    }
    const running = recycleBatchByProject.get(projectId);
    // A new switch takes over a running batch. A retry waits for it to report.
    if (!pending && running) return;
    const targets = Object.entries(sharedAppState.servers)
      .filter(
        ([name, server]) =>
          server.connectionStatus === "connected" &&
          (pending !== undefined || interrupted?.has(name)),
      )
      .map(([name]) => name);
    if (targets.length === 0) return;
    const quiet =
      pending?.quiet ?? targets.every((name) => interrupted?.get(name));
    for (const name of targets) interrupted?.delete(name);

    // Surface the client-switch recycle as one progress toast so the dev can
    // see it happening: a "Reconnecting…" spinner flips in place to
    // "Reconnected" (or a failure message) once the batch settles. Reusing the
    // same toast id keeps the loading → result transition on a single toast
    // instead of stacking a second one.
    // A quiet switch shows nothing unless it fails. One that lands while a
    // visible batch is still running takes that toast over as usual, so the
    // spinner the user is watching still ends on an outcome.
    const loadingMessage = reconnectingToastMessage(targets.length);
    const batch = {
      toastId:
        running?.toastId !== undefined
          ? toast.loading(loadingMessage, { id: running.toastId })
          : quiet
            ? undefined
            : toast.loading(loadingMessage),
      interrupted: new Set<string>(),
    };
    const toastId = batch.toastId;
    recycleBatchByProject.set(projectId, batch);

    serverCheckQueue.markAutomatic(projectId, targets, (name) => {
      batch.interrupted.add(name);
      const names = interruptedByProject.get(projectId) ?? new Map();
      names.set(name, toastId === undefined);
      interruptedByProject.set(projectId, names);
    });
    void Promise.allSettled(
      targets.map(async (name) => {
        await reconnectServer(name);
        return name;
      }),
    ).then((results) => {
      // Superseded by a later switch: that batch owns the toast and reports.
      if (recycleBatchByProject.get(projectId) !== batch) return;
      recycleBatchByProject.delete(projectId);
      if (interruptedByProject.get(projectId)?.size) {
        retryVersion += 1;
        for (const listener of retryListeners) listener();
      }
      // An interrupted reconnect may resolve or reject. It is neither a
      // success nor a failure.
      const failures = results.flatMap((result, index) => {
        const serverName = targets[index];
        if (result.status === "fulfilled") return [];
        if (batch.interrupted.has(serverName)) return [];
        return [{ serverName, error: getErrorMessage(result.reason) }];
      });

      if (failures.length === 0) {
        if (toastId === undefined) return;
        const stopped = batch.interrupted.size;
        if (stopped > 0) {
          toast.info(reconnectInterruptedToastMessage(stopped), {
            id: toastId,
          });
          return;
        }
        toast.success(reconnectSuccessToastMessage(targets.length), {
          id: toastId,
        });
        return;
      }

      for (const failure of failures) {
        logger.error("Failed to reconnect server after client switch", failure);
      }
      toast.error(reconnectFailureToastMessage(failures.length), {
        id: toastId,
      });
    });
    // A switch is consumed once, so later changes only drive retries.
  }, [
    enabled,
    projectId,
    scopeKey,
    hostScopeKey,
    reconnectServer,
    logger,
    suspendAutoConnect,
    sharedAppState.servers,
    catalogLoaded,
    catalogNames,
    retrySignal,
  ]);

  // Connect-required: fires when the candidate set (required-but-not-yet-
  // connected) changes. Dedupe is per-server-within-scope, not per
  // candidate-set: once we've attempted `bart` in this scope we never
  // re-attempt it, even if the user toggles it off and back into the
  // candidate set. Without that, user-initiated disconnect of a host-
  // required server would immediately be undone by the next reconcile —
  // wrong behavior for a dev/inspector tool where disconnecting is often
  // intentional (e.g. reproducing a client-side fallback path).
  //
  // Switching hosts clears the project's attempted set (see scope-
  // transition effect above), so re-entering this host gives every
  // required server a fresh attempt.
  useEffect(() => {
    if (!enabled || !projectId || !candidateNamesKey) return;
    const allNames = candidateNamesKey.split("\0");
    const fresh = allNames.filter(
      (name) => !isAttempted(projectId, scopeKey, `srv:${name}`),
    );
    if (fresh.length === 0) return;
    for (const name of fresh) {
      markAttempted(projectId, scopeKey, `srv:${name}`);
    }

    // A scenario can take over the API context mid-batch. The old job
    // must stop, but it has not used up this server's automatic attempt.
    const attempts = attemptedByProject.get(projectId);
    serverCheckQueue.markAutomatic(projectId, fresh, (name) => {
      attempts?.delete(buildAttemptKey(scopeKey, `srv:${name}`));
    });
    let cancelled = false;
    ensureServersReady(fresh, { automatic: true }).then(
      (result) => {
        if (cancelled) return;
        lastResultRef.current = result;
      },
      // Swallow rejections — `markAttempted` already ran, so a thrown error
      // is treated identically to a "failed" outcome: the dot stays red,
      // the user clicks to retry. Suppressing here also keeps the
      // "refresh-keeps-failing" guard from generating noisy unhandled
      // rejections in dev/test.
      () => {
        // intentionally empty
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, projectId, scopeKey, candidateNamesKey, ensureServersReady]);

  return { enabled, lastResult: lastResultRef.current };
}
