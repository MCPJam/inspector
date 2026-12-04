/**
 * What a web client eval iteration's video (the vendor's own window, recorded
 * by `screen-recording.ts` and joined by `web-turn-video.ts`) says about
 * itself, and how a save survives a backend that does not know that source.
 *
 * A backend whose `videoMeta` validator predates `source: "vendor"` refuses
 * the whole write, so a failed write that carried one goes again without
 * `videoMeta`: the video still lands, only its header line is lost.
 */
import type { EvalTraceVideoMeta } from "@/shared/eval-trace";
import type { ScreenVideo } from "../../utils/harness/real-ui/screen-recording.js";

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

/**
 * True when a write carried a vendor `videoMeta`. Such a write is retried
 * once without it whatever the error: a deployed backend redacts its
 * validator message to "Server Error", so the refusal cannot be told apart
 * by what it says, and a retry that fails again throws its own error.
 */
export function carriesVendorVideoMeta(meta: unknown): boolean {
  return (
    !!meta &&
    typeof meta === "object" &&
    (meta as { source?: unknown }).source === "vendor"
  );
}
