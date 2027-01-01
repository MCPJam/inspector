/**
 * Body-size limit for `/api/web/*`: a blanket 1MB (hosted web APIs are JSON,
 * and cloud-skill creates carry only a small inline SKILL.md body well under
 * the cap). Mount once with `app.use("/api/web/*", webBodyLimit())`.
 *
 * Carve-outs: POST to the computer file-upload route carries multipart blobs
 * and applies its own higher bodyLimit at its mount site; POST to the browser
 * profile upload route streams an archive of up to 256 MB and enforces that
 * cap itself (`routes/web/browser-profile-upload.ts`); audio transcription
 * carries larger JSON payloads with base64-encoded audio. The two upload
 * carve-outs are POST-only because each route's own cap is on POST. The two
 * plugin App context updates take one App update up to the model-context
 * policy ceiling, refused with a typed 413 the App's client recovers from.
 * App document admission applies its own 16MB envelope cap after authentication.
 *
 * Skill supporting files (v2) do NOT need a carve-out here: the blob bytes are
 * POSTed by the browser to the backend's upload route, never through
 * `/api/web/*`. Only the small JSON `attach`/`list`/`read` control messages
 * transit this surface, all well under 1MB.
 */
import { bodyLimit } from "hono/body-limit";
import { PLUGIN_FILE_MAX_BYTES, PLUGIN_FILE_MEDIA_TYPE } from "../../shared/plugin-file-transfer.js";
import type { Context, Next } from "hono";
import { MODEL_CONTEXT_POLICY_CEILINGS } from "@mcpjam/sdk/host-config/internal";
import { describePluginError } from "../../shared/plugin-diagnostics.js";

export const DEFAULT_WEB_BODY_LIMIT = 1024 * 1024; // 1MB

// Hosted Playground turns POST the full conversation `messages[]` array,
// including prior MCP tool results. A 1MB cap rejected normal multi-turn tool
// sessions (e.g. travel/API JSON responses), while 5MB matches backend chat
// ingestion (`MAX_CHAT_INGEST_REQUEST_BYTES` in convex/chatIngestion/http.ts)
// and stays within Convex's 5 MiB action argument ceiling.
export const CHAT_V2_WEB_BODY_LIMIT = 5 * 1024 * 1024; // 5MB
export const CHAT_V2_PATH = "/api/web/chat-v2";

// Audio transcription carries base64-encoded audio (~4/3 the raw size), so it
// needs more than the generic 1MB JSON cap. It does NOT need the 25MB this was
// originally set to: that number came from matching the Convex route's own cap
// so we would not accept what the backend only rejects, which bounds redundant
// work rather than bounding SPEND.
//
// Be precise about what a byte cap can and cannot do here, because the obvious
// reading is wrong: it does NOT bound billable audio minutes. Bitrate is the
// caller's choice, so 10MB of base64 is ~16 minutes of 64kbps Opus but only
// ~4 minutes of 16kHz mono WAV. Bounding DURATION would mean decoding it, and
// the `audioDurationSeconds` field the route accepts is caller-supplied and
// unverified. The real spend ceiling is the backend's daily budget
// (`convex/usage/rateLimit.ts`: $0.20/day per guest, $1.00/day per IP hash);
// this is a coarse per-request bound in front of it.
//
// 10MB, sized against 180s payloads — the longest the first-party recorder can
// produce (VOICE_GLOBAL_MAX_SECONDS in client/src/components/chat-v2/
// chat-input.tsx), as base64:
//
//   webm/opus mono @64kbps (what MediaRecorder emits)   ~1.8MB   5x headroom
//   m4a/AAC @128kbps                                    ~3.7MB
//   wav, 16-bit 16kHz mono                              ~7.3MB   fits
//   wav, 16-bit 22.05kHz mono                          ~10.1MB   REJECTED
//   wav, 16-bit 44.1kHz mono                           ~20.2MB   REJECTED
//   wav, 16-bit 44.1kHz stereo                         ~40.4MB   also >25MB
//
// The trade is deliberate: a non-browser caller posting three minutes of WAV
// above 16kHz gets a 413 where 25MB would have taken it. Nothing the product
// itself emits comes close to the cap, and the failure is a clean 413 rather
// than a truncated transcript. Resize from this table, not by taste.
export const AUDIO_WEB_BODY_LIMIT = 10 * 1024 * 1024; // 10MB

/**
 * The update routes for retained and model App context. Their body is one
 * App update (at most the policy ceiling) plus the request envelope, and is
 * read in full before the MCP operation rate limiter parses it.
 */
export const PLUGIN_CONTEXT_UPDATE_PATHS: ReadonlySet<string> = new Set([
  "/api/web/apps/plugin-instances/context",
  "/api/web/apps/plugin-instances/model/context",
]);
export const PLUGIN_CONTEXT_WEB_BODY_LIMIT =
  MODEL_CONTEXT_POLICY_CEILINGS.updateMaxBytes + 64 * 1024;

/** Routes that carry a large body and enforce their own cap on POST. */
const SELF_LIMITED_UPLOAD_PATHS = new Set([
  "/api/web/computers/upload",
  "/api/web/browser-profiles/upload",
]);

export function webBodyLimit() {
  return (c: Context, next: Next) => {
    if (c.req.method === "POST" &&
        c.req.path === "/api/web/apps/mcp-apps/view-admissions") {
      // The route owns its larger HTML envelope limit after the bearer gate.
      return next();
    }
    if (c.req.method === "POST" &&
        c.req.path === "/api/web/apps/plugin-instances/files/write" &&
        c.req.header("content-type") === PLUGIN_FILE_MEDIA_TYPE) {
      return bodyLimit({ maxSize: PLUGIN_FILE_MAX_BYTES })(c, next);
    }
    if (c.req.method === "POST" && SELF_LIMITED_UPLOAD_PATHS.has(c.req.path)) {
      return next();
    }
    if (
      c.req.method === "POST" &&
      PLUGIN_CONTEXT_UPDATE_PATHS.has(c.req.path)
    ) {
      return bodyLimit({
        maxSize: PLUGIN_CONTEXT_WEB_BODY_LIMIT,
        onError: (ctx) =>
          ctx.json(
            {
              code: "PLUGIN_CONTEXT_TOO_LARGE",
              description: describePluginError("PLUGIN_CONTEXT_TOO_LARGE"),
            },
            413,
          ),
      })(c, next);
    }
    if (c.req.method === "POST" && c.req.path === CHAT_V2_PATH) {
      return bodyLimit({
        maxSize: CHAT_V2_WEB_BODY_LIMIT,
        onError: (ctx) =>
          ctx.json(
            {
              code: "request_body_too_large",
              message: "Chat request body exceeds 5MB limit",
              error: "Chat request body exceeds 5MB limit",
              limitBytes: CHAT_V2_WEB_BODY_LIMIT,
              isRetryable: false,
            },
            413,
          ),
      })(c, next);
    }
    if (c.req.path.startsWith("/api/web/audio/")) {
      return bodyLimit({
        maxSize: AUDIO_WEB_BODY_LIMIT,
        onError: (ctx) =>
          ctx.json(
            {
              code: "VALIDATION_ERROR",
              message: "Audio transcription body exceeds 10MB limit",
              error: "Audio transcription body exceeds 10MB limit",
            },
            413
          ),
      })(c, next);
    }
    return bodyLimit({
      maxSize: DEFAULT_WEB_BODY_LIMIT,
      onError: (ctx) =>
        ctx.json(
          {
            code: "VALIDATION_ERROR",
            message: "Request body exceeds 1MB limit",
            error: "Request body exceeds 1MB limit",
          },
          400
        ),
    })(c, next);
  };
}
