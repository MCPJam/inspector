import {
  isJSONRPCResultResponse,
  isSpecType,
} from "@modelcontextprotocol/client";
import { isStatefulProtocolVersion } from "../../mcp-client-manager/mcp-protocol-version.js";
import { jsonRpcMessages, type RawHttpResult } from "../raw-http.js";

export function legacyInitializeVersion(
  response: RawHttpResult,
  requestId: number
): string | undefined {
  if (response.status !== 200) return undefined;
  for (const message of jsonRpcMessages(response)) {
    if (!isJSONRPCResultResponse(message) || message.id !== requestId) continue;
    const { result } = message;
    if (
      isSpecType.InitializeResult(result) &&
      isStatefulProtocolVersion(result.protocolVersion)
    ) {
      return result.protocolVersion;
    }
  }
  return undefined;
}
