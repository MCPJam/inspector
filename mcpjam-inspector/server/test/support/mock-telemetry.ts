import { afterEach, beforeEach, vi } from "vitest";

/**
 * For tests that replace the telemetry sinks. Keep the real SDK and other
 * suites opted out by default, even when a positive control fails.
 */
export function enableMockTelemetry() {
  beforeEach(() => {
    vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
    vi.stubEnv("DO_NOT_TRACK", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
}
