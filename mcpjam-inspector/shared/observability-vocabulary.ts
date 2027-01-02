/**
 * Public, dependency-free observability vocabulary shared across runtimes.
 * The backend mirrors this file under `check:mirrors`; edit both sides and re-pin.
 * This file contains no sensitive information.
 */
export const OBSERVABILITY_FIELDS = [
  "request_id",
  "trace_id",
  "session_id",
  "app_session_id",
  "user_hash",
  "org_id",
  "project_id",
  "route",
  "surface",
  "deployment",
  "environment",
  "release",
  "error_origin",
  "error_slug",
  "mcp_session_id",
] as const;

export type ObservabilityField = (typeof OBSERVABILITY_FIELDS)[number];

export const REQUEST_OUTCOMES = [
  "ok",
  "routine",
  "cancelled",
  "failed",
] as const;
export type RequestOutcome = (typeof REQUEST_OUTCOMES)[number];

export const REQUEST_ROW_EVENT = "http_request";

export const REQUEST_ROW_FIELDS = [
  "route",
  "method",
  "status",
  "outcome",
  "durationMs",
  "hop_backend_ms",
  "hop_mcp_ms",
  "hop_llm_ms",
  "error_origin",
  "error_slug",
  "sampleRate",
] as const;

/** Values used by current request, event, and Sentry emitters. */
export const SURFACES = [
  "preview",
  "share_link",
  "chat_v2",
  "mcpjam_agent",
  "desktop",
  "mcp-worker",
  "preview-router",
  "tunnel-edge",
  "slack-app",
  "discord-app",
  "soundcheck",
  "backstage",
  "backend-http",
] as const;

export const REQUEST_ROW_RULES = {
  // Registered path pattern or `kind:name` for non-HTTP; no method prefix or
  // concrete path.
  route: {
    kind: "pattern",
    regex: "^(?:/[A-Za-z0-9_\\-/:.*{}]*|[a-z][a-z0-9-]*:[A-Za-z0-9_.\\-/:]+)$",
    max: 200,
  },
  method: {
    kind: "enum",
    values: [
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
      "HEAD",
      "OTHER",
    ],
  },
  status: { kind: "number", min: 100, max: 599 },
  outcome: { kind: "enum", values: REQUEST_OUTCOMES },
  durationMs: { kind: "number", min: 0, max: 86400000 },
  hop_backend_ms: { kind: "number", min: 0, max: 86400000 },
  hop_mcp_ms: { kind: "number", min: 0, max: 86400000 },
  hop_llm_ms: { kind: "number", min: 0, max: 86400000 },
  error_origin: {
    kind: "enum",
    values: ["user_server", "user_config", "mcpjam", "ambiguous"],
  },
  error_slug: { kind: "pattern", regex: "^[a-z0-9_.-]{1,64}$" },
  request_id: { kind: "uuid" },
  app_session_id: { kind: "uuid" },
  trace_id: { kind: "pattern", regex: "^[0-9a-f]{32}$" },
  session_id: { kind: "convexId" },
  org_id: { kind: "convexId" },
  project_id: { kind: "convexId" },
  user_hash: { kind: "pattern", regex: "^[0-9a-f]{16}$" },
  surface: { kind: "enum", values: SURFACES },
  deployment: { kind: "pattern", regex: "^[A-Za-z0-9_.:/-]{1,128}$" },
  environment: { kind: "pattern", regex: "^[A-Za-z0-9_.:/-]{1,128}$" },
  release: { kind: "pattern", regex: "^[A-Za-z0-9_.:/-]{1,128}$" },
  mcp_session_id: { kind: "pattern", regex: "^[A-Za-z0-9_.:/-]{1,128}$" },
  sampleRate: { kind: "number", min: 1e-6, max: 1 },
} as const;

export const APP_SESSION_HEADER = "x-mcpjam-app-session";
export const REQUEST_ID_HEADER = "x-request-id";

/** sha256 of the actor id, first 16 lowercase hex characters. */
export async function userHash(actorId: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(actorId),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(0, 16);
}
