import { useSyncExternalStore } from "react";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import {
  clearHostedOAuthPendingState,
  readHostedOAuthPendingMarker,
} from "@/lib/hosted-oauth-callback";
import type { OAuthFlowControl } from "@/lib/oauth/mcp-oauth";
import { markSignInCanceled } from "./canceled-sign-ins";

/**
 * One sign-in at a time per saved server, across every way to start one.
 *
 * A second authorization for the same server overwrites the first one's
 * stored `state`, so approving the first browser tab then fails. Whoever
 * starts a sign-in claims the server first, and is refused while someone else
 * holds it. The claim is separate from the connection status: adding an
 * account signs in while the server stays connected.
 */

/** Matches the lifetime of the hosted pending marker. */
const SIGN_IN_TTL_MS = 10 * 60 * 1000;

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
  request: SignInRequest;
  phase: SignInPhase;
  restarted: boolean;
  dialogOpen?: boolean;
  handle?: SignInClaim;
  /** Clears what the flow stored, unless a newer flow has replaced it. */
  clearStored?: (state?: string) => void;
  state?: string;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PendingSignIn {
  phase: SignInPhase;
  keepsConnection: boolean;
  /** Started by Cancel and retry. */
  restarted: boolean;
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

let claims: readonly Claim[] = [];
let expired: readonly (SignInIdentity & { state: string })[] = [];
let readActiveProjectId: () => string | null = () => null;
let restarting = false;
/** Replaced on every change, so memos keyed on it recompute. */
let lookup: typeof getPendingSignIn = (server) => getPendingSignIn(server);
const listeners = new Set<() => void>();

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

function find(server: string | ServerRef): Claim | undefined {
  const identity = identify(
    typeof server === "string" ? { serverName: server } : server,
  );
  return claims.find((claim) => isSameServer(claim, identity));
}

function release(claim: Claim): void {
  clearTimeout(claim.timer);
  if (claims.includes(claim)) publish(claims.filter((held) => held !== claim));
}

function setPhase(claim: Claim, phase: SignInPhase): void {
  if (!claims.includes(claim)) return;
  claim.phase = phase;
  claim.dialogOpen = phase === "browser";
  publish();
}

/** Drop the claim and everything its browser tab could still complete. */
function cancel(claim: Claim): void {
  release(claim);
  if (claim.state) markSignInCanceled(claim.state);
  if (claim.phase === "connecting") return;
  claim.clearStored?.(claim.state);
  if (readHostedOAuthPendingMarker()?.serverName === claim.serverName)
    clearHostedOAuthPendingState();
}

function begin(request: SignInRequest): Claim | undefined {
  const identity = identify(request);
  const held = claims.find((claim) => isSameServer(claim, identity));
  if (held) {
    if (!request.replacesConnect || held.phase !== "connecting")
      return undefined;
    cancel(held);
  }
  for (const old of expired)
    if (isSameServer(old, identity)) markSignInCanceled(old.state);
  expired = expired.filter((old) => !isSameServer(old, identity));
  const claim: Claim = {
    ...identity,
    request: { ...request },
    phase: "connecting",
    restarted: restarting,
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
  const isCurrent = () => claims.includes(claim);
  claim.handle = {
    isCurrent,
    restarted: claim.restarted,
    update: (change) => {
      Object.assign(claim.request, change);
      if (isCurrent()) publish();
    },
    control: {
      shouldContinue: isCurrent,
      onStart: (clearStored) => {
        claim.clearStored = clearStored;
        setPhase(claim, "opening");
      },
      onAuthorizationState: (state) => {
        claim.state = state;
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
  const claim = find(server);
  return (
    claim && {
      phase: claim.phase,
      keepsConnection: claim.request.keepsConnection === true,
      restarted: claim.restarted,
    }
  );
}

/** {@link getPendingSignIn}, re-rendering the caller when any sign-in changes. */
export function usePendingSignIns(): typeof getPendingSignIn {
  return useSyncExternalStore(subscribe, () => lookup);
}

/**
 * Bring back the dialog of the sign-in waiting in the browser. False when the
 * server has none, so the caller can go on to connect.
 */
export function showSignInDialog(server: string | ServerRef): boolean {
  const claim = find(server);
  if (claim?.phase !== "browser") return false;
  claim.dialogOpen = true;
  publish();
  return true;
}

/** Show only the current project's next browser handoff. */
export function useSignInDialog() {
  usePendingSignIns();
  const claim = claims.find(
    (item) => item.dialogOpen && item.projectId === readActiveProjectId(),
  );
  if (!claim) return null;
  return {
    serverName: claim.serverName,
    dismiss: () => {
      if (!claim.dialogOpen) return;
      claim.dialogOpen = false;
      publish();
    },
    retry: () => {
      if (find(claim) === claim) cancelAndRetrySignIn(claim);
    },
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Cancel the sign-in waiting in the browser and start it once more. */
export function cancelAndRetrySignIn(server: string | ServerRef): void {
  const claim = find(server);
  if (claim?.phase !== "browser") return;
  cancel(claim);
  restarting = true;
  try {
    claim.request.restart();
  } finally {
    restarting = false;
  }
}

/** The server's connection was taken over, disconnected or removed. */
export function cancelSignIn(
  server: string | ServerRef,
  options?: { keep?: SignInClaim; includeCredentials?: boolean },
): void {
  const claim = find(server);
  if (!claim) return;
  if (options?.keep && claim.handle === options.keep) return;
  if (claim.request.keepsConnection && !options?.includeCredentials) return;
  cancel(claim);
}

/**
 * An answer for `state` arrived. Returns how to release its server. On the web
 * the answer lands in a page that never held the claim, so it is taken here.
 */
export function finishSignIn(
  state: string | null,
  server?: ServerRef & { keepsConnection?: boolean },
): () => void {
  const claim =
    (state ? claims.find((held) => held.state === state) : undefined) ??
    (server && begin({ ...server, restart: () => {} }));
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

export function resetSignInsForTests(): void {
  for (const claim of claims) clearTimeout(claim.timer);
  expired = [];
  readActiveProjectId = () => null;
  publish([]);
}
