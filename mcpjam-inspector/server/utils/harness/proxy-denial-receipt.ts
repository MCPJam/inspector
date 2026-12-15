import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  caseApprovalBlockedResult,
  CLIENT_DENIAL_MARKER,
  type ClientDenial,
  nativeDenialReceiptOf,
} from "@/shared/tool-approval";
import { isRecord } from "../byok/list-request.js";
import { deriveLabeledKey } from "../signing-keys.js";
import { COPILOT_CORRELATION_KEY } from "./copilot-cli/bridge/native-mcp.js";
import { nativeToolCallId } from "./forwarding/native-results.js";

const RECEIPT = "mcpjamClientDenialReceipt";
const LABEL = "mcpjam.harness.proxy-denial.v1";
const localSecret = randomBytes(32);

export type ProxyDenialScope = { plane: "hosted" | "local"; turnId: string };
type ProxyDenialCall = ProxyDenialScope & {
  serverId: string;
  toolName: string;
  toolCallId: string;
};

function denialMac(call: ProxyDenialCall, decision: ClientDenial) {
  // Hosted turns and their proxy requests may be handled by different
  // replicas. Derive a key for this turn from the existing proxy secret.
  const key = call.plane === "hosted"
    ? deriveLabeledKey(process.env.COMPUTERS_TERMINAL_TOKEN_SECRET, JSON.stringify([LABEL, call.turnId]))
    : localSecret;
  if (!key) return;
  return createHmac("sha256", key)
    .update(JSON.stringify([LABEL, call.plane, call.turnId, call.serverId, call.toolName, call.toolCallId, decision]))
    .digest("base64url");
}

export function proxyDenialResult(decision: ClientDenial, call?: ProxyDenialCall) {
  const result = caseApprovalBlockedResult(decision);
  const receipt = call && denialMac(call, decision);
  if (!receipt) {
    // The proxy still blocks dispatch when no runtime call id is available.
    return { content: result.content, isError: true };
  }
  // Native clients can omit custom fields and validate structured content
  // against the tool's success schema. Carry the receipt in the error text.
  return {
    ...result,
    isError: true,
    content: [{ type: "text" as const, text: `${result.content[0].text}\n[${CLIENT_DENIAL_MARKER}:${decision}:${receipt}]` }],
  };
}

export function proxyDenialForRequest(
  decision: ClientDenial,
  scope: ProxyDenialScope | undefined,
  serverId: string,
  toolName: string,
  params: unknown,
) {
  const toolCallId = nativeToolCallId(params, COPILOT_CORRELATION_KEY) ?? nativeToolCallId(params);
  return proxyDenialResult(decision, scope && toolCallId
    ? { ...scope, serverId, toolName, toolCallId }
    : undefined);
}

export function clientDenialResultOf(output: unknown, call: ProxyDenialCall) {
  const candidate = nativeDenialReceiptOf(output);
  if (!candidate) return;
  const { decision, receipt } = candidate;
  const expected = denialMac(call, decision);
  if (expected && timingSafeEqual(Buffer.from(receipt), Buffer.from(expected))) {
    return caseApprovalBlockedResult(decision);
  }
}

/** Strip reserved decision metadata before passing ordinary results to legacy readers. */
export function withoutClientDenial(output: unknown): unknown {
  if (!isRecord(output)) return output;
  const strip = (value: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(value).filter(([key]) => key !== CLIENT_DENIAL_MARKER && key !== RECEIPT));
  const fields = CLIENT_DENIAL_MARKER in output || RECEIPT in output ? strip(output) : output;
  if (isRecord(fields.value) &&
      (CLIENT_DENIAL_MARKER in fields.value || RECEIPT in fields.value)) {
    return { ...fields, value: strip(fields.value) };
  }
  return fields;
}
