import { reportToolNameRejection as report } from "@mcpjam/sdk/internal/telemetry";
import { captureToolNameRejection } from "./logger.js";

// Sentry routes only these finite tags to #mcpjam-alerts.
export function reportToolNameRejection(
  error: unknown,
  provider?: string,
  harness?: string,
) {
  void report(error, provider, harness, (tags) => captureToolNameRejection(tags));
}
