/**
 * "Sign in, then put me back exactly where I was."
 *
 * The generic one. The scenario, billing, CLI, API-key and GitHub flows each
 * have their own stored path with its own precedence rules, and they keep
 * them: they encode more than a location (a checkout intent, a CLI handshake).
 * This one carries no intent at all — just the app route the visitor was
 * looking at when they were sent to WorkOS, which is now the only place the
 * project lives.
 *
 * Without it, signing in from `/p/B/evals/suite/X` returns to `/`, the app
 * resolves whatever project was last persisted, and the link the user
 * followed is gone. That is the same class of bug the canonical URL work
 * exists to end, one round trip later.
 *
 * Three defenses, because a stored redirect target is a real attack surface:
 *   - it must be an app-relative path (never `//evil.example`, never a
 *     `javascript:` URL, never a backslash the browser folds into a slash);
 *   - it is consumed exactly once — read and clear together;
 *   - it expires, so a path stored days ago in a long-lived tab cannot
 *     hijack an unrelated sign-in later.
 */
import { readPromoCampaign, redeemPath } from "./promo-intent";
import { projectTransitionRecovery } from "./auth/project-transition-recovery";
import { normalizeReturnTargetPath, routePaths } from "./app-navigation";
import { isAppRelativeTarget, readProjectPathSegment } from "./project-route";

const APP_SIGN_IN_RETURN_PATH_STORAGE_KEY = "mcpjam_app_signin_return_path_v1";

/**
 * How long a stored return path stays usable. Long enough for a slow SSO
 * round trip (IdP redirect, MFA, a password reset detour), short enough that
 * a tab left open overnight starts clean.
 */
export const APP_SIGN_IN_RETURN_PATH_TTL_MS = 30 * 60 * 1000;

interface StoredReturnPath {
  path: string;
  storedAt: number;
}

const ACCESS_REQUEST_PATHNAME = /^\/access-requests\/[A-Za-z0-9_-]+$/;

/**
 * `/access-requests/<id>`, the page an owner opens from a request email. It is
 * a global special route, not a tab, so tab normalization would drop it.
 */
export function isAccessRequestPathname(pathname: string): boolean {
  return ACCESS_REQUEST_PATHNAME.test(pathname);
}

/** The page plus the email/bell `decision` and `via` params, and nothing else. */
function accessRequestReturnPath(path: string): string | null {
  const url = new URL(path, "https://app.mcpjam.com");
  // The router opens the page with a trailing slash too; return it without.
  const pathname = url.pathname.replace(/\/+$/, "");
  if (!isAccessRequestPathname(pathname)) return null;
  const params = new URLSearchParams();
  const decision = url.searchParams.get("decision");
  if (decision === "approve" || decision === "decline") {
    params.set("decision", decision);
  }
  const via = url.searchParams.get("via");
  if (via === "email" || via === "bell") {
    params.set("via", via);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** `/upgrade` with only its own query; `/upgrade` validates `return` itself. */
function upgradeReturnPath(path: string): string | null {
  const url = new URL(path, "https://app.mcpjam.com");
  if (url.pathname.replace(/\/+$/, "") !== routePaths.upgrade) return null;
  const kept = new URLSearchParams();
  for (const key of ["plan", "interval", "source", "org", "return"]) {
    const value = url.searchParams.get(key);
    if (value !== null) kept.set(key, value);
  }
  const query = kept.toString();
  return query ? `${routePaths.upgrade}?${query}` : routePaths.upgrade;
}

function isStorableReturnPath(path: string): boolean {
  if (!path || !path.startsWith("/")) return false;
  if (!isAppRelativeTarget(path)) return false;
  // The root and a bare query on it are not destinations worth restoring —
  // storing them only risks overriding a more specific flow's return path.
  if (path === routePaths.root || path.startsWith("/?")) return false;
  // Sign-in entry points. Restoring one of these would loop the user back
  // into the flow they just completed.
  const pathname = path.split(/[?#]/)[0];
  if (
    pathname === routePaths.callback ||
    pathname === routePaths.login ||
    pathname.startsWith("/oauth/callback")
  ) {
    return false;
  }
  return true;
}

/**
 * Store the current location as the post-sign-in destination.
 *
 * Call IMMEDIATELY before `signIn()`: WorkOS navigates away, so anything
 * scheduled instead of executed is lost.
 */
export function writeAppSignInReturnPath(
  path: string | null | undefined,
  now: number = Date.now(),
): boolean {
  const trimmed = path?.trim() ?? "";
  if (!isStorableReturnPath(trimmed)) return false;
  projectTransitionRecovery.arm(trimmed);
  if (typeof sessionStorage === "undefined") return false;
  try {
    const payload: StoredReturnPath = { path: trimmed, storedAt: now };
    sessionStorage.setItem(
      APP_SIGN_IN_RETURN_PATH_STORAGE_KEY,
      JSON.stringify(payload),
    );
    return true;
  } catch {
    // Ignore storage failures — the user lands on the default route.
    return false;
  }
}

/** Keep a scoped AuthKit return on `/callback` for membership validation. */
export function queueProjectSignInReturnPath(path: string): boolean {
  if (readProjectPathSegment(path) === null) return false;
  return writeAppSignInReturnPath(path);
}

/** Capture the whole current URL (path + search + hash) before signing in. */
export function captureAppSignInReturnPath(): void {
  if (typeof window === "undefined") return;
  const { pathname, search, hash } = window.location;
  writeAppSignInReturnPath(`${pathname || "/"}${search || ""}${hash || ""}`);
}

export function readAppSignInReturnPath(
  now: number = Date.now(),
): string | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(APP_SIGN_IN_RETURN_PATH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredReturnPath> | null;
    if (!parsed || typeof parsed.path !== "string") return null;
    if (
      typeof parsed.storedAt !== "number" ||
      now - parsed.storedAt > APP_SIGN_IN_RETURN_PATH_TTL_MS ||
      // A clock that moved backwards is not a reason to trust a stale path.
      now < parsed.storedAt - APP_SIGN_IN_RETURN_PATH_TTL_MS
    ) {
      return null;
    }
    if (!isStorableReturnPath(parsed.path)) return null;
    // The card entry is standalone and has no app navigation tab.
    if (parsed.path.split(/[?#]/)[0] === "/redeem") {
      const url = new URL(parsed.path, "https://app.mcpjam.com");
      return redeemPath(
        readPromoCampaign(url.search),
        url.searchParams.get("manual") === "1",
      );
    }
    const accessRequest = accessRequestReturnPath(parsed.path);
    if (accessRequest) return accessRequest;
    const upgrade = upgradeReturnPath(parsed.path);
    if (upgrade) return upgrade;
    // Re-normalized on the way out, not just on the way in: this value has
    // been sitting in storage where anything on the origin could rewrite it.
    const normalized = normalizeReturnTargetPath(parsed.path, routePaths.root);
    return normalized === routePaths.root ? null : normalized;
  } catch {
    return null;
  }
}

export function clearAppSignInReturnPath(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(APP_SIGN_IN_RETURN_PATH_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/** Read and clear in one step. A return path is used at most once. */
export function consumeAppSignInReturnPath(
  now: number = Date.now(),
): string | null {
  const path = readAppSignInReturnPath(now);
  clearAppSignInReturnPath();
  return path;
}
