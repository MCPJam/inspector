import type { RunConformanceConfig } from "./conformance-run.js";
import type { ConformanceReport } from "./conformance-reporting.js";
import type { ConformanceSuiteKind } from "./conformance-run-types.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
} from "./conformance-authorization.js";
import {
  loginRequiredDetails,
  type ConformanceCredentialSource,
} from "./conformance-login.js";
import { withEphemeralClient } from "./operations.js";
import { withAbortSignalFetch } from "./abort-signal.js";
import { http1Fetch } from "./http1-fetch.js";
import {
  isKnownProtocolVersion,
  type McpProtocolVersion,
} from "./mcp-client-manager/mcp-protocol-version.js";

export function serverConfigFetch(
  server: RunConformanceConfig["server"]
): typeof fetch | undefined {
  return (
    server.fetchFn ?? ("baseFetch" in server ? server.baseFetch : undefined)
  );
}

export function requestedRunProtocolVersion(
  config: RunConformanceConfig
): McpProtocolVersion | undefined {
  return (
    config.protocolVersion ??
    ("mcpProtocolVersion" in config.server
      ? config.server.mcpProtocolVersion
      : undefined)
  );
}

/** Resolve Auto once before independent suites can negotiate different versions. */
export async function resolveRunProtocolVersion(
  config: RunConformanceConfig,
  verifyAccess = false
): Promise<McpProtocolVersion | undefined> {
  const server = config.server;
  if (!("url" in server) || server.url == null) return undefined;
  config.protocol?.signal?.throwIfAborted();
  const pin = requestedRunProtocolVersion(config);
  if (pin !== undefined) {
    if (!isKnownProtocolVersion(pin))
      throw new Error(`Unknown protocol version: ${pin}`);
    if (!verifyAccess) return pin;
  }
  const negotiation = withEphemeralClient(
    {
      ...server,
      ...(pin
        ? { mcpProtocolVersion: pin, supportedProtocolVersions: [pin] }
        : {}),
      baseFetch: withAbortSignalFetch(
        config.protocol?.fetchFn ?? serverConfigFetch(server) ?? http1Fetch,
        config.protocol?.signal
      ),
      timeout: server.timeout ?? config.protocol?.checkTimeout,
    },
    async (manager, serverId) => {
      const negotiated = manager.getNegotiatedProtocolVersion(serverId);
      if (!negotiated || !isKnownProtocolVersion(negotiated)) {
        throw new Error(
          "The connection did not resolve a supported protocol version"
        );
      }
      return negotiated;
    }
  );
  if (!pin) return negotiation;
  try {
    await negotiation;
  } catch (error) {
    config.protocol?.signal?.throwIfAborted();
    if (isAuthorizationRefusal(error)) throw error;
    // A pin lets raw checks inspect malformed handshakes themselves.
  }
  return pin;
}

/**
 * A connection failure leaves the requested checks untested, never passing.
 * A 401 is the caller's login to fix, so it costs no point; the run still
 * establishes nothing and stays incomplete.
 */
export function unresolvedVersionReport(
  kind: ConformanceSuiteKind,
  error: unknown,
  credentials?: ConformanceCredentialSource
): ConformanceReport {
  const needsAuthorization = isAuthorizationRefusal(error);
  const message = needsAuthorization
    ? AUTHORIZATION_REQUIRED_MESSAGE
    : error instanceof Error
      ? error.message
      : String(error);
  return {
    schemaVersion: 1,
    kind: `${kind}-conformance`,
    name: kind,
    passed: false,
    outcome: "incomplete",
    incompleteReason: message,
    durationMs: 0,
    score: {
      score: null,
      outcome: "incomplete",
      applicable: needsAuthorization ? 0 : 1,
      passed: 0,
      failed: 0,
      couldNotRun: 1,
      notApplicable: 0,
      pending: 0,
      advisories: [],
      advicePointsLost: 0,
    },
    groups: [
      {
        id: "connection",
        title: "Protocol connection",
        target: "",
        passed: false,
        durationMs: 0,
        cases: [
          {
            id: "protocol-version-unresolved",
            title: "Resolve the run protocol version",
            category: "connection",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            error: message,
            ...(needsAuthorization
              ? { details: loginRequiredDetails(error, credentials) }
              : {}),
          },
        ],
      },
    ],
  };
}
