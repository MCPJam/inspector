/**
 * PostHog: the replay profile for each level (maskers and recording
 * options), its `set_config` argument, and `syncSessionRecording`, which
 * starts and stops the recorder.
 */
import {
  scrubCredentialsInText,
  type LocationLike,
} from "../../../../shared/credential-urls";
import {
  MASKED_REPLAY_BLOCKED_TAGS,
  maskReplayAttribute,
  maskReplayText,
} from "../../../../shared/telemetry-privacy";
import {
  currentSessionPrivacy,
  isCredentialBearingPath,
  isErrorCaptureSurface,
  recordingSurface,
  shouldMaskAnalytics,
} from "./level";
import { maskReplayRequest, maskReplayRequestFull } from "./replay-network";
import {
  hasAnalyticsConsent,
  subscribeAnalyticsConsent,
} from "../analytics-consent";

export type PostHogProfile = "full" | "masked";

/**
 * Marks a surface that shows a secret as TEXT: revealed server tokens, the
 * one-time API key reveal, every JSON view and editor, the OAuth and XAA
 * HTTP history. Those surfaces carry the `ph-no-capture` class alongside it
 * so autocapture skips their text, and Sentry Replay blocks the attribute.
 * PostHog replay masks text under it at `full`, and every text node at
 * `masked`.
 */
export const SECRET_SURFACE_ATTRIBUTE = "data-ph-no-capture";

/**
 * Text `full` masks without an annotation: code, monospace and editable text,
 * where tokens, keys, headers and configs are shown. Interface prose stays.
 */
const SECRET_TEXT_SELECTOR = [
  `[${SECRET_SURFACE_ATTRIBUTE}]`,
  "pre",
  "code",
  "textarea",
  ".font-mono",
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

function isSecretText(element: Element | null | undefined): boolean {
  try {
    return !!element?.closest?.(SECRET_TEXT_SELECTOR);
  } catch {
    return true;
  }
}

/**
 * `maskTextFn` at `full`. rrweb calls it for every text node (`*`): secret
 * text (`SECRET_TEXT_SELECTOR`) is masked, and the rest keeps its words minus
 * any credential URL, since a share link on the page is a credential at any
 * level.
 */
export function maskReplayTextFull(text: string, element?: Element): string {
  if (isSecretText(element)) return maskReplayText(text);
  return scrubCredentialsInText(text);
}

/** Media rrweb would otherwise copy into the replay. Blocked at every level. */
export const MASKED_BLOCK_SELECTOR = [...MASKED_REPLAY_BLOCKED_TAGS]
  .map((tag) => (tag === "image" ? "svg image" : tag))
  .join(", ");

/**
 * Replay at `full`, which the backend answers only for organizations without
 * enterprise privacy. The page's words are recorded, minus secret surfaces
 * and credential URLs, so a replay shows where someone got stuck. Inputs,
 * media and text-bearing attributes stay masked as at `masked`; request URLs
 * keep their path, minus credentials.
 */
export const SESSION_RECORDING_OPTIONS = {
  maskAllInputs: true,
  maskInputOptions: { password: true },
  // Every text node goes through `maskTextFn`; see `maskReplayTextFull`.
  maskTextSelector: "*",
  maskTextFn: maskReplayTextFull,
  blockSelector: MASKED_BLOCK_SELECTOR,
  maskAttributeFn: maskReplayAttribute,
  // Explicit at every level: `false` wins over the project's remote network
  // settings, so a dashboard toggle can never widen what is captured.
  recordHeaders: false,
  recordBody: false,
  maskCapturedNetworkRequestFn: maskReplayRequestFull,
  // Keep DOM events as plain JSON so the final relay serializer can inspect
  // stylesheet text that rrweb does not mask. posthog-js still gzips the
  // request body by default.
  compress_events: false,
} as const;

export const MASKED_SESSION_RECORDING_OPTIONS = {
  maskAllInputs: true,
  maskInputOptions: { password: true },
  // `*` masks every text node; rrweb leaves `<style>` text alone.
  maskTextSelector: "*",
  maskTextFn: maskReplayText,
  blockSelector: MASKED_BLOCK_SELECTOR,
  maskAttributeFn: maskReplayAttribute,
  // `false` wins over the project's remote network settings.
  recordHeaders: false,
  recordBody: false,
  captureCanvas: { recordCanvas: false },
  captureJsonLd: false,
  recordCrossOriginIframes: false,
  maskCapturedNetworkRequestFn: maskReplayRequest,
  // See SESSION_RECORDING_OPTIONS.
  compress_events: false,
} as const;

/**
 * Everything posthog-js reads for one profile, as a `set_config` argument.
 * Replay options are read when the recorder starts, so changing profile
 * means stop, `set_config`, start. Autocapture reads its two flags per event.
 */
export function posthogPrivacyConfig(
  profile: PostHogProfile,
): Record<string, unknown> {
  return profile === "masked"
    ? {
        session_recording: MASKED_SESSION_RECORDING_OPTIONS,
        disable_session_recording: true,
        autocapture: false,
        capture_dead_clicks: false,
        rageclick: false,
        capture_exceptions: false,
        disable_surveys: true,
        enable_heatmaps: false,
        capture_performance: false,
        enable_recording_console_log: false,
        mask_all_text: true,
        mask_all_element_attributes: true,
      }
    : {
        session_recording: SESSION_RECORDING_OPTIONS,
        disable_session_recording: true,
        autocapture: true,
        // Dead clicks are reported after a delay, so the observer runs only
        // with consent.
        capture_dead_clicks: hasAnalyticsConsent(),
        rageclick: true,
        capture_exceptions: isErrorCaptureSurface(),
        disable_surveys: false,
        // Heatmaps buffer clicks until a flush, so they collect only with
        // consent.
        enable_heatmaps: hasAnalyticsConsent(),
        // Pinned rather than left to the project setting: console output can
        // carry the same conversation text the replay masks.
        enable_recording_console_log: false,
        mask_all_text: false,
        mask_all_element_attributes: false,
      };
}

/** The posthog-js surface this module drives. Every method may be missing. */
export interface PostHogRecorder {
  startSessionRecording?: () => void;
  stopSessionRecording?: () => void;
  set_config?(config: Record<string, unknown>): void;
}

let posthogProfile: PostHogProfile | null = null;
let posthogRecording = false;
/** The client `syncSessionRecording` last drove, for the navigation guard. */
let lastPostHogClient: PostHogRecorder | null = null;

// A consent change moves heatmaps and dead clicks with it on the full
// profile. Turning heatmaps off drops the clicks they hold.
subscribeAnalyticsConsent(() => {
  if (posthogProfile !== "full") return;
  const consented = hasAnalyticsConsent();
  lastPostHogClient?.set_config?.({
    enable_heatmaps: consented,
    capture_dead_clicks: consented,
  });
});

/** The PostHog client the recorders were last synced with, if any. */
export function lastSyncedPostHogClient(): PostHogRecorder | null {
  return lastPostHogClient;
}

// Stopping the recorder flushes its buffer through `before_send` — after the
// level has already tightened, so those frames would be stamped with the new,
// stricter label. Set only while a tightening stop runs.
let discardingReplayBuffer = false;
// Fresh recording boundary: reject delayed frames from an earlier privacy epoch.
let replayStartedAt: number | null = null;

interface ReplayFrameLike {
  timestamp?: unknown;
}

/** Reject strict captures and delayed frames recorded before the latest restart. */
export function replayFramesToSend(frames: unknown): unknown[] | null {
  if (discardingReplayBuffer || currentSessionPrivacy() !== "full") return null;
  if (!Array.isArray(frames)) return null;
  if (replayStartedAt === null) {
    return frames;
  }
  const startedAt = replayStartedAt;
  const kept = frames.filter((frame: ReplayFrameLike) => {
    const timestamp = frame?.timestamp;
    return typeof timestamp === "number" && timestamp >= startedAt;
  });
  return kept.length > 0 ? kept : null;
}

/**
 * Bring PostHog in line with the level in effect and the current path.
 *
 * Recording is OFF at init on every surface (`options.disable_session_recording`)
 * and only this function starts it, so there is one way in. A profile change
 * stops the recorder FIRST, then reconfigures, then starts again: nothing
 * past the stop records under the old profile, and the restart takes a fresh,
 * fresh snapshot. The caller (`useSessionPrivacy`) runs this in a
 * layout effect, before rrweb sees the DOM the new level is for.
 *
 * `startSessionRecording()` without an override still honours the project's
 * sampling, so starting again after a stop never records a session sampling
 * declined. `pending`, `off` and credential locations
 * (`isCredentialBearingPath`: path, query and fragment) hold the recorder
 * stopped; every surface starts with recording disabled.
 *
 * Never throws — this is a privacy guard on a render path, and posthog-js may
 * be ad-blocked or uninitialized.
 */
export function syncSessionRecording(
  client: PostHogRecorder,
  location: string | LocationLike,
): void {
  if (lastPostHogClient !== client) {
    discardingReplayBuffer = true;
    try {
      lastPostHogClient?.stopSessionRecording?.();
    } finally {
      discardingReplayBuffer = false;
    }
    posthogProfile = null;
    posthogRecording = false;
  }
  lastPostHogClient = client;
  try {
    const privacy = currentSessionPrivacy();
    // Full product capture need not wait for replay or run a recorder.
    const profile: PostHogProfile =
      shouldMaskAnalytics() || privacy === "masked" ? "masked" : "full";
    if (profile !== posthogProfile) {
      if (posthogRecording) {
        discardingReplayBuffer = profile === "masked";
        try {
          client.stopSessionRecording?.();
        } finally {
          discardingReplayBuffer = false;
        }
        posthogRecording = false;
      }
      client.set_config?.(posthogPrivacyConfig(profile));
      posthogProfile = profile;
    }
    const shouldRecord =
      recordingSurface() === "hosted" &&
      privacy === "full" &&
      !shouldMaskAnalytics() &&
      !isCredentialBearingPath(location);
    if (shouldRecord && !posthogRecording) {
      replayStartedAt = Date.now();
      client.startSessionRecording?.();
      posthogRecording = true;
    } else if (!shouldRecord && posthogRecording) {
      client.stopSessionRecording?.();
      posthogRecording = false;
    }
  } catch {
    // A failed guard must not break the render. Recording stays as-is.
  }
}
