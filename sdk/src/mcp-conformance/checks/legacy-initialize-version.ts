import {
  InitializeResultSchema,
  isJSONRPCResultResponse,
  SUPPORTED_PROTOCOL_VERSIONS as legacyVersions,
} from "@modelcontextprotocol/sdk/types.js";
import { jsonRpcMessages, type RawHttpResult } from "../raw-http.js";

export function legacyInitializeVersion(
  response: RawHttpResult,
  requestId: number
): string | undefined {
  if (response.status !== 200) return undefined;
  for (const message of jsonRpcMessages(response)) {
    if (!isJSONRPCResultResponse(message) || message.id !== requestId) continue;
    const parsed = InitializeResultSchema.safeParse(message.result);
    if (
      parsed.success &&
      legacyVersions.includes(parsed.data.protocolVersion)
    ) {
      return parsed.data.protocolVersion;
    }
  }
  return undefined;
}
