/** Total run defaults are independent of the shorter per-check request limits. */
export const DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS = 300;
export const MAX_CONFORMANCE_RUN_TIMEOUT_SECONDS = 300;

/** Keep single-request suites below the hosted proxy's 100-second limit. */
export const HOSTED_SUITE_DEADLINE_MS = 85_000;
