export const POSTHOG_PROJECT_KEY =
  "phc_dTOPniyUNU2kD8Jx8yHMXSqiZHM8I91uWopTMX6EBE9";

// Startup installs the transport before SDK imports can cache fetch. Keep the
// constants it reads independent of the relay and its SDK error catalog.
export const TELEMETRY_POLICY_HEADER = "x-mcpjam-telemetry-policy";

/** The largest value a `"count"` field keeps; anything above it is dropped. */
export const STRICT_COUNT_MAX = 1_000_000;
