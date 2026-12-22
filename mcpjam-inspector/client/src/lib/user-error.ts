/**
 * Shared user-facing error normalization for the Inspector client.
 *
 * Maps raw browser network errors to plain MCPJam copy and strips Convex /
 * backend transport wrappers (`[CONVEX ...]`, `[Request ID: ...]`,
 * `Called by client`, stack frames) so raw runtime artifacts never reach users.
 */

export const NETWORK_UNREACHABLE_MESSAGE =
  "Couldn't reach MCPJam. Check your connection and try again.";

const RAW_NETWORK_FAILURE =
  /^(?:TypeError:\s*)?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|fetch failed)$/i;

const CONVEX_PREFIX = /^(?:\[CONVEX [A-Z]+\([^)]*\)\]\s*)+/;
const REQUEST_ID_PREFIX = /^\[Request ID:\s*[0-9a-f]+\]\s*/i;
const SERVER_ERROR_PREFIX = /^(?:Server Error|Uncaught Error:)\s*/i;
const CALLED_BY_CLIENT_SUFFIX = /(?:\s*\n|\s*[—–-]\s*|\s+)Called by client\.?$/i;

function extractRawMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    return typeof error.message === "string" ? error.message : "";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return "";
}

export function isNetworkFetchError(error: unknown): boolean {
  const raw = extractRawMessage(error).trim();
  return RAW_NETWORK_FAILURE.test(raw);
}

/**
 * Strip Convex transport wrappers and map raw browser fetch errors on a string
 * that is about to be shown to a user. Returns `""` if nothing meaningful
 * remains so callers can fall back to their own action-specific sentence.
 */
export function sanitizeUserErrorText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (RAW_NETWORK_FAILURE.test(trimmed)) return NETWORK_UNREACHABLE_MESSAGE;

  let cleaned = trimmed
    .replace(CONVEX_PREFIX, "")
    .replace(REQUEST_ID_PREFIX, "")
    .replace(SERVER_ERROR_PREFIX, "")
    .trim();

  const lines: string[] = [];
  for (const line of cleaned.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (/^at\s/.test(t)) break;
    if (/^Called by client\.?$/i.test(t)) break;
    lines.push(t.replace(CALLED_BY_CLIENT_SUFFIX, "").trim());
  }

  cleaned = lines.filter(Boolean).join(" ").trim();
  if (!cleaned || /^Called by client\.?$/i.test(cleaned)) return "";
  if (RAW_NETWORK_FAILURE.test(cleaned)) return NETWORK_UNREACHABLE_MESSAGE;
  return cleaned;
}

/**
 * Produce a safe, user-facing sentence from any thrown value.
 * Falls back to `fallback` when the error carries no user-readable text.
 */
export function formatUserError(error: unknown, fallback: string): string {
  const raw = extractRawMessage(error);
  const cleaned = sanitizeUserErrorText(raw);
  return cleaned || fallback;
}
