import { nativeToolCallId } from "../utils/harness/forwarding/native-results.js";
import { proxyDenialForRequest, type ProxyDenialScope } from "../utils/harness/proxy-denial-receipt.js";
import { MCPClientManager, describeError } from "@mcpjam/sdk";
import type { NormalizedError } from "@mcpjam/sdk";
import { z } from "zod";
import type { StreamFailureReporter } from "../utils/stream-failure-reporter.js";
import { resolveBridgeToolCallTarget } from "./mcp-tool-call-target.js";
import { bridgeRequestParams, bridgeToolRequestMetadata } from "./bridge-request-metadata.js";
import { bridgeInitializeResult } from "./bridge-initialize.js";
import { awaitBridgeConnect } from "./bridge-await-connect.js";
import { encodeModernResult, isModernRequest } from "./bridge-modern-result.js";
import type { ClientDenial } from "@/shared/tool-approval";

// Unify JSON-RPC handling used by adapter-http and manager-http routes
// while preserving their minor response-shape differences.

export type BridgeMode = "adapter" | "manager";
export type JsonRpcBridgeOptions = {
  signal?: AbortSignal;
  toolCallTimeoutMs?: number;
  /** Apply the upstream connection's per-era tool cancellation profile. */
  respectToolCancellationPolicy?: boolean;
  downstreamProtocolVersion?: string;
  /**
   * The manager was built for this request, so its connect may still be
   * running. `initialize` and the passthrough read the live connection
   * directly; with this set they wait for the connect first. Otherwise a
   * fresh manager answers `server/discover` with method-not-found and
   * `initialize` with a stand-in, and a 2026-07-28 client drops to the 2025
   * handshake. The hosted harness proxy sets it.
   */
  awaitConnect?: boolean;
  /**
   * Observation-only hook for a failed `tools/call`. Failures in the hook are
   * isolated so they can never change the JSON-RPC response.
   */
  onToolCallError?: (context: {
    error: unknown;
    serverId: string;
    claudeToolUseId?: string;
    toolName?: string;
    toolInput?: unknown;
  }) => void | Promise<void>;
  /**
   * Typed-telemetry seam: every real bridge failure leaves this process as
   * an HTTP 200 carrying a JSON-RPC error envelope (or, in manager mode, a
   * success envelope with `isError: true`), so `http.request.failed` never
   * sees it. The reporter records it as `route.operation.failed`. Reporter
   * failures are isolated exactly like `onToolCallError` — telemetry can
   * never change the JSON-RPC response.
   */
  failureReporter?: StreamFailureReporter;
  /**
   * Firsthand tool-call EVIDENCE for harness eval runs.
   *
   * Deliberately NOT another `onToolCallError`. That hook is observation-only
   * and its failures are swallowed; this one is load-bearing and its failures
   * change what happens:
   *
   *   `beforeExecute` is AWAITED and its refusal STOPS THE CALL. The user's
   *   server is never contacted, and the harness gets a typed
   *   evidence-unavailable error — because a call that executed without a
   *   durable record of it having started is exactly the silent loss the whole
   *   protocol exists to prevent.
   *
   *   `afterExecute` is AWAITED but never changes the result. Settlement
   *   failure leaves a durable `started` row, which marks the turn incomplete;
   *   re-executing a side-effecting call to try again would be worse than
   *   losing the record of it.
   *
   * Inert for every non-harness adapter: no hook, no cost, and a fully-off run
   * is byte-identical to one from before evidence existed.
   */
  toolCallEvidence?: ToolCallEvidenceHook;
  caseApproval?: (call: {
    invocationId: JsonRpcId; serverId: string;
    toolName: string;
    input: Record<string, unknown>;
    signal?: AbortSignal;
  }) => Promise<ClientDenial | undefined>;
  proxyDenialScope?: ProxyDenialScope;
};

/**
 * The evidence seam around one proxied `tools/call`.
 *
 * It sits INSIDE the bridge rather than at the route because the two facts the
 * evidence row is keyed on — the resolved target server and the un-prefixed
 * tool name — only exist after `resolveBridgeToolCallTarget` has run. A hook
 * at the route would record the name the harness sent, which for a prefixed
 * call is not the tool that executed.
 */
export type ToolCallEvidenceHook = {
  /**
   * Called after target resolution and BEFORE the user's server. Returning
   * `{ ok: false }` aborts the call with `reason` as the model-visible error.
   */
  beforeExecute: (context: {
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * Called with the outcome, before the result returns to the harness.
   * `outcome.kind` distinguishes a `CallToolResult` (including one with
   * `isError: true`, which is a domain answer the model reads) from a thrown
   * failure the bridge turned into a JSON-RPC error envelope.
   *
   * For an error outcome, `errorEnvelope` is the EXACT `error` member of the
   * response the harness receives — same message fallback chain, same
   * `data.normalized`. Recorded verbatim rather than re-derived by the hook:
   * the evidence of a failed call is meant to be what the harness saw, and a
   * hand-reconstructed copy drifts the moment this catch evolves. (In manager
   * mode a thrown failure is answered as a SUCCESS envelope carrying an
   * `isError: true` CallToolResult; that outcome arrives here as
   * `kind: "result"` with that exact result, because that is what the harness
   * saw.)
   */
  afterExecute: (context: {
    serverId: string;
    toolName: string;
    outcome:
      | { kind: "result"; result: unknown }
      | {
          kind: "error";
          error: unknown;
          errorEnvelope: { code: number; message: string; data?: unknown };
        };
  }) => Promise<void>;
};

/**
 * JSON-RPC application error for "the call did not run because its evidence
 * could not be recorded".
 *
 * -32001 rather than the -32000 the bridge uses for an upstream tool failure:
 * the two are opposite claims about the user's server. -32000 means it ran and
 * failed; this means it never ran at all, and a harness (or a human reading
 * the trace) must not have to guess which.
 */
export const EVIDENCE_UNAVAILABLE_CODE = -32001;

/**
 * The refusal text, used when the hook rejects (or refuses without a reason of
 * its own — the harness proxy passes exactly this constant back, so producer
 * and detector cannot drift apart by one copy being reworded).
 *
 * Written for the two readers it actually has: a model deciding what to do
 * next, and a human reading the trace. Both need to know the tool did not run.
 *
 * EXPORTED because it is load-bearing beyond this file: the evidence merge's
 * completeness check detects a narrated refusal by this exact text (the
 * harness flattens tool results to strings, so no structural marker survives
 * the trip). Every producer of the refusal and the one detector import THIS
 * constant; a fourth hand-typed copy is how detection dies silently under a
 * copy edit with every test still green.
 */
export const EVIDENCE_UNAVAILABLE_MESSAGE =
  "MCPJam could not record this tool call, so it was not executed. No action was taken on the server.";

/**
 * Run `beforeExecute` and reduce every outcome to a verdict. NEVER THROWS.
 *
 * A hook that rejects is treated exactly like one that refuses: the call does
 * not run. The alternative — letting the rejection propagate — would put an
 * evidence-layer bug on the same path as an upstream tool failure, where it
 * would be reported as the server having failed.
 */
async function beginToolCallEvidence(
  hook: ToolCallEvidenceHook,
  context: {
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const verdict = await hook.beforeExecute(context);
    if (verdict.ok) return { ok: true };
    return {
      ok: false,
      reason: verdict.reason || EVIDENCE_UNAVAILABLE_MESSAGE,
    };
  } catch {
    return { ok: false, reason: EVIDENCE_UNAVAILABLE_MESSAGE };
  }
}

/**
 * Run `afterExecute`. NEVER THROWS, and never changes the result.
 *
 * The call already happened. Its side effects are real whether or not the
 * record of them landed, so a settlement failure must not turn a successful
 * tool call into a failed one — the durable `started` row is what carries the
 * loss, by marking the turn incomplete.
 */
async function settleToolCallEvidence(
  hook: ToolCallEvidenceHook,
  context: Parameters<ToolCallEvidenceHook["afterExecute"]>[0]
): Promise<void> {
  try {
    await hook.afterExecute(context);
  } catch {
    // Swallowed here; visible where it matters. The hook owns its own retry
    // budget and its own logging, and an exhausted settlement is already
    // recorded as an unsettled row.
  }
}

type JsonRpcBody = {
  id?: string | number | null;
  method?: string;
  params?: any;
};

type JsonRpcId = string | number | null;

type JsonRpcErrorResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: { code: number; message: string };
};

export type JsonRpcValidation =
  | { ok: true; body: JsonRpcBody }
  | { ok: false; status: number; response: JsonRpcErrorResponse };

// Only a string / number / null id may be echoed back — a JSON-RPC error whose
// `id` is an object or array is itself malformed and harder for clients to
// correlate, so anything else normalizes to null.
function normalizeJsonRpcId(raw: unknown): JsonRpcId {
  return typeof raw === "string" || typeof raw === "number" ? raw : null;
}

/**
 * Parse + validate a single JSON-RPC 2.0 request from a request body reader,
 * shared by the harness proxy (`harness-mcp`) and the local MCP proxy
 * (`http-adapters`). On any problem it returns a ready-made JSON-RPC error
 * response (never a 202): a garbage body acknowledged as "Accepted" looks like
 * a delivered message to the client. On success it returns the parsed body.
 *
 * Rejections:
 *   - unparseable JSON → -32700 Parse error
 *   - not a JSON object, or a top-level array (JSON-RPC batch), or a present but
 *     non-`"2.0"` `jsonrpc`, or a missing/empty `method` → -32600 Invalid Request
 *
 * Batches (top-level arrays) are rejected deliberately: MCP (2025-06-18) removed
 * JSON-RPC batching and the bridge's `handleJsonRpc` processes a single request,
 * so an array is not a supported MCP message.
 *
 * An ABSENT `jsonrpc` is tolerated (not required): these bridge routes serve
 * spec-lenient tunneled MCP clients that historically POST without the version
 * field, and the 202-on-garbage bug is already closed by the non-empty `method`
 * requirement (a body with no method → -32600, never a fake 202). We still catch
 * a PRESENT but wrong version (e.g. `"1.0"`) as malformed. Callers that see
 * `ok: false` return `response` with `status`; `ok: true` bodies flow on to
 * `handleJsonRpc` (a valid notification still resolves there to a 202).
 */
export async function parseAndValidateJsonRpc(
  readJson: () => Promise<unknown>
): Promise<JsonRpcValidation> {
  let body: unknown;
  try {
    body = await readJson();
  } catch {
    return {
      ok: false,
      status: 400,
      response: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
    };
  }
  const obj =
    !!body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  // A non-scalar `id` or non-structured `params` must be rejected HERE, not just
  // normalized in the error path: an otherwise-valid request (valid `method`)
  // with an object/array `id` would otherwise flow to `handleJsonRpc`, which
  // echoes `id` verbatim into a SUCCESS response — emitting an invalid JSON-RPC
  // id. `params`, if present, must be structured (object/array) per JSON-RPC 2.0.
  if (
    !obj ||
    (obj.jsonrpc !== undefined && obj.jsonrpc !== "2.0") ||
    (obj.id !== undefined &&
      obj.id !== null &&
      typeof obj.id !== "string" &&
      typeof obj.id !== "number") ||
    (obj.params !== undefined &&
      obj.params !== null &&
      typeof obj.params !== "object") ||
    typeof obj.method !== "string" ||
    obj.method.length === 0
  ) {
    return {
      ok: false,
      status: 400,
      response: {
        jsonrpc: "2.0",
        id: obj ? normalizeJsonRpcId(obj.id) : null,
        error: { code: -32600, message: "Invalid Request" },
      },
    };
  }
  return { ok: true, body: body as JsonRpcBody };
}

function toJsonSchemaMaybe(schema: any): any {
  try {
    if (schema && typeof schema === "object") {
      // Detect Zod schema heuristically
      if (
        schema instanceof z.ZodType ||
        ("_def" in schema && "parse" in schema)
      ) {
        return z.toJSONSchema(schema as z.ZodType<any>);
      }
    }
  } catch {}
  return schema;
}

export async function handleJsonRpc(
  serverId: string,
  body: JsonRpcBody,
  clientManager: MCPClientManager,
  mode: BridgeMode,
  options: JsonRpcBridgeOptions = {}
): Promise<any | null> {
  const id = (body?.id ?? null) as any;
  const method = body?.method as string | undefined;
  const params = body?.params ?? {};

  // Treat missing method and notifications/* as notifications (no response envelope)
  if (!method || method.startsWith("notifications/")) {
    return null;
  }

  const modernClient = isModernRequest(params, options.downstreamProtocolVersion);
  const respond = (payload: any) => ({
    jsonrpc: "2.0",
    id,
    ...payload,
    ...(modernClient && "result" in payload
      ? { result: encodeModernResult(method, payload.result) }
      : {}),
  });
  const settleConnect = () =>
    options.awaitConnect
      ? awaitBridgeConnect(clientManager, serverId, method, options.signal)
      : Promise.resolve();

  /**
   * Whether a `-32020 HeaderMismatch` from this connection is MCPJam's bug.
   *
   * Per 2026-07-28 §Server Validation the server MUST answer `-32020` when the
   * mirrored `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` /
   * `Mcp-Param-*` headers disagree with the body; the spec's own table calls
   * the sender a "Non-conforming client". MCPJam builds those headers
   * mechanically from the body, so a rejection means OUR mirroring was wrong —
   * and upstream's evict-refetch-retry recovery has already failed by the time
   * one reaches here. This is not hypothetical: #3620 shipped exactly this bug
   * on the hosted MRTR resume leg, and its only wire signature was a `-32020`
   * filed as `ambiguous`.
   *
   * EXCEPT when the user asked for it. `toolParamHeaderMirroring: "omit"`
   * (surfaced as `mirrorToolParamHeaders: false`) deliberately simulates a
   * client that never mirrors, precisely so a user can check whether their
   * server answers `-32020` instead of silently serving the request. That is
   * the debugger working, and claiming it would page the team on a feature.
   */
  const isOwnRequestConstructionFault = (
    normalized: NormalizedError | undefined,
  ): boolean => {
    if (normalized?.slug !== "jsonrpc/header_mismatch") return false;
    // Optional call, not `manager.getServerConfig(...)`. This runs inside
    // `reportOperationFailure`'s swallowing try/catch, so a manager without
    // the accessor (a partial test double, an older embedder) would throw and
    // silently drop the ENTIRE report rather than just this refinement.
    const config = clientManager.getServerConfig?.(serverId);
    // Absent config reads as conforming, matching the knob's own default:
    // `mirrorToolParamHeaders` is opt-OUT, so only an explicit `false` is a
    // simulated non-conforming client.
    return config?.mirrorToolParamHeaders !== false;
  };

  // One call per failed operation. `hop: "user_server_hop"` at every site
  // except the one above: the bridge is a proxy into the user's own MCP
  // server, so the catalog's verdict stands and only MCPJam-positive slugs
  // escalate. Parse/Invalid-Request 400s deliberately do NOT report (already
  // visible as 4xx rows), nor does -32601 Method-not-implemented (a declared
  // client outcome).
  const reportOperationFailure = (
    error: unknown,
    rpcMethod: string,
    normalized?: NormalizedError,
    context?: Record<string, unknown>,
  ) => {
    try {
      // An UPSTREAM -32601 (the connected server rejecting an unknown
      // method, surfaced through the passthrough or outer catch) is the same
      // declared client outcome as our own -32601 short-circuit below —
      // excluded for the same reason.
      if ((error as { code?: unknown } | undefined)?.code === -32601) {
        return;
      }
      const ownRequestFault = isOwnRequestConstructionFault(normalized);
      options.failureReporter?.({
        message: `[mcp-bridge] ${rpcMethod} failed`,
        error,
        source: "mcp.bridge.rpc",
        hop: ownRequestFault
          ? "mcpjam_request_construction"
          : "user_server_hop",
        transport: "rpc_envelope",
        ...(normalized ? { normalized } : {}),
        errorCode: "-32000",
        rpcMethod,
        context: {
          serverId,
          mode,
          // The envelope code is always -32000; the UPSTREAM code is what
          // distinguishes a header mismatch, and a triager reading the row
          // should not have to infer it from the slug.
          ...(typeof (error as { code?: unknown } | undefined)?.code ===
          "number"
            ? { upstreamCode: (error as { code: number }).code }
            : {}),
          ...(context ?? {}),
        },
      });
    } catch {
      // Telemetry must never alter the JSON-RPC response.
    }
  };

  try {
    switch (method) {
      case "ping":
        return respond({ result: {} });
      case "initialize":
        await settleConnect();
        return respond({
          result: bridgeInitializeResult({
            serverId,
            mode,
            manager: clientManager,
            params,
            downstreamProtocolVersion: options.downstreamProtocolVersion,
          }),
        });
      case "tools/list": {
        const list = await clientManager.listTools(serverId, bridgeRequestParams(params), {
          signal: options.signal,
        });
        const tools = (list?.tools ?? []).map((tool: any) => {
          const mappedTool: any = {
            ...tool,
            name: tool.name,
            description: tool.description,
            inputSchema: toJsonSchemaMaybe(tool.inputSchema),
            outputSchema: toJsonSchemaMaybe(
              tool.outputSchema ?? tool.resultSchema,
            ),
          };
          // Preserve _meta field for OpenAI Apps SDK and other metadata
          if (tool._meta) {
            mappedTool._meta = tool._meta;
          }
          return mappedTool;
        });
        return respond({ result: { ...list, tools } });
      }
      case "tools/call": {
        let targetServerId = serverId;
        let observedToolName: string | undefined;
        const observedToolInput = params?.arguments ?? {};
        const evidence = options.toolCallEvidence;
        // Whether a durable `started` row exists for THIS call. The shared
        // catch below settles only when it does: an error thrown before the
        // start (target resolution, a missing tool name) has no row to
        // settle, and a settle without a start is a protocol violation the
        // backend refuses anyway.
        let evidenceStarted = false;
        try {
          // Shared with the harness proxy's policy gate so a prefixed name
          // cannot resolve to one `(server, tool)` for the policy and another
          // for execution.
          const resolved = resolveBridgeToolCallTarget({
            serverId,
            toolName: params?.name as string | undefined,
            hasServer: (id) => clientManager.hasServer(id),
          });
          targetServerId = resolved.targetServerId;
          const toolName = resolved.toolName;
          if (!toolName) {
            throw new Error("Tool name is required");
          }
          observedToolName = toolName;

          const toolArguments = (params?.arguments ?? {}) as Record<
            string,
            unknown
          >;
          const metadata = bridgeToolRequestMetadata(params?._meta, options.proxyDenialScope);
          if (options.caseApproval) {
            const denial = await options.caseApproval({
              invocationId: normalizeJsonRpcId(body.id), serverId: targetServerId, toolName, input: toolArguments, signal: options.signal,
            });
            if (denial) return respond({ result: proxyDenialForRequest(denial, options.proxyDenialScope, targetServerId, toolName, params) });
            options.signal?.throwIfAborted();
          }
          if (evidence) {
            // `beginToolCallEvidence` NEVER THROWS — that is the whole reason
            // it exists rather than an inline `await`. A hook rejection inside
            // this try block would land in the shared catch below and be
            // reported as -32000, telling the harness (and the trace) that a
            // call ran and failed when in fact none ran. It returns a verdict
            // instead, and the refusal answers with its own error code.
            const started = await beginToolCallEvidence(evidence, {
              serverId: targetServerId,
              toolName,
              arguments: toolArguments,
            });
            if (!started.ok) {
              return respond({
                error: {
                  code: EVIDENCE_UNAVAILABLE_CODE,
                  message: started.reason,
                },
              });
            }
            evidenceStarted = true;
          }

          // A thrown execution failure settles in the SHARED CATCH below —
          // after the response envelope is built — so the evidence records
          // the exact outcome the harness receives rather than a
          // reconstruction of it. The evidence of a failed call is worth as
          // much as the evidence of a successful one: a call the model was
          // told failed is the one a reader most wants the wire record of.
          const exec: unknown = await clientManager.executeTool(
            targetServerId,
            toolName,
            toolArguments,
            { request: { signal: options.signal }, toolCallTimeoutMs: options.toolCallTimeoutMs,
              ...(options.respectToolCancellationPolicy ? { respectCancellationPolicy: true } : {}),
              ...(metadata === undefined ? {} : { metadata }), },
          );

          // Both modes answer with the call-tool result as it came back
          // (adapter mode for compatibility). Built before the evidence so the
          // record is what the harness receives, fields a 2026-07-28 client
          // gets included.
          const response = respond({ result: exec });
          if (evidence) {
            // Awaited BEFORE the result goes back, so a turn that ends
            // normally cannot have settlement still in flight. Failure here
            // leaves a durable `started` row rather than changing the result:
            // re-executing a side-effecting call to record it better would be
            // worse than recording it incompletely.
            await settleToolCallEvidence(evidence, {
              serverId: targetServerId,
              toolName,
              outcome: { kind: "result", result: response.result },
            });
          }
          return response;
        } catch (e: any) {
          try {
            await options.onToolCallError?.({
              error: e,
              serverId: targetServerId,
              // The JSON-RPC id identifies only this transport exchange.
              claudeToolUseId: nativeToolCallId(params),
              ...(observedToolName ? { toolName: observedToolName } : {}),
              toolInput: observedToolInput,
            });
          } catch {
            // Observation-only: never turn a side-channel failure into an MCP
            // tool failure different from the upstream error.
          }
          const normalized = describeError(e, { surface: "mcpServer" });
          // In the SHARED catch, before the mode branch, deliberately:
          // manager mode answers with a SUCCESS envelope carrying
          // `isError: true` — a failure invisible to HTTP status AND to
          // JSON-RPC error accounting — and it must count exactly like the
          // adapter-mode -32000.
          reportOperationFailure(e, "tools/call", normalized, {
            ...(observedToolName ? { toolName: observedToolName } : {}),
            // A prefixed name ("otherServer:tool") reroutes the call; the
            // failure belongs to the server that actually executed it, not
            // the one in the URL.
            targetServerId,
          });
          // Evidence settles the EXACT harness-facing outcome, built once and
          // used for both the record and the response — a hand-reconstructed
          // copy in the hook drifts the moment this catch evolves, and the
          // rows it drifts on are the failed calls a reader most needs the
          // wire record of. Only when a durable start exists: an error thrown
          // before the start has no row to settle.
          if (mode === "manager") {
            const result = {
              content: [
                { type: "text", text: `Error: ${e?.message || String(e)}` },
              ],
              isError: true,
            };
            const response = respond({ result });
            if (evidence && evidenceStarted) {
              // What the harness sees in manager mode IS a CallToolResult
              // with `isError: true`, so that is what the evidence records —
              // outcome kind `call_tool_error`, matching the model's view.
              await settleToolCallEvidence(evidence, {
                serverId: targetServerId,
                toolName: observedToolName ?? "",
                outcome: { kind: "result", result: response.result },
              });
            }
            return response;
          }
          const errorEnvelope = {
            code: -32000,
            message: e?.message || String(e),
            data: { normalized },
          };
          if (evidence && evidenceStarted) {
            await settleToolCallEvidence(evidence, {
              serverId: targetServerId,
              toolName: observedToolName ?? "",
              outcome: { kind: "error", error: e, errorEnvelope },
            });
          }
          return respond({ error: errorEnvelope });
        }
      }
      case "resources/list": {
        const list = await clientManager.listResources(serverId, bridgeRequestParams(params), {
          signal: options.signal,
        });
        if (mode === "adapter") return respond({ result: list });
        const resources = (list?.resources ?? []).map((r: any) => ({
          uri: r.uri,
          name: r.name,
          description: r.description,
          mimeType: r.mimeType,
        }));
        return respond({ result: { resources } });
      }
      case "resources/read": {
        try {
          const resource = await clientManager.readResource(
            serverId,
            {
              ...bridgeRequestParams(params),
              uri: params?.uri,
            },
            { signal: options.signal },
          );
          if (mode === "manager") {
            const firstContent = (resource as any)?.contents?.[0];
            const text =
              typeof firstContent?.text === "string"
                ? firstContent.text
                : typeof (resource as any) === "string"
                ? (resource as any)
                : JSON.stringify(resource, null, 2);
            const result = {
              contents: [
                {
                  uri: params?.uri,
                  mimeType:
                    firstContent?.mimeType ||
                    (typeof text === "string" ? "text/plain" : undefined),
                  text,
                },
              ],
            };
            return respond({ result });
          }
          // adapter mode returns raw content
          return respond({ result: resource });
        } catch (e: any) {
          const normalized = describeError(e, { surface: "mcpServer" });
          reportOperationFailure(e, "resources/read", normalized);
          return respond({
            error: {
              code: -32000,
              message: e?.message || String(e),
              data: { normalized },
            },
          });
        }
      }
      case "prompts/list": {
        const list = await clientManager.listPrompts(serverId, bridgeRequestParams(params), {
          signal: options.signal,
        });
        if (mode === "adapter") return respond({ result: list });
        const prompts = (list?.prompts ?? []).map((p: any) => ({
          name: p.name,
          description: p.description,
          arguments: p.arguments,
        }));
        return respond({ result: { prompts } });
      }
      case "prompts/get": {
        try {
          const prompt = await clientManager.getPrompt(serverId, {
            ...bridgeRequestParams(params),
            name: params?.name,
            arguments: params?.arguments,
          }, { signal: options.signal });
          if (mode === "manager") {
            const result = {
              description:
                (prompt as any)?.description || `Prompt: ${params?.name}`,
              messages: (prompt as any)?.messages ?? [
                {
                  role: "user",
                  content: {
                    type: "text",
                    text: JSON.stringify(prompt, null, 2),
                  },
                },
              ],
            };
            return respond({ result });
          }
          // adapter mode returns raw content
          return respond({ result: prompt });
        } catch (e: any) {
          const normalized = describeError(e, { surface: "mcpServer" });
          reportOperationFailure(e, "prompts/get", normalized);
          return respond({
            error: {
              code: -32000,
              message: e?.message || String(e),
              data: { normalized },
            },
          });
        }
      }
      case "roots/list": {
        return respond({ result: { roots: [] } });
      }
      case "logging/setLevel": {
        return respond({ result: { success: true } });
      }
      default: {
        // Transparent passthrough: any method without bespoke response
        // shaping above is forwarded verbatim to the connected server
        // (resources/templates/list, resources/subscribe,
        // completion/complete, tasks/*, future spec methods, ...).
        await settleConnect();
        const managed = clientManager.getManagedClient(serverId);
        if (managed) {
          try {
            const result = await managed.request({ method, params: bridgeRequestParams(params) } as any);
            return respond({ result: result ?? {} });
          } catch (e: any) {
            const normalized = describeError(e, { surface: "mcpServer" });
            reportOperationFailure(e, method, normalized);
            return respond({
              error: {
                code: -32000,
                message: e?.message || String(e),
                data: { normalized },
              },
            });
          }
        }
        const notImpl = new Error(`Method not implemented: ${method}`);
        return respond({
          error: {
            code: -32601,
            message: notImpl.message,
            data: {
              normalized: describeError(notImpl, { surface: "mcpServer" }),
            },
          },
        });
      }
    }
  } catch (e: any) {
    const normalized = describeError(e, { surface: "mcpServer" });
    reportOperationFailure(e, method, normalized);
    return respond({
      error: {
        code: -32000,
        message: e?.message || String(e),
        data: { normalized },
      },
    });
  }
}
