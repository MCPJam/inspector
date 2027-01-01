import { telemetryOptedOut } from "../../shared/sentry-identity.js";

/** Environment files load after imports. Check again before sending queued work. */
export function serverOptsOutOfTelemetry(): boolean {
  return telemetryOptedOut(
    process.env.DO_NOT_TRACK,
    process.env.MCPJAM_TELEMETRY_DISABLED,
  );
}
