/**
 * What a web client eval iteration's video (the vendor's own window, recorded
 * by `screen-recording.ts` and joined by `web-turn-video.ts`) says about
 * itself, and how a save survives a backend that does not know that source.
 *
 * A backend whose `videoMeta` validator predates `source: "vendor"` refuses
 * the whole write, so a write it refused goes again without `videoMeta`: the
 * video still lands, only its header line is lost. Any other failure keeps
 * the meta, and later writes leave it off for a while after a refusal rather
 * than pay that refusal on every iteration.
 */
import type { EvalTraceVideoMeta } from "@/shared/eval-trace";
import type { ScreenVideo } from "../../utils/harness/real-ui/screen-recording.js";

const VIDEO_META_RETRY_MS = 10 * 60_000;
let vendorVideoMetaRefusedUntil = 0;

/**
 * Convex names the argument it refused: `Path: .videoMeta.source` for a
 * source it doesn't know, `extra field \`videoMeta\`` where it takes no meta.
 * A production deployment keeps that line after its "Server Error" prefix,
 * while a crash or a dropped connection names no field.
 */
const VIDEO_META_REFUSAL = /Path: \.videoMeta\b|extra field `?videoMeta\b/;

/**
 * The recorder's own numbers. No `fps`: the screencast keeps frames as the
 * page paints them and encodes at a variable rate, so there is none to report.
 */
export function vendorVideoMeta(video: ScreenVideo): EvalTraceVideoMeta {
  return {
    source: "vendor",
    durationMs: video.durationMs,
    distinctFrames: video.frames,
    truncated: video.truncated,
  };
}

function carriesVendorVideoMeta(meta: unknown): boolean {
  return (
    !!meta &&
    typeof meta === "object" &&
    "source" in meta &&
    meta.source === "vendor"
  );
}

/**
 * Whether a write that carried a vendor meta failed because the backend's
 * validator refused it; if so, later writes leave the meta off for a while.
 */
export function refusedVendorVideoMeta(meta: unknown, error: unknown): boolean {
  if (!carriesVendorVideoMeta(meta)) return false;
  const message = error instanceof Error ? error.message : String(error);
  if (!VIDEO_META_REFUSAL.test(message)) return false;
  vendorVideoMetaRefusedUntil = Date.now() + VIDEO_META_RETRY_MS;
  return true;
}

/** True while a vendor meta is left off writes, after a backend refused one. */
export function withholdsVendorVideoMeta(meta: unknown): boolean {
  return carriesVendorVideoMeta(meta) && Date.now() < vendorVideoMetaRefusedUntil;
}
