import { getRuntimeDoNotTrack } from "../runtime-config";

// The standalone landing renders before PostHog loads. Keep its bootstrap
// independent of the SDK bundle and retain only a fixed, data-free callback.
let state: "waiting" | "ready" | "disabled" | undefined;
let pending: (() => void) | undefined;

export function beginCaniuseCatalogAnalytics(): void {
  state = getRuntimeDoNotTrack() ? "disabled" : "waiting";
}

export function handleCaniuseDegradation(capture: () => void): boolean {
  if (!state) return false; // The Inspector owns its own analytics lifecycle.
  if (getRuntimeDoNotTrack()) return true;
  if (state === "waiting") pending = capture;
  if (state === "ready") capture();
  return true;
}

export function settleCaniuseCatalogAnalytics(permitted: boolean): void {
  if (state !== "waiting") return;
  const capture = pending;
  pending = undefined;
  state = permitted && !getRuntimeDoNotTrack() ? "ready" : "disabled";
  if (state === "ready") capture?.();
}

export function resetCaniuseAnalyticsForTests(): void {
  pending = undefined;
  state = undefined;
}
