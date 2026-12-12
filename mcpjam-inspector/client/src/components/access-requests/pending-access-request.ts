import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Client-side persistence and hashing for the Ask for access flow.
 *
 * Two pieces of storage live here:
 * - `sessionStorage` pending request: saved when a signed-out visitor clicks
 *   "Sign in to ask for access" so the request sends automatically after
 *   sign-in returns and the Convex user row exists.
 * - `localStorage` sent requests: remembers sent requests across reloads for
 *   24h (matching the backend's dedupe window) and detects when the requester
 *   later enters the project after a grant (`after_access_grant: true`).
 */

const PENDING_STORAGE_KEY = "mcpjam_pending_access_request_v1";
const PENDING_TTL_MS = 30 * 60 * 1000;

export const REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;
export const SENT_STORAGE_KEY = "mcpjam-project-access-requests";

export interface PendingAccessRequest {
  projectId: string;
  anonId: string | null;
  savedAt: number;
}

export function detectTelemetryHost(): "prod" | "local" {
  try {
    const host = window.location.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local")
    ) {
      return "local";
    }
    return "prod";
  } catch {
    return "prod";
  }
}

/** Synchronous lowercase hex SHA-256 matching backend `sha256Hex`. */
export function sha256HexClient(value: string): string {
  return bytesToHex(sha256(utf8ToBytes(value)));
}

export function savePendingAccessRequest(
  projectId: string,
  anonId: string | null,
  now: number = Date.now(),
): boolean {
  try {
    const payload: PendingAccessRequest = { projectId, anonId, savedAt: now };
    window.sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function readPendingAccessRequest(
  projectId: string,
  now: number = Date.now(),
): PendingAccessRequest | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.projectId !== "string" ||
      typeof record.savedAt !== "number"
    ) {
      return null;
    }
    if (now - record.savedAt > PENDING_TTL_MS) {
      window.sessionStorage.removeItem(PENDING_STORAGE_KEY);
      return null;
    }
    if (record.projectId !== projectId) return null;
    return {
      projectId: record.projectId,
      anonId: typeof record.anonId === "string" ? record.anonId : null,
      savedAt: record.savedAt,
    };
  } catch {
    return null;
  }
}

export function consumePendingAccessRequest(
  projectId: string,
  now: number = Date.now(),
): PendingAccessRequest | null {
  const pending = readPendingAccessRequest(projectId, now);
  if (!pending) return null;
  try {
    window.sessionStorage.removeItem(PENDING_STORAGE_KEY);
    return pending;
  } catch {
    return pending;
  }
}

export function readSentRequests(
  now: number = Date.now(),
): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(SENT_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && now - value < REQUEST_WINDOW_MS) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberSentRequest(
  key: string,
  now: number = Date.now(),
): number {
  try {
    window.localStorage.setItem(
      SENT_STORAGE_KEY,
      JSON.stringify({ ...readSentRequests(now), [key]: now }),
    );
    return now;
  } catch {
    return now;
  }
}

/**
 * Returns true (and clears the remembered entry) if this browser sent an access
 * request for `projectId` within the request window — used to tag
 * `project_route_resolved` with `after_access_grant: true` once access lands.
 */
export function consumeRememberedSentForProject(
  projectId: string,
  now: number = Date.now(),
): boolean {
  const sent = readSentRequests(now);
  const suffix = `:${projectId}`;
  const matchingKeys = Object.keys(sent).filter((key) => key.endsWith(suffix));
  if (matchingKeys.length === 0) return false;
  for (const key of matchingKeys) {
    delete sent[key];
  }
  try {
    window.localStorage.setItem(SENT_STORAGE_KEY, JSON.stringify(sent));
    return true;
  } catch {
    return true;
  }
}
