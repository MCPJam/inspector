import { toolNameRejectionTags } from "@mcpjam/sdk/internal/telemetry";
import { captureToolNameRejection } from "./logger.js";

// Sentry routes only these finite tags to #mcpjam-alerts.
export function reportToolNameRejection(
  error: unknown,
  provider?: string,
  harness?: string,
) {
  try {
    const tags = toolNameRejectionTags(error, provider, harness);
    if (tags) captureToolNameRejection(tags);
  } catch {
    // Diagnostics must never replace the original provider failure.
  }
}
