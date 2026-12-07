/**
 * How large a replay video this install can store. `storeReplayVideo`
 * (`mcp-app-widget-capture.ts`) picks the path the same way: with MCPJam's
 * service credential the bytes go to a destination the backend issues for
 * replays; a local install without one sends them through the upload route.
 * Kept apart from that module so a recorder can size its file without
 * loading the upload code.
 */
import { hasServiceCredential } from "../services/service-credential.js";

/** The backend's own ceiling on an attached replay. Keep the two in step. */
export const MAX_REPLAY_VIDEO_BYTES = 64 * 1024 * 1024;

/**
 * The most the upload route takes: the backend's `MAX_BLOB_UPLOAD_BYTES`, a
 * MiB under Convex's 20 MiB request limit. Keep the two in step.
 */
export const MAX_UPLOAD_ROUTE_BYTES = 19 * 1024 * 1024;

export function replayVideoUploadLimit(): number {
  return hasServiceCredential() ? MAX_REPLAY_VIDEO_BYTES : MAX_UPLOAD_ROUTE_BYTES;
}
