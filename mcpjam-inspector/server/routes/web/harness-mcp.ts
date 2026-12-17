/**
 * Hosted-plane harness MCP proxy: `POST /api/web/harness-mcp/:serverId`.
 *
 * The Claude Code harness (in a cloud sandbox) speaks MCP JSON-RPC to THIS
 * route, which forwards to the user's real MCP server through MCPJam — so the
 * harness's MCP runs through the playground even in the horizontally-scaled
 * hosted plane. Auth is the **signed proxy token** (NOT a browser bearer): it
 * carries the acting user's delegated identity, which we hand to the existing
 * `workos_api_key` acting-as path so the per-request `createAuthorizedManager`
 * rebuilds the user's authorized connection server-side. Stateless — any
 * instance serves it.
 *
 * Mounted WITHOUT `bearerAuthMiddleware` (the token is the auth);
 * `sessionAuthMiddleware` already bypasses `/api/web/*`.
 *
 * Stateless Streamable HTTP: JSON by default, or SSE for eligible tool calls.
 */
import {
  createInputAnswerResolver,
  loadPinnedInputAnswers,
  inputAnswerResolverOf,
  withInputAnswerResolverScope,
  withToolCallScope,
} from "../../services/evals/input-answers.js";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { MCPClientManager } from "@mcpjam/sdk";
import { handleNativeForwarding } from "./harness-forwarding.js";
import "../../types/hono";
import {
  EVIDENCE_UNAVAILABLE_MESSAGE,
  handleJsonRpc,
  parseAndValidateJsonRpc,
} from "../../services/mcp-http-bridge";
import { downstreamProtocolVersionOf } from "../../services/bridge-protocol-version.js";
import {
  createAuthorizedManager,
  withManager,
  type ManagerCallerContext,
} from "./auth";
import { authorizeProxyTurn } from "../../utils/harness/proxy-turn.js";
import { proxyCaseToolApproval } from "../../utils/harness/case-tool-decision.js";
import { watchProxyTurn } from "../../utils/harness/proxy-turn-liveness.js";
import {
  authorizeSessionRequest,
  sameSessionTurn,
} from "../../utils/harness/session-proxy-request.js";
import { SESSION_GRANT_HEADER } from "../../utils/harness/session-grant.js";
import {
  cancelSessionCall,
  trackSessionCall,
} from "../../utils/harness/session-proxy-cancel.js";
import { cancelledRequestId } from "../../utils/harness/forwarding/native-wire.js";
import { verifyHarnessProxyToken } from "../../utils/harness/harness-proxy-token";
import { unsealHarnessProxyToken } from "../../utils/harness/harness-proxy-policy-seal";
import { evaluateHarnessProxyToolPolicy } from "../../utils/harness/harness-proxy-policy-enforcement";
import {
  buildCrossInstanceHarnessPolicyBlockMessage,
  publishHarnessPolicyBlock,
  type HarnessPolicyBlockEvent,
} from "../../utils/harness/harness-policy-block-channel.js";
import { rpcLogBus } from "../../services/rpc-log-bus";
import {
  enqueueHarnessRpcLog,
  flushHarnessRpcLogs,
  isRpcLogSinkConfigured,
} from "../../utils/harness/harness-rpc-log-sink";
import { logger } from "../../utils/logger";
import {
  cancelRelayedListen,
  isJsonRpcId,
  LISTEN_METHOD,
  relayListenStream,
} from "./harness-mcp-listen-relay.js";
import {
  discardTurnManager,
  withTurnManager,
  type TurnConnection,
} from "./harness-mcp-turn-cache.js";
import {
  createHarnessMcpInput,
  harnessMcpInputOptions,
  withHarnessMcpInputSignal,
} from "./harness-mcp-input.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import { HOSTED_MODE } from "../../config.js";
import {
  HARNESS_SCOPE_STEP_UP_CORRELATION_HEADER,
  HARNESS_SCOPE_STEP_UP_CORRELATION_QUERY,
  buildCrossInstanceHarnessScopeStepUpMessage,
  normalizeHarnessScopeStepUpCorrelationId,
  publishHarnessScopeStepUp,
} from "../../utils/harness/harness-scope-step-up.js";
import { scopeStepUpInfoFromToolError } from "../../utils/insufficient-scope-step-up.js";
import { createRequestStreamFailureReporter } from "../../utils/stream-failure-reporter.js";
import { randomUUID } from "node:crypto";
import { isCallToolResultError } from "@mcpjam/sdk";
import { HARNESS_EVIDENCE_TURN_HEADER } from "../../utils/harness/mcp-config.js";
import {
  createConvexEvidenceTransport,
  createHarnessEvidenceClient,
  isHarnessEvidenceConfigured,
} from "../../utils/harness/harness-evidence-client.js";
import type { ToolCallEvidenceHook } from "../../services/mcp-http-bridge.js";
import { postStreamCancellation, replyToHarnessMcpPost } from "./harness-mcp-post-stream.js";

const harnessMcp = new Hono();

/** Per-request connect timeout for the authorized manager. */
const HARNESS_MCP_TIMEOUT_MS = 30_000;
/** Hard cap on the probe GET event-stream so a forgotten stream can't leak. */
const HARNESS_MCP_STREAM_MAX_MS = 10 * 60_000;
/** Lightweight fixed-window rate limit per (user, server). */
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 600;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const CROSS_INSTANCE_SCOPE_STEP_UP_DELIVERY_GRACE_MS = 1250;

function rateLimited(key: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    // Opportunistic prune so the map can't grow unbounded.
    if (rateBuckets.size > 5000) {
      for (const [k, b] of rateBuckets)
        if (now >= b.resetAt) rateBuckets.delete(k);
    }
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_MAX_PER_WINDOW;
}

/**
 * HEADER-ONLY (Phase 4 hardening): the token must arrive as
 * `X-MCPJam-Proxy-Token`. The old `?t=` query fallback is removed — tokens in
 * URLs leak into relay/edge/access logs. (The tunnel's own `?k=` secret is a
 * separate, edge-consumed credential and is untouched.)
 */
function readProxyToken(c: any): string | undefined {
  return c.req.header("x-mcpjam-proxy-token") || undefined;
}

function readScopeStepUpCorrelationId(c: any): string | undefined {
  return normalizeHarnessScopeStepUpCorrelationId(
    c.req.header(HARNESS_SCOPE_STEP_UP_CORRELATION_HEADER) ??
      c.req.query(HARNESS_SCOPE_STEP_UP_CORRELATION_QUERY)
  );
}

/**
 * The turn a proxied call belongs to.
 *
 * Bounded, and bounded because it is caller-supplied: it only ever selects a
 * turn WITHIN the iteration the token's verified claim already authorizes, so
 * the worst a wrong value can do is file a row under a turn of the same
 * iteration. Length-capped so a hostile sandbox cannot make the row's index
 * key arbitrarily large.
 */
function readEvidenceTurnId(c: any): string | undefined {
  const raw = c.req.header(HARNESS_EVIDENCE_TURN_HEADER);
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : undefined;
}

/**
 * Arm evidence capture for this request, or return `undefined` to leave the
 * bridge's hook inert.
 *
 * Three things must all be true, and each absence is a different, legitimate
 * case rather than an error: the token carries an AUTHORIZED eval scope (not
 * playground traffic), the harness named a turn, and this deployment can
 * actually reach the evidence routes. Anything else runs the proxy exactly as
 * it ran before evidence existed.
 */
function armToolCallEvidence(
  c: any,
  claims: { runId?: string; iterationId?: string },
  authenticatedTurnId?: string,
): ToolCallEvidenceHook | undefined {
  if (!claims.runId || !claims.iterationId) return undefined;
  const turnId = authenticatedTurnId ?? readEvidenceTurnId(c);
  if (!turnId) return undefined;
  if (!isHarnessEvidenceConfigured()) {
    // The run's mint said capture is on and this instance cannot write. Loud,
    // because a silent skip is the failure mode the whole protocol exists to
    // prevent: the turn would record nothing and read afterwards as a turn
    // that made no tool calls.
    logger.error(
      "[harness-mcp] evidence-scoped token but no evidence transport configured",
      undefined,
      { iterationId: claims.iterationId, turnId }
    );
    return undefined;
  }

  const client = createHarnessEvidenceClient({
    scope: {
      runId: claims.runId,
      iterationId: claims.iterationId,
      turnId,
    },
    transport: createConvexEvidenceTransport(),
  });

  // One request id per proxied HTTP request. JSON-RPC batches are rejected
  // upstream (`parseAndValidateJsonRpc`), so one request is one `tools/call`,
  // and this id is both the idempotency key for start/settle replays and the
  // join key from a trace span back to its evidence row.
  const requestId = randomUUID();
  const startedAtMs = Date.now();

  return {
    beforeExecute: async ({ serverId, toolName, arguments: args }) => {
      const recorded = await client.recordStart({
        requestId,
        serverId,
        toolName,
        arguments: args,
        startedAtMs,
      });
      // THE shared constant, not a copy: the evidence merge detects a
      // narrated refusal by this exact text, so a reworded local copy here
      // would silently kill detection with every test still green.
      return recorded
        ? { ok: true }
        : { ok: false, reason: EVIDENCE_UNAVAILABLE_MESSAGE };
    },
    afterExecute: async ({ outcome }) => {
      await client.recordSettlement({
        requestId,
        outcomeKind:
          outcome.kind === "error"
            ? "jsonrpc_error"
            : isCallToolResultError(outcome.result)
              ? "call_tool_error"
              : "success",
        // For a thrown failure, the bridge hands over the EXACT error member
        // of the envelope it responds with (message fallback chain,
        // `data.normalized` and all) — recorded verbatim, never
        // reconstructed, so the evidence of a failed call is what the
        // harness actually received.
        response:
          outcome.kind === "error"
            ? { error: outcome.errorEnvelope }
            : outcome.result,
        settledAtMs: Date.now(),
      });
    },
  };
}

async function handle(c: any) {
  if (c.req.query("native") === "1") return handleNativeForwarding(c);
  const serverId = c.req.param("serverId");

  // Token is REQUIRED here (unlike adapter-http's validate-when-present) — it
  // is the only auth on this route, and carries the delegated identity.
  //
  // A policied harness run sends the token SEALED (`mcpjps1.…`): the Convex
  // token enclosed by the run's resolved tool policy, so the sandbox cannot
  // strip the policy without losing the credential. Unsealing yields the inner
  // token, which still goes through the unchanged verifier — identity authority
  // stays Convex's. A bare token keeps today's path byte-for-byte.
  const presentedToken = readProxyToken(c);
  const sealed = unsealHarnessProxyToken(presentedToken, serverId);
  // A session envelope carries the lane's handle, not a turn's token: the live
  // turn and its bound policy come from the backend on every request.
  const sessionEnvelope = sealed?.session ? sealed : undefined;
  const boxGrant = c.req.header(SESSION_GRANT_HEADER) || undefined;
  const session = sessionEnvelope
    ? await authorizeSessionRequest(sessionEnvelope, serverId, boxGrant)
    : undefined;
  if (session instanceof Response) return session;
  const claims =
    session?.claims ??
    verifyHarnessProxyToken(sealed?.token ?? presentedToken, serverId);
  if (!claims || !claims.externalId || !claims.orgId) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const boundTurnId = session?.turnId ?? sealed?.scopeTurn;
  const correlationId = boundTurnId ?? readScopeStepUpCorrelationId(c);

  const turn = sealed?.turn;
  const checkTurn = turn
    ? () => authorizeProxyTurn(turn, claims)
    : sessionEnvelope && session
      ? () =>
          sameSessionTurn(sessionEnvelope, serverId, boxGrant, session.turnId)
      : undefined;
  const denied = turn ? await checkTurn?.() : undefined;
  if (denied) return denied;

  if (rateLimited(`${claims.userId}:${serverId}`)) {
    return c.json({ error: "Rate limited" }, 429);
  }

  // Armed once per REQUEST, not per call: JSON-RPC batches are rejected
  // upstream, so one request is one `tools/call`, and the request id this
  // holds is what makes start/settle replays idempotent.
  const evidenceHook = armToolCallEvidence(c, claims, session?.turnId);

  const method = c.req.method;

  // Optional GET server-stream: Claude Code opens it then (per Phase 0) closes
  // it. We have no persistent connection to relay from in this stateless route,
  // so return a minimal keep-alive event-stream and clean up on disconnect.
  if (method === "GET" || method === "HEAD") {
    if (method === "HEAD") {
      return c.body(null, 200, { "Content-Type": "text/event-stream" });
    }
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let killAt: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer) clearInterval(timer);
      if (killAt) clearTimeout(killAt);
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`: ok\n\n`));
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: keepalive\n\n`));
          } catch {}
        }, 15000);
        // Hard cap: never hold the stream open indefinitely.
        killAt = setTimeout(() => {
          cleanup();
          try {
            controller.close();
          } catch {}
        }, HARNESS_MCP_STREAM_MAX_MS);
      },
      cancel() {
        cleanup();
      },
    });
    return c.body(stream as any, 200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
  }

  if (method !== "POST") {
    return c.json({ error: "Unsupported request" }, 400);
  }

  // Malformed payloads must NOT fall through to the notification → 202 path
  // (the bridge treats a missing method as a notification): a garbage body
  // acknowledged as "Accepted" looks like a delivered message to the harness.
  // Shared with the local MCP proxy (`http-adapters`) via the bridge helper.
  const validation = await parseAndValidateJsonRpc(() => c.req.json());
  if (!validation.ok) {
    return c.json(validation.response, validation.status as 400);
  }
  const body = validation.body;
  // The harness's own relayed listens, by its request id, for this caller: the
  // token it presents, so two runs' clients (each naming its first listen
  // `listen:0`) never share a key unless they share a token.
  const listenCaller = [
    claims.userId,
    serverId,
    createHash("sha256")
      .update(presentedToken ?? "")
      .digest("base64url"),
  ].join("|");
  const listenKey = (id: unknown) => `${listenCaller}|${JSON.stringify(id)}`;
  if (body.method === "notifications/cancelled") {
    const requestId = (body as { params?: { requestId?: unknown } }).params
      ?.requestId;
    if (isJsonRpcId(requestId) && cancelRelayedListen(listenKey(requestId))) {
      return c.body("Accepted", 202);
    }
  }
  // A session client cancels with a separate request; it stops the call only
  // where that call runs.
  const cancelled = session ? cancelledRequestId(body) : undefined;
  if (session && cancelled !== undefined) {
    cancelSessionCall(session.laneId, serverId, cancelled);
    return c.body("Accepted", 202);
  }
  const run = async (streamSignal?: AbortSignal) => {
    const call =
      session &&
      body.method &&
      (typeof body.id === "string" || typeof body.id === "number")
        ? trackSessionCall(session.laneId, serverId, body.id)
        : undefined;

    // Rebuild the user's authorized connection server-side via the acting-as
    // service-token exchange (no browser bearer in the sandbox). Convex baked the
    // verified identity into the token; Convex also access-checked the server at
    // mint time, so membership authorization here is the project-ownership path.
    const caller: ManagerCallerContext = {
      authMethod: "workos_api_key",
      workosUserId: claims.externalId,
      mcpjamOrganizationId: claims.orgId,
    };

    try {
      // An eval's iteration may have replies for a server that asks; they are
      // read here, before the connection that declares the capability.
      const pinnedReplies =
        claims.runId && claims.iterationId
          ? await loadPinnedInputAnswers({
              runId: claims.runId,
              iterationId: claims.iterationId,
              proxyToken: sealed?.token ?? presentedToken,
              serverId,
            })
          : [];
      const inputAnswers = pinnedReplies.length
        ? createInputAnswerResolver({ answers: pinnedReplies })
        : undefined;
      const createAuthorized = async () => {
        const input = inputAnswers ? undefined : await createHarnessMcpInput({
          chatSessionId: sealed?.chatSessionId, capabilities: sealed?.profile?.clientCapabilities,
          serverId, projectId: claims.projectId, externalId: claims.externalId, organizationId: claims.orgId,
        });
        try {
          const created = await createAuthorizedManager(
            caller, "", claims.projectId, [serverId],
            sealed?.profile?.timeout ?? HARNESS_MCP_TIMEOUT_MS,
            undefined, sealed?.profile?.clientCapabilities,
            {
              ...(sealed?.profile ? { initializePins: sealed.profile } : {}),
              ...(sealed?.swarmMcpTraffic ? {
                swarmMcpTraffic: sealed.swarmMcpTraffic,
                ...(sealed.swarmMcpTraffic.connectionId
                  ? { connectionIds: { [serverId]: sealed.swarmMcpTraffic.connectionId } }
                  : {}),
              } : {}),
              ...(inputAnswers ? { inputAnswers } : {}),
              ...harnessMcpInputOptions(input),
            // Per-server XAA works on the harness proxy (configured servers
            // mint instead of 500ing). KNOWN LIMITATION: the host's
            // enterprise-managed POLICY is NOT enforced here — the harness
            // token's claims carry projectId/serverId but not the host, so an
            // unconfigured `auto` server on a policy host takes the discover
            // ladder in a harness turn instead of 409ing. Fix by threading the
            // host policy (or hostId) into the harness token claims.
            xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
            // Publish the sandbox's MCP traffic into the in-process rpc-log bus
            // so a live harness turn ON THIS INSTANCE can forward it into the
            // Playground Logs panel (see bridgeHarnessRpcLogsToCollector), and
            // the local-mode Logs SSE/buffer sees it too. Observation-only —
            // never affects the proxy result: the bus isolates subscribers, and
            // this guard is the belt-and-suspenders so no logging failure can
            // reach the RPC try/catch below.
            //
            // COMP-21: ALSO enqueue the frame to the shared Convex sink (batched,
            // best-effort) so a turn streaming from ANOTHER instance can pull it —
            // cross-instance fan-in on the scaled hosted plane. The enqueue never
            // throws to here (own try/catch inside), and the sink no-ops when
            // Convex isn't configured (single-instance / self-hosted).
            rpcLogger: ({ direction, message, serverId: sid }) => {
              const timestamp = new Date().toISOString();
              try {
                rpcLogBus.publish({
                  serverId: sid,
                  direction,
                  timestamp,
                  message,
                });
              } catch (error) {
                logger.warn(
                  `[harness-mcp] rpc log publish failed serverId=${sid}: ${
                    error instanceof Error ? error.message : error
                  }`,
                );
              }
              enqueueHarnessRpcLog({
                serverId: sid,
                projectId: claims.projectId,
                organizationId: claims.orgId,
                direction,
                loggedAt: timestamp,
                message,
              });
            },
            // The header half of the same traffic, onto the same bus. Without
            // this a harness turn's Logs panel shows frames and no headers,
            // which from 2026-07-28 is the half that explains a
            // `-32020 HeaderMismatch`. Same observation-only contract as
            // `rpcLogger`: guarded, and a failure can never reach the RPC.
            //
            // NOT enqueued to the Convex sink: that shape carries JSON-RPC
            // frames only, so cross-instance harness turns still get frames
            // without headers. Widening the sink is a backend change; this at
            // least closes the same-instance case rather than leaving the bus
            // branch unexercised.
            httpLogger: (exchange) => {
              try {
                rpcLogBus.publish({
                  kind: "http",
                  serverId: exchange.serverId,
                  timestamp: new Date().toISOString(),
                  exchange,
                });
              } catch (error) {
                logger.warn(
                  `[harness-mcp] http log publish failed serverId=${
                    exchange.serverId
                  }: ${error instanceof Error ? error.message : error}`,
                );
              }
            },
          },
        );
          const manager = "manager" in created ? created.manager : created;
          if ("serverNamesById" in created) {
            input?.setServerNames(created.serverNamesById);
          }
          return { manager, authorized: created, dispose: input?.dispose };
        } catch (error) {
          await input?.dispose();
          throw error;
        }
      };
      const turnKey =
        turn || session
          ? [
              claims.userId,
              claims.projectId,
              serverId,
              session?.turnId ?? JSON.stringify(turn),
              JSON.stringify(sealed?.profile ?? null),
              JSON.stringify(sealed?.swarmMcpTraffic ?? null),
              sealed?.chatSessionId ?? "",
            ].join("|")
          : undefined;
      if (body.method === LISTEN_METHOD && isJsonRpcId(body.id)) {
        const { manager, dispose } = await createAuthorized();
        const refused = await checkTurn?.();
        if (refused) {
          await dispose?.();
          await manager.disconnectAllServers();
          return refused;
        }
        return c.body(
          relayListenStream({
            id: body.id,
            params: (body as { params?: unknown }).params,
            serverId,
            manager,
            managerScope: "dedicated",
            caller: listenCaller,
            cancelKey: listenKey(body.id),
            maxMs: HARNESS_MCP_STREAM_MAX_MS,
            ...(turnKey ? { onChange: () => discardTurnManager(turnKey) } : {}),
            ...(checkTurn
              ? { stillAuthorized: async () => (await checkTurn()) === undefined }
              : {}),
            onEnd: () => {
              void dispose?.();
              void manager.disconnectAllServers().catch((error: unknown) =>
                logger.debug("[harness-mcp] relayed listen: disconnect failed", {
                  error: error instanceof Error ? error.name : "unknown",
                }),
              );
            },
          }),
          200,
          {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        );
      }
      const onManager = async <T>(
        fn: (manager: MCPClientManager, connection?: TurnConnection) => Promise<T>,
      ) => {
        if (turnKey) return withTurnManager(turnKey, createAuthorized, fn);
        const { authorized, dispose } = await createAuthorized();
        try {
          return await withManager(Promise.resolve(authorized), fn);
        } finally {
          await dispose?.();
        }
      };
      const response = await onManager(
        async (manager, connection) => {
          // Connecting to a slow server can outlive the message that requested
          // it, and a request on the turn's reused connection was first checked
          // before its body arrived. Checked again here, just before it runs.
          const refused = await checkTurn?.();
          if (refused) return refused;
          streamSignal?.throwIfAborted();
          // Enforce `toolPolicy` BEFORE the bridge: a denied call must never
          // reach `executeTool`. Only `tools/call` is gated, `tools/list` stays
          // unfiltered, and a block is a success envelope carrying the marker —
          // see `harness-proxy-policy-enforcement.ts`.
          if (sealed) {
            const block = evaluateHarnessProxyToolPolicy({
              body,
              policyServerId: serverId,
              policy: sealed.policy,
              hasServer: (id) => manager.hasServer(id),
            });
            if (block) {
              logger.info(
                `[harness-mcp] tool policy blocked serverId=${serverId} tool=${block.marker.toolName} reason=${block.marker.reason}`,
              );
              // Report the refusal to the RUN, not just to the model: the harness
              // adapter flattens this result's content blocks to a bare string, so
              // the `_meta` marker cannot be the accounting mechanism. The proxy
              // knows it blocked — deliver that on the same channel a
              // cross-instance scope step-up uses, correlated by the turn id every
              // generated `.mcp.json` entry already carries.
              const event: HarnessPolicyBlockEvent = {
                serverId,
                toolName: block.marker.toolName,
                reason: block.marker.reason,
                classification: block.marker.classification,
                at: Date.now(),
              };
              const deliveredLocally = publishHarnessPolicyBlock(
                correlationId,
                event,
              );
              if (
                !deliveredLocally &&
                correlationId &&
                isRpcLogSinkConfigured()
              ) {
                const relay = buildCrossInstanceHarnessPolicyBlockMessage(
                  correlationId,
                  event,
                );
                if (relay) {
                  enqueueHarnessRpcLog({
                    serverId,
                    projectId: claims.projectId,
                    organizationId: claims.orgId,
                    direction: "receive",
                    loggedAt: new Date().toISOString(),
                    message: relay,
                  });
                  // Flush now rather than on the ~1s batch timer: the turn may
                  // finish before a batched frame would ever be written.
                  await flushHarnessRpcLogs();
                }
              }
              return block.response;
            }
          }
          const isToolCall = body.method === "tools/call";
          const liveness =
            isToolCall && checkTurn ? watchProxyTurn(checkTurn) : undefined;
          const modernStream = postStreamCancellation(c, streamSignal);
          const signals = [liveness?.signal, call?.signal, modernStream].filter(
            (signal): signal is AbortSignal => signal !== undefined,
          );
          const signal = signals.length ? AbortSignal.any(signals) : undefined;
          const dispatch = () => handleJsonRpc(serverId, body, manager, "adapter", {
            signal, toolCallTimeoutMs: sealed?.toolCallTimeoutMs,
            caseApproval: proxyCaseToolApproval(sealed, claims, boundTurnId),
            ...(boundTurnId ? { proxyDenialScope: { plane: "hosted", turnId: boundTurnId } } : {}),
            respectToolCancellationPolicy: true,
            downstreamProtocolVersion: downstreamProtocolVersionOf(body),
            // This request's manager is still connecting: answer the handshake
            // from the server's real connection, not a stand-in. The listen
            // relay above is what keeps a 2026-07-28 handshake from stalling.
            awaitConnect: true,
            // Inert unless this token carries an authorized eval scope AND the
            // harness named a turn — so playground traffic and capture-off runs
            // pay nothing and behave identically.
            ...(evidenceHook ? { toolCallEvidence: evidenceHook } : {}),
            // Bridge failures answer 200 with a JSON-RPC error envelope —
            // invisible to http.request.failed; this is their typed record.
            failureReporter: createRequestStreamFailureReporter(c, "harness-mcp"),
            onToolCallError: async (context) => {
              const info = scopeStepUpInfoFromToolError(context);
              if (!info) return;
              const event = {
                ...info,
                ...(boundTurnId ? { boundTurnId } : {}),
                ...(context.claudeToolUseId ? { claudeToolUseId: context.claudeToolUseId } : {}),
                ...(context.toolName ? { toolName: context.toolName } : {}),
                ...(Object.prototype.hasOwnProperty.call(context, "toolInput")
                  ? { toolInput: context.toolInput }
                  : {}),
              };
              const deliveredLocally = publishHarnessScopeStepUp(
                correlationId,
                event,
              );
              if (
                deliveredLocally ||
                !correlationId ||
                !isRpcLogSinkConfigured()
              ) {
                return;
              }

              const relay = buildCrossInstanceHarnessScopeStepUpMessage(
                correlationId,
                event,
              );
              if (!relay) return;
              enqueueHarnessRpcLog({
                serverId,
                projectId: claims.projectId,
                organizationId: claims.orgId,
                direction: "receive",
                loggedAt: new Date().toISOString(),
                message: relay,
              });
              await flushHarnessRpcLogs();
              // The live turn polls once per second. Hold only this actionable
              // error response briefly so the remote replica can suspend before
              // the harness sees a failure and asks the model to narrate it.
              await new Promise((resolve) =>
                setTimeout(
                  resolve,
                  CROSS_INSTANCE_SCOPE_STEP_UP_DELIVERY_GRACE_MS,
                ),
              );
            },
          });
          const resolver = inputAnswerResolverOf(manager);
          const params = body.params as { name?: unknown } | undefined;
          const tool = body.method === "tools/call" && typeof params?.name === "string"
            ? params.name
            : undefined;
          const reqSignal = streamSignal ?? c.req.raw.signal;
          const inputSignal =
            signal && reqSignal
              ? AbortSignal.any([signal, reqSignal])
              : signal ?? reqSignal;
          try {
            const runDispatch = () =>
              withHarnessMcpInputSignal(inputSignal, dispatch);
            const reply = resolver && tool
              ? await withInputAnswerResolverScope(resolver, () =>
                  withToolCallScope({ tool, serverId }, runDispatch),
                )
              : await runDispatch();
            // A failed request may have lost the upstream session; the next one
            // builds the turn's connection again.
            if (connection && reply && "error" in reply) connection.discard();
            return reply;
          } finally {
            liveness?.stop();
          }
        },
      );
      if (response instanceof Response) return response;
      // The upstream tool can settle before the revocation check. Recheck before replying.
      const finished = await checkTurn?.();
      if (finished) return finished;
      return response;
    } catch (e: any) {
      // Report the real cause server-side (classified — the old bare
      // logger.error paged Sentry unconditionally), but NEVER leak internal
      // exception text to the sandbox — return a generic JSON-RPC error so the
      // client can recover. HTTP status stays 200, so this reporter call is
      // the failure's only typed record.
      try {
        createRequestStreamFailureReporter(c, "harness-mcp")({
          message: `[harness-mcp] proxy error serverId=${serverId}`,
          error: e,
          source: "web.harness-mcp.proxy",
          hop: "user_server_hop",
          transport: "rpc_envelope",
          // The masked response below is always a -32000; carry it so these
          // stay queryable alongside the bridge's own failures.
          errorCode: "-32000",
          context: { serverId },
        });
      } catch {
        // Telemetry must never change the masked response.
      }
      return {
          jsonrpc: "2.0",
          id: body?.id ?? null,
          error: { code: -32000, message: "harness proxy error" },
      };
    } finally {
      call?.done();
    }
  };
  return replyToHarnessMcpPost(c, body, { sealed, evalRun: claims.runId }, run);
}

harnessMcp.all("/:serverId", handle);
harnessMcp.all("/:serverId/*", handle);

export { harnessMcp };
