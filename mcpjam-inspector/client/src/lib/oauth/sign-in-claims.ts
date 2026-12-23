import { useSyncExternalStore } from "react";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import {
  clearHostedOAuthPendingState,
  readHostedOAuthPendingMarker,
} from "@/lib/hosted-oauth-callback";
import type { OAuthFlowControl } from "@/lib/oauth/mcp-oauth";
import { markSignInCanceled } from "./canceled-sign-ins";

/**
 * One sign-in at a time per saved server, across every way to start one and
 * across browser tabs sharing the same origin.
 *
 * A second authorization for the same server overwrites the first one's
 * stored `state`, so approving the first browser tab then fails. Whoever
 * starts a sign-in claims the server first, and is refused while someone else
 * holds it. The claim is separate from the connection status: adding an
 * account signs in while the server stays connected.
 */

/** Matches the lifetime of the hosted pending marker. */
const SIGN_IN_TTL_MS = 10 * 60 * 1000;
const SHARED_CLAIMS_STORAGE_KEY = "mcp-active-sign-ins";

/**
 * `connecting`: a connect that may still need no sign-in. `opening`: getting
 * the browser ready. `browser`: waiting for the person. `finishing`: the
 * answer arrived and is being exchanged.
 */
export type SignInPhase = "connecting" | "opening" | "browser" | "finishing";

interface SignInIdentity {
  projectId: string | null;
  serverId?: string | null;
  serverName: string;
}

/** The active project's server when only a name is given. */
interface ServerRef {
  serverName: string;
  projectId?: string | null;
  serverId?: string | null;
}

interface SignInRequest extends ServerRef {
  /** A save: takes over a connect that has not reached its sign-in yet. */
  replacesConnect?: boolean;
  /** The sign-in adds a credential and leaves the server's connection alone. */
  keepsConnection?: boolean;
  /** Runs the same action again. Must claim before its first await. */
  restart: () => void;
  /** The person never answered, or left with the Back button. */
  onAbandoned?: (reason: "expired" | "back") => void;
}

interface Claim extends SignInIdentity {
  claimId: string;
  request: SignInRequest;
  phase: SignInPhase;
  restarted: boolean;
  persisted: boolean;
  dialogOpen?: boolean;
  handle?: SignInClaim;
  /** Clears what the flow stored, unless a newer flow has replaced it. */
  clearStored?: (state?: string) => void;
  state?: string;
  timer?: ReturnType<typeof setTimeout>;
}

interface StoredClaim extends SignInIdentity {
  claimId: string;
  tabId: string;
  phase: Exclude<SignInPhase, "connecting">;
  keepsConnection: boolean;
  state?: string;
  startedAt: number;
  expiresAt: number;
}

interface ForeignSignInDialog {
  claimId: string;
  identity: SignInIdentity;
  restart?: () => void;
}

export interface PendingSignIn {
  phase: SignInPhase;
  keepsConnection: boolean;
  /** Started by Cancel and retry. */
  restarted: boolean;
  /** Started in another browser tab. */
  fromAnotherTab: boolean;
}

export interface SignInClaim {
  /** Pass to every OAuth flow the claim covers. */
  control: OAuthFlowControl;
  isCurrent: () => boolean;
  /** Started by Cancel and retry, so the person already agreed to sign in. */
  restarted: boolean;
  update: (
    change: Partial<Pick<SignInRequest, "restart" | "keepsConnection">>,
  ) => void;
}

function createId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const tabId = createId();
let claims: readonly Claim[] = [];
let expired: readonly (SignInIdentity & { state: string })[] = [];
let foreignDialog: ForeignSignInDialog | null = null;
const pendingForeignRestarts = new Map<string, () => void>();
let readActiveProjectId: () => string | null = () => null;
let restarting = false;
/** Replaced on every change, so memos keyed on it recompute. */
let lookup: typeof getPendingSignIn = (server) => getPendingSignIn(server);
const listeners = new Set<() => void>();

function isStoredPhase(value: unknown): value is StoredClaim["phase"] {
  return value === "opening" || value === "browser" || value === "finishing";
}

function readStoredClaims(now = Date.now()): StoredClaim[] {
  try {
    const raw = localStorage.getItem(SHARED_CLAIMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredClaim =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as StoredClaim).claimId === "string" &&
        typeof (item as StoredClaim).tabId === "string" &&
        typeof (item as StoredClaim).serverName === "string" &&
        ((item as StoredClaim).projectId === null ||
          typeof (item as StoredClaim).projectId === "string") &&
        isStoredPhase((item as StoredClaim).phase) &&
        typeof (item as StoredClaim).expiresAt === "number" &&
        (item as StoredClaim).expiresAt > now,
    );
  } catch {
    return [];
  }
}

function writeStoredClaims(next: readonly StoredClaim[]): void {
  try {
    if (next.length === 0) {
      localStorage.removeItem(SHARED_CLAIMS_STORAGE_KEY);
    } else {
      localStorage.setItem(SHARED_CLAIMS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch (error) {
    console.warn("Could not persist active sign-in claims", error);
  }
}

function upsertStoredClaim(claim: Claim): void {
  if (claim.phase === "connecting") return;
  const now = Date.now();
  const current = readStoredClaims(now);
  const existing = current.find((entry) => entry.claimId === claim.claimId);
  const nextEntry: StoredClaim = {
    claimId: claim.claimId,
    tabId,
    projectId: claim.projectId,
    serverId: claim.serverId ?? null,
    serverName: claim.serverName,
    phase: claim.phase,
    keepsConnection: claim.request.keepsConnection === true,
    ...(claim.state ? { state: claim.state } : {}),
    startedAt: existing?.startedAt ?? now,
    expiresAt: now + SIGN_IN_TTL_MS,
  };
  claim.persisted = true;
  writeStoredClaims([
    ...current.filter((entry) => entry.claimId !== claim.claimId),
    nextEntry,
  ]);
}

function removeStoredClaim(claimId: string): void {
  const current = readStoredClaims();
  const next = current.filter((entry) => entry.claimId !== claimId);
  if (next.length !== current.length) writeStoredClaims(next);
}

function isStoredClaimActive(claimId: string): boolean {
  return readStoredClaims().some((entry) => entry.claimId === claimId);
}

function clearStoredOAuthAttempt(
  serverName: string,
  expectedState?: string,
): void {
  try {
    const issuedState = localStorage.getItem(
      `mcp-oauth-issued-state-${serverName}`,
    );
    if (
      expectedState !== undefined &&
      issuedState &&
      issuedState !== expectedState
    ) {
      return;
    }
    localStorage.removeItem(`mcp-verifier-${serverName}`);
    localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
    localStorage.removeItem(`mcp-oauth-flow-state-${serverName}`);
    if (localStorage.getItem("mcp-oauth-pending") === serverName) {
      localStorage.removeItem("mcp-oauth-pending");
      localStorage.removeItem("mcp-oauth-return-hash");
    }
  } catch (error) {
    console.warn("Could not clear stored OAuth attempt", error);
  }
}

function publish(next = claims): void {
  claims = next;
  lookup = (server) => getPendingSignIn(server);
  for (const listener of listeners) listener();
}

function identify(server: ServerRef): SignInIdentity {
  const projectId = server.projectId ?? readActiveProjectId();
  const resolved = tryResolveProjectServer(server.serverName);
  return {
    projectId,
    serverName: server.serverName,
    serverId:
      server.serverId ??
      (resolved?.projectId === projectId ? resolved.serverId : null),
  };
}

function isSameServer(a: SignInIdentity, b: SignInIdentity): boolean {
  if (a.projectId !== b.projectId) return false;
  // A server being saved for the first time has no id yet.
  return a.serverId && b.serverId
    ? a.serverId === b.serverId
    : a.serverName === b.serverName;
}

function findLocal(server: string | ServerRef): Claim | undefined {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  return claims.find((claim) => isSameServer(claim, identity));
}

function findForeign(identity: SignInIdentity): StoredClaim | undefined {
  return readStoredClaims().find(
    (stored) => stored.tabId !== tabId && isSameServer(stored, identity),
  );
}

function release(claim: Claim): void {
  clearTimeout(claim.timer);
  if (claim.persisted) {
    claim.persisted = false;
    removeStoredClaim(claim.claimId);
  }
  if (claims.includes(claim)) publish(claims.filter((held) => held !== claim));
}

function setPhase(claim: Claim, phase: SignInPhase): void {
  if (!claims.includes(claim)) return;
  claim.phase = phase;
  claim.dialogOpen = phase === "browser";
  upsertStoredClaim(claim);
  publish();
}

/** Drop the claim and everything its browser tab could still complete. */
function cancel(claim: Claim): void {
  release(claim);
  if (claim.state) markSignInCanceled(claim.state);
  if (claim.phase === "connecting") return;
  claim.clearStored?.(claim.state);
  if (readHostedOAuthPendingMarker()?.serverName === claim.serverName)
    clearHostedOAuthPendingState(claim.serverName);
}

/** Drop a sign-in started in another tab so this tab can replace it cleanly. */
function cancelForeign(foreign: StoredClaim): void {
  if (foreignDialog?.claimId === foreign.claimId) foreignDialog = null;
  pendingForeignRestarts.delete(foreign.claimId);
  removeStoredClaim(foreign.claimId);
  if (foreign.state) markSignInCanceled(foreign.state);
  clearStoredOAuthAttempt(foreign.serverName, foreign.state);
  clearHostedOAuthPendingState(foreign.serverName);
  publish();
}

function begin(request: SignInRequest): Claim | undefined {
  const identity = identify(request);
  const held = claims.find((claim) => isSameServer(claim, identity));
  if (held) {
    if (!request.replacesConnect || held.phase !== "connecting")
      return undefined;
    cancel(held);
  }
  const foreign = findForeign(identity);
  if (foreign) {
    pendingForeignRestarts.set(foreign.claimId, request.restart);
    return undefined;
  }
  for (const old of expired)
    if (isSameServer(old, identity)) markSignInCanceled(old.state);
  expired = expired.filter((old) => !isSameServer(old, identity));
  const claim: Claim = {
    ...identity,
    claimId: createId(),
    request: { ...request },
    phase: "connecting",
    restarted: restarting,
    persisted: false,
  };
  publish([...claims, claim]);
  return claim;
}

/** Keep the claim only if a browser is open for someone to answer in. */
function settle(claim: Claim): void {
  if (claim.phase !== "browser") {
    if (claim.phase !== "finishing") release(claim);
    return;
  }
  if (!claims.includes(claim)) return;
  claim.timer = setTimeout(() => {
    release(claim);
    // A late approval still works until a new sign-in replaces it.
    const { projectId, serverId, serverName, state } = claim;
    if (state)
      expired = [...expired, { projectId, serverId, serverName, state }];
    claim.request.onAbandoned?.("expired");
  }, SIGN_IN_TTL_MS);
}

/**
 * Run a sign-in while holding its server. `refused` answers instead, before
 * anything has changed, when that server already has one under way.
 */
export async function withSignIn<T>(
  request: SignInRequest,
  refused: () => T,
  run: (claim: SignInClaim) => Promise<T>,
): Promise<T> {
  const claim = begin(request);
  if (!claim) return refused();
  const isCurrent = () =>
    claims.includes(claim) &&
    (!claim.persisted || isStoredClaimActive(claim.claimId));
  claim.handle = {
    isCurrent,
    restarted: claim.restarted,
    update: (change) => {
      Object.assign(claim.request, change);
      if (isCurrent()) {
        if (claim.persisted) upsertStoredClaim(claim);
        publish();
      }
    },
    control: {
      shouldContinue: isCurrent,
      onStart: (clearStored) => {
        claim.clearStored = clearStored;
        setPhase(claim, "opening");
      },
      onAuthorizationState: (state) => {
        claim.state = state;
        if (claims.includes(claim) && claim.phase !== "connecting")
          upsertStoredClaim(claim);
      },
      onBrowserOpened: () => setPhase(claim, "browser"),
    },
  };
  try {
    return await run(claim.handle);
  } finally {
    settle(claim);
  }
}

/** The sign-in under way for a server, if any. */
export function getPendingSignIn(
  server: string | ServerRef,
): PendingSignIn | undefined {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  const local = claims.find((claim) => isSameServer(claim, identity));
  if (local) {
    return {
      phase: local.phase,
      keepsConnection: local.request.keepsConnection === true,
      restarted: local.restarted,
      fromAnotherTab: false,
    };
  }
  const foreign = findForeign(identity);
  if (!foreign) return undefined;
  return {
    phase: foreign.phase,
    keepsConnection: foreign.keepsConnection,
    restarted: false,
    fromAnotherTab: true,
  };
}

/** Whether clicking this server again should open the sign-in dialog. */
export function canShowSignInDialog(
  pending: PendingSignIn | undefined,
): boolean {
  if (!pending) return false;
  return (
    pending.phase === "browser" ||
    (pending.fromAnotherTab && pending.phase === "opening")
  );
}

/** {@link getPendingSignIn}, re-rendering the caller when any sign-in changes. */
export function usePendingSignIns(): typeof getPendingSignIn {
  return useSyncExternalStore(subscribe, () => lookup);
}

/**
 * Bring back the dialog of the sign-in waiting in the browser (or in another
 * tab). False when the server has none, so the caller can go on to connect.
 */
export function showSignInDialog(
  server: string | ServerRef,
  restart?: () => void,
): boolean {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  const local = claims.find((claim) => isSameServer(claim, identity));
  if (local) {
    if (local.phase !== "browser") return false;
    local.dialogOpen = true;
    publish();
    return true;
  }
  const foreign = findForeign(identity);
  if (
    !foreign ||
    (foreign.phase !== "browser" && foreign.phase !== "opening")
  ) {
    return false;
  }
  const resolvedRestart = restart ?? pendingForeignRestarts.get(foreign.claimId);
  if (!resolvedRestart) return false;
  foreignDialog = {
    claimId: foreign.claimId,
    identity: {
      projectId: foreign.projectId,
      serverId: foreign.serverId,
      serverName: foreign.serverName,
    },
    restart: resolvedRestart,
  };
  publish();
  return true;
}

/** Show only the current project's next browser handoff. */
export function useSignInDialog() {
  usePendingSignIns();
  const activeProjectId = readActiveProjectId();
  const claim = claims.find(
    (item) => item.dialogOpen && item.projectId === activeProjectId,
  );
  if (claim) {
    return {
      serverName: claim.serverName,
      fromAnotherTab: false,
      dismiss: () => {
        if (!claim.dialogOpen) return;
        claim.dialogOpen = false;
        publish();
      },
      retry: () => {
        if (findLocal(claim) === claim) cancelAndRetrySignIn(claim);
      },
    };
  }
  if (foreignDialog && foreignDialog.identity.projectId === activeProjectId) {
    const dialog = foreignDialog;
    const current = readStoredClaims().find(
      (stored) => stored.claimId === dialog.claimId,
    );
    if (!current) return null;
    return {
      serverName: current.serverName,
      fromAnotherTab: true,
      dismiss: () => {
        if (foreignDialog !== dialog) return;
        foreignDialog = null;
        publish();
      },
      retry: () => {
        if (foreignDialog !== dialog) return;
        cancelAndRetrySignIn(dialog.identity, dialog.restart);
      },
    };
  }
  return null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Cancel the sign-in waiting in the browser (or another tab) and start it once more. */
export function cancelAndRetrySignIn(
  server: string | ServerRef,
  restartOverride?: () => void,
): void {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  const local = claims.find((claim) => isSameServer(claim, identity));
  if (local) {
    if (local.phase !== "browser") return;
    cancel(local);
    restarting = true;
    try {
      (restartOverride ?? local.request.restart)();
    } finally {
      restarting = false;
    }
    return;
  }
  const foreign = findForeign(identity);
  if (
    !foreign ||
    (foreign.phase !== "browser" && foreign.phase !== "opening")
  ) {
    return;
  }
  const restart = restartOverride ?? pendingForeignRestarts.get(foreign.claimId);
  cancelForeign(foreign);
  if (!restart) return;
  restarting = true;
  try {
    restart();
  } finally {
    restarting = false;
  }
}

/** The server's connection was taken over, disconnected or removed. */
export function cancelSignIn(
  server: string | ServerRef,
  options?: { keep?: SignInClaim; includeCredentials?: boolean },
): void {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  const claim = claims.find((held) => isSameServer(held, identity));
  if (claim) {
    if (options?.keep && claim.handle === options.keep) return;
    if (claim.request.keepsConnection && !options?.includeCredentials) return;
    cancel(claim);
    return;
  }
  const foreign = findForeign(identity);
  if (!foreign) return;
  if (foreign.keepsConnection && !options?.includeCredentials) return;
  cancelForeign(foreign);
}

/** Look up an active local or cross-tab sign-in by its issued OAuth state. */
export function findPendingSignInByState(
  state: string | null,
): { serverName: string; projectId: string | null; serverId: string | null } | undefined {
  if (!state) return undefined;
  const local = claims.find((held) => held.state === state);
  if (local) {
    return {
      serverName: local.serverName,
      projectId: local.projectId,
      serverId: local.serverId ?? null,
    };
  }
  const stored = readStoredClaims().find((entry) => entry.state === state);
  if (!stored) return undefined;
  return {
    serverName: stored.serverName,
    projectId: stored.projectId,
    serverId: stored.serverId ?? null,
  };
}

/**
 * An answer for `state` arrived. Returns how to release its server. On the web
 * the answer lands in a page that never held the claim, so it is taken here.
 */
export function finishSignIn(
  state: string | null,
  server?: ServerRef & { keepsConnection?: boolean },
): () => void {
  const local = state
    ? claims.find((held) => held.state === state)
    : undefined;
  if (local) {
    clearTimeout(local.timer);
    setPhase(local, "finishing");
    return () => release(local);
  }
  const matchedStored = state
    ? readStoredClaims().find((entry) => entry.state === state)
    : undefined;
  if (matchedStored) {
    if (!server) {
      return () => {
        removeStoredClaim(matchedStored.claimId);
        publish();
      };
    }
    removeStoredClaim(matchedStored.claimId);
  } else if (server) {
    const foreign = findForeign(identify(server));
    if (foreign) removeStoredClaim(foreign.claimId);
  }
  const claim = server
    ? begin({ ...server, restart: () => {} })
    : undefined;
  if (!claim) return () => {};
  clearTimeout(claim.timer);
  setPhase(claim, "finishing");
  return () => release(claim);
}

/** The Back button restored this page, so no browser tab is left to answer. */
export function abandonSignIns(): void {
  for (const claim of claims) {
    if (claim.phase !== "browser") continue;
    release(claim);
    if (claim.state) markSignInCanceled(claim.state);
    claim.request.onAbandoned?.("back");
  }
}

/** Which project a bare server name belongs to. */
export function registerSignInProject(read: () => string | null): void {
  readActiveProjectId = read;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SHARED_CLAIMS_STORAGE_KEY && event.key !== null) return;
    const activeIds = new Set(readStoredClaims().map((item) => item.claimId));
    let changed = false;
    const nextClaims = claims.filter((claim) => {
      if (claim.persisted && !activeIds.has(claim.claimId)) {
        clearTimeout(claim.timer);
        changed = true;
        return false;
      }
      return true;
    });
    if (foreignDialog && !activeIds.has(foreignDialog.claimId)) {
      foreignDialog = null;
      changed = true;
    }
    if (changed) {
      publish(nextClaims);
    } else {
      publish();
    }
  });
}

export function resetSignInsForTests(): void {
  for (const claim of claims) clearTimeout(claim.timer);
  expired = [];
  foreignDialog = null;
  pendingForeignRestarts.clear();
  readActiveProjectId = () => null;
  localStorage.removeItem(SHARED_CLAIMS_STORAGE_KEY);
  publish([]);
}
