import { AsyncLocalStorage } from "node:async_hooks";
import type {
  MCPClientManager,
  MrtrInputCollector,
  MrtrLegMiddleware,
} from "@mcpjam/sdk";
import { isCallToolResultError, isInputRequiredResult } from "@mcpjam/sdk";
import { bridgeRequestMetadata } from "../bridge-request-metadata.js";
import { serviceCredentialHeaders } from "../service-credential.js";
import { resolveBridgeToolCallTarget } from "../mcp-tool-call-target.js";
import { approvalArgsDigest } from "../../utils/harness/forwarding/approval-bindings.js";
import type { HarnessInputHandler } from "../../utils/harness/input-host.js";

type Call = { id?: string | number | null; method?: string; params?: unknown };
type RecordValue = Record<string, unknown>;

function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// These operations cannot invoke an upstream tool on the configured bridge.
const discovery = new Set([
  "initialize",
  "notifications/initialized",
  "ping",
  "server/discover",
  "tools/list",
]);

// An MRTR reply belongs only to the approved tools/call that asked for input.
type Control = (operation: RecordValue) => Promise<RecordValue>;
const parent = new AsyncLocalStorage<{
  dispatchId: string;
  request: Control;
}>();
/** A tool-only grant never supplies a saved case answer. */
export const refuseBoundedForm: MrtrInputCollector = async ({ signal }) => {
  signal?.throwIfAborted();
  const active = parent.getStore();
  if (!active)
    throw new Error("This form does not belong to an active suite tool call.");
  await active.request({ action: "refuse", reason: "form_fixture_unmatched" });
  throw new BoundedToolRefusal(
    "form_fixture_unmatched",
    "This tool rule does not authorize a form reply.",
  );
};
export const boundedToolLeg: MrtrLegMiddleware = async ({
  operationId,
  round,
  request,
  signal,
  send,
}) => {
  const active = parent.getStore();
  if (!active || request.method !== "tools/call")
    throw new Error("The suite cannot authorize this input response.");
  const replies = request.params.inputResponses;
  const check = await active.request({
    action: "leg",
    dispatchId: active.dispatchId,
    operationId,
    round,
    carriesResponse:
      replies !== undefined &&
      (!record(replies) || Object.keys(replies).length > 0),
  });
  if (check.allowed !== true)
    throw new Error("The suite refused the next tool input round.");
  signal?.throwIfAborted();
  return send();
};

class BoundedToolRefusal extends Error {
  constructor(
    readonly reason: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function boundedToolError(error: unknown, id: Call["id"]) {
  if (error instanceof BoundedToolRefusal) {
    return {
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code: -32000,
        message: error.message,
        data: { code: "eval_tool_policy_refused", reason: error.reason },
      },
    };
  }
}

export function boundedToolControl(token: string, serverId: string): Control {
  return async (operation: RecordValue) => {
    const base = process.env.CONVEX_HTTP_URL;
    if (!base)
      throw new BoundedToolRefusal(
        "rule_unavailable",
        "The approved tool rule could not be checked.",
      );
    try {
      const response = await fetch(
        new URL("/internal/v1/evals/tool-policy", base),
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: {
            ...serviceCredentialHeaders(),
            "content-type": "application/json",
          },
          body: JSON.stringify({ ...operation, serverId, proxyToken: token }),
        },
      );
      if (response.ok) {
        const value: unknown = await response.json();
        if (record(value)) return value;
      }
    } catch (cause) {
      throw new BoundedToolRefusal(
        "rule_unavailable",
        "The approved tool rule could not be checked.",
        { cause },
      );
    }
    throw new BoundedToolRefusal(
      "rule_unavailable",
      "The approved tool rule could not be checked.",
    );
  };
}

export async function boundedToolDispatch<T>(args: {
  token: string;
  serverId: string;
  manager: Pick<MCPClientManager, "hasServer">;
  call: Call;
  send: () => Promise<T>;
}): Promise<T> {
  const { token, serverId, manager, call } = args;
  const request = boundedToolControl(token, serverId);
  if (call.method && discovery.has(call.method)) return args.send();
  const rpcId = call.id;
  const params = call.params;
  const isOrdinaryCall =
    call.method === "tools/call" &&
    record(params) &&
    typeof params.name === "string" &&
    (params.arguments === undefined || record(params.arguments)) &&
    Object.keys(params).every((key) =>
      ["name", "arguments", "_meta"].includes(key),
    ) &&
    (params._meta === undefined ||
      (record(params._meta) &&
        Object.keys(bridgeRequestMetadata(params._meta) ?? {}).every((key) =>
          ["progressToken", "claudecode/toolUseId"].includes(key),
        ))) &&
    (typeof rpcId === "string" || typeof rpcId === "number");
  const vendorCallId =
    record(params) && record(params._meta)
      ? params._meta["claudecode/toolUseId"]
      : undefined;
  if (
    !isOrdinaryCall ||
    typeof params.name !== "string" ||
    typeof vendorCallId !== "string" ||
    !vendorCallId ||
    vendorCallId.length > 128
  ) {
    await request({ action: "refuse", reason: "operation_unsupported" });
    throw new BoundedToolRefusal(
      "operation_unsupported",
      "This operation is outside the suite’s approved tool rule.",
    );
  }
  const { targetServerId, toolName } = resolveBridgeToolCallTarget({
    serverId,
    toolName: params.name,
    hasServer: (id) => manager.hasServer(id),
  });
  if (Buffer.byteLength(JSON.stringify(params.arguments ?? {})) > 8192) {
    await request({ action: "refuse", reason: "arguments_too_large" });
    throw new BoundedToolRefusal(
      "arguments_too_large",
      "This suite accepts up to 8 KiB of tool arguments. Reduce the arguments and rerun the case.",
    );
  }
  const decision = await request({
    action: "claim",
    rpcId,
    vendorCallId,
    targetServerId,
    tool: toolName,
    argumentsDigest: approvalArgsDigest(params.arguments),
    toolArguments: params.arguments ?? {},
  });
  if (decision.allowed !== true || typeof decision.dispatchId !== "string") {
    throw new BoundedToolRefusal(
      typeof decision.reason === "string"
        ? decision.reason
        : "rule_unavailable",
      "The suite’s approved tool rule refused this call.",
    );
  }
  const reply = await parent.run(
    { dispatchId: decision.dispatchId, request },
    args.send,
  );
  if (
    record(reply) &&
    record(reply.result) &&
    !isInputRequiredResult(reply.result) &&
    !isCallToolResultError(reply.result) &&
    Array.isArray(reply.result.content)
  ) {
    const settled = await request({
      action: "settle",
      dispatchId: decision.dispatchId,
    });
    if (settled.settled !== true)
      throw new Error(
        "The approved tool call's result could not be confirmed.",
      );
  }
  return reply;
}

/** This native rule authorizes a tool call only. An elicitation stops the case. */
export function boundedNativeInput(token: string, serverId: string): HarnessInputHandler {
  const control = boundedToolControl(token, serverId);
  return async (request) => {
    if (request.serverId !== serverId)
      throw new Error("The input request does not belong to the approved suite server.");
    await control({ action: "refuse", reason: "operation_unsupported" });
    throw new Error("This suite's native tool rule cannot answer a server input request.");
  };
}

export function boundedTurnVerification(token: string, serverId: string) {
  const control = boundedToolControl(token, serverId);
  return async (
    observed: ReadonlyArray<{ serverId?: string; toolCallId: string }>,
  ) => {
    const callIds = observed
      .filter((call) => call.serverId === serverId)
      .map((call) => call.toolCallId);
    const { verified } = await control({ action: "verify", callIds });
    if (verified !== true)
      throw new Error(
        "The suite could not confirm this turn's tool receipts. Check the server before rerunning.",
      );
  };
}
