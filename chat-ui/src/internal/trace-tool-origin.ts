/**
 * The server a traced tool call ran on, as the call itself records it. A
 * harness or web client turn stamps it on the call's provider options
 * (`providerOptions.mcpjam.serverId`); a few older traces put it on the part
 * as `serverId`. The transcript reads it back as `callProviderMetadata`, so a
 * call is drawn against its own server rather than the first server that
 * lists a tool of the same name.
 */
type TraceToolPart = { serverId?: unknown; providerOptions?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export function traceToolOriginServerId(
  ...parts: Array<TraceToolPart | undefined>
): string | undefined {
  for (const part of parts) {
    if (!part) continue;
    const options = part.providerOptions;
    const stamped =
      isRecord(options) && isRecord(options.mcpjam)
        ? nonEmpty(options.mcpjam.serverId)
        : undefined;
    const serverId = stamped ?? nonEmpty(part.serverId);
    if (serverId) return serverId;
  }
  return undefined;
}

import type { TraceToolErrorDetail } from "./trace-tool-error";

/** The UI part's metadata naming that server (and any display-only transport error), or nothing when none is known. */
export function traceToolOriginMetadata(
  serverId: string | undefined,
  errorDetail?: TraceToolErrorDetail,
): {
  callProviderMetadata?: {
    mcpjam: {
      serverId?: string;
      serverName?: string;
      errorType?: string;
      errorReason?: string;
    };
  };
} {
  if (!serverId && !errorDetail) return {};
  return {
    callProviderMetadata: {
      mcpjam: {
        ...(serverId ? { serverId } : {}),
        ...(errorDetail?.serverName ? { serverName: errorDetail.serverName } : {}),
        ...(errorDetail?.errorType ? { errorType: errorDetail.errorType } : {}),
        ...(errorDetail?.errorReason ? { errorReason: errorDetail.errorReason } : {}),
      },
    },
  };
}
