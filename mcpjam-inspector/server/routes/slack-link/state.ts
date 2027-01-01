/**
 * Signed-state and CSRF helpers for the Slack account-link bridge.
 *
 * Generalized from `cli-auth/state.ts`: the same HMAC-signed, short-lived
 * envelope, but carrying a link-session id instead of a loopback redirect.
 *
 * There are TWO distinct secrets-shaped things here and conflating them is the
 * bug this module exists to prevent:
 *
 *   - The SIGNED STATE the bot puts in the URL it posts to Slack. It only
 *     needs integrity (nobody may swap in another session id), so it is an
 *     HMAC over `{linkSessionId, exp}`. It is NOT a secret: anyone in the
 *     Slack conversation can read it, which is exactly why the flow demands
 *     an identity proof rather than treating URL possession as authorization.
 *
 *   - The per-leg OAUTH STATES, one for Slack and one for WorkOS. These ARE
 *     secrets, held only in the browser's redirect chain, and only their
 *     SHA-256 hashes are persisted — so a database read cannot forge a
 *     callback. They must differ from each other: a single shared value would
 *     let a state observed on the first leg be replayed into the second,
 *     collapsing two independent CSRF defences into one.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readSignedState, signState } from "../../utils/signed-state.js";

/**
 * Ten minutes. The URL is posted into a Slack conversation where it persists
 * indefinitely, so the window in which it is worth anything must be small.
 */
export const SLACK_LINK_STATE_TTL_MS = 10 * 60 * 1000;

export interface SlackLinkStatePayload {
  /** The pending link session this URL belongs to. */
  linkSessionId: string;
  /** Expiry, milliseconds since epoch. */
  exp: number;
}

export function signSlackLinkState(
  payload: SlackLinkStatePayload,
  secret: string
): string {
  return signState(payload, secret);
}

export function verifySlackLinkState(
  token: string,
  secret: string,
  now: number = Date.now()
): SlackLinkStatePayload | null {
  const record = readSignedState(token, secret);
  if (
    !record ||
    typeof record.linkSessionId !== "string" ||
    record.linkSessionId.length === 0 ||
    typeof record.exp !== "number"
  ) {
    return null;
  }
  if (record.exp <= now) return null;

  return { linkSessionId: record.linkSessionId, exp: record.exp };
}

/** SHA-256 hex. Only hashes of the per-leg OAuth states are ever persisted. */
export function hashOauthState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

/**
 * Compare a presented OAuth state against its stored hash in constant time.
 * A plain `===` on the hashes leaks the divergence position through timing,
 * which is a (weak, but free to avoid) oracle for forging a callback.
 */
export function oauthStateMatches(
  presented: string,
  storedHash: string
): boolean {
  const left = Buffer.from(hashOauthState(presented), "utf8");
  const right = Buffer.from(storedHash, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** 256 bits of entropy, URL-safe. Used for states, nonces, and session ids. */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
