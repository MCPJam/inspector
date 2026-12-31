import type {
  NegotiationOutcomeEvent,
  NegotiationOutcomeLogger,
} from "@mcpjam/sdk";
import { rebuildNegotiationFailure } from "@mcpjam/sdk/internal/telemetry";
import { telemetryOptedOut } from "../../shared/sentry-identity.js";
import type { NegotiationSurface } from "../../shared/strict-log.js";
import { getSystemLogger } from "./request-logger.js";

export type { NegotiationSurface };

const negotiationSystemLogger = getSystemLogger("mcp-negotiation");

// A callback can supply an unreadable optional field. Keep the attempt and
// discard its evidence before handing anything to the system logger.
function failureOf(
  event: NegotiationOutcomeEvent,
): NonNullable<NegotiationOutcomeEvent["failure"]> {
  try {
    return rebuildNegotiationFailure(event.failure, event.transport === "http");
  } catch {
    return { cause: "unknown" };
  }
}

function eraOf(event: NegotiationOutcomeEvent) {
  try {
    const era = event.negotiatedEra;
    return era === "legacy" || era === "modern" ? { negotiatedEra: era } : {};
  } catch {
    return {};
  }
}

/**
 * Build a {@link NegotiationOutcomeLogger} bound to a surface. Wire it into
 * `new MCPClientManager(_, { negotiationOutcomeLogger })` at each construction
 * site. Emits one `mcp.connection.negotiated` Axiom event per attempt.
 */
export function negotiationTelemetryLogger(
  surface: NegotiationSurface,
): NegotiationOutcomeLogger {
  return (event) => {
    try {
      // The manager can outlive a change in telemetry settings.
      if (
        telemetryOptedOut(
          process.env.DO_NOT_TRACK,
          process.env.MCPJAM_TELEMETRY_DISABLED,
        )
      )
        return;
      negotiationSystemLogger.event("mcp.connection.negotiated", {
        surface,
        transport: event.transport,
        configuredMode: event.configuredMode,
        outcome: event.outcome,
        ...(event.outcome === "connected" ? eraOf(event) : {}),
        ...(event.outcome === "failed" ? { failure: failureOf(event) } : {}),
      });
    } catch {
      // Telemetry must never disturb connection control flow.
    }
  };
}
