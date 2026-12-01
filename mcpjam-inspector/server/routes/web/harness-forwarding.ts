import { recordHostedTask } from '../../services/hosted-task-registry.js';
import { getConvexBearerForDelegation } from '../../utils/v1-convex-token.js';
import { forwardingExecutionContext } from '../../utils/harness/forwarding/execution-context.js';
import type { Context } from "hono";
import { Hono } from "hono";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { makeFunctionReference } from "convex/server";
import { createAuthorizedManager } from "./auth.js";
import { createConvexClient } from "../v1/convex-client.js";
import { unsealHarnessProxyToken } from "../../utils/harness/harness-proxy-policy-seal.js";
import {
  createExecutionControl,
  ExecutionControlError,
  forwardingOwnerSchema,
} from "../../utils/harness/forwarding/execution-control.js";
import { executeForwardedOperation } from "../../utils/harness/forwarding/execution-gate.js";
import {
  forwardingApproval,
  readExecutionInput,
} from "../../utils/harness/forwarding/approval.js";
import { forwardNativeMcp } from "../../utils/harness/forwarding/native-transport.js";
import { createNativeRpcLogger } from "../../utils/harness/forwarding/native-rpc-logs.js";
import {
  nativeToolCallId,
  withoutHostCorrelation,
} from "../../utils/harness/forwarding/native-results.js";
import { nativeApprovalResponse } from "../../utils/harness/forwarding/native-approval-response.js";
import {
  cancelledRequestId,
  parseNativeMessage,
  readNativeBody,
  NativeWireError,
} from "../../utils/harness/forwarding/native-wire.js";
import { sessionForwardingContext } from "../../utils/harness/forwarding/session-forwarding.js";
import { readForwardingApprovalId } from "@/shared/forwarding-approval";
import {
  toolApprovalClaimKey,
  verifyToolApprovalId,
} from "../../utils/tool-approval-token.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { forwardingInputHost } from "../../utils/harness/forwarding/owned-input.js";
import { createForwardingMrtrGate } from "../../utils/harness/forwarding/mrtr-gate.js";
import {
  enhancedMcpResponse,
  enhancedToolPolicy,
} from "../../utils/harness/forwarding/enhanced-mcp.js";

const contextSchema = z
  .object({
    owner: forwardingOwnerSchema,
    turnId: z.string().min(1).max(512),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    delivery: z.enum(["native", "bridge"]).optional(),
    correlationKey: z.string().min(1).max(512).optional(),
  })
  .strict();
/** A session envelope names the lane's owner; its turn comes from the grant. */
type ForwardingContext = Omit<z.infer<typeof contextSchema>, "turnId"> & {
  session?: true;
};
const userSchema = z.object({ _id: z.string() });
const userQuery = makeFunctionReference<"query">("users:getCurrentUser");

export async function handleNativeForwarding(c: Context): Promise<Response> {
  try {
    if (process.env.HARNESS_NATIVE_FORWARDING !== "true")
      return c.json({ error: "Native forwarding is unavailable." }, 404);
    const serverId = c.req.param("serverId");
    if (!serverId) return c.json({ error: "Server required." }, 400);
    const sealed = unsealHarnessProxyToken(
      c.req.header("x-mcpjam-forwarding-context"),
      serverId,
    );
    if (!sealed) return c.json({ error: "Unauthorized" }, 401);
    const session = sealed.session
      ? sessionForwardingContext(sealed, serverId)
      : undefined;
    const context: ForwardingContext | undefined = sealed.session
      ? session && { ...session, session: true }
      : contextSchema.parse(JSON.parse(sealed.token));
    if (!context || context.owner.serverId !== serverId)
      return c.json({ error: "Unauthorized" }, 401);
    const accountId = context.owner.connectionId ?? `server:${serverId}`;
    const header = `x-mcpjam-forwarding-${createHash("sha256")
      .update(JSON.stringify([serverId, accountId]))
      .digest("hex")
      .slice(0, 40)}`;
    const token = c.req.header(header);
    if (!token) return c.json({ error: "Unauthorized" }, 401);
    const control = createExecutionControl({ owner: context.owner, token });
    const caller = await control.authorize();
    if (caller.policyDigest !== context.policyDigest)
      return c.json(
        { error: "The forwarded tool policy is no longer current." },
        409,
      );
    const allowed = (process.env.HARNESS_FORWARDING_ORGANIZATION_IDS ?? "")
      .split(",")
      .map((id) => id.trim());
    if (!allowed.includes(caller.organizationId))
      return c.json({ error: "Native forwarding is unavailable." }, 403);
    const raw =
      c.req.method === "POST" ? await readNativeBody(c.req.raw) : undefined;
    const message =
      raw === undefined
        ? undefined
        : parseNativeMessage(raw, c.req.raw.headers);
    // A native suite can only open this endpoint after the model broker admits
    // its bounded run owner. Methods with a JSON-RPC id use the durable claim
    // below. The initialized notification is the sole one-way discovery frame.
    if (context.owner.kind === "run" && context.owner.owner.kind === "eval") {
      if (context.delivery !== "native" ||
          caller.turnId !== ("turnId" in context ? context.turnId : undefined)) {
        return c.json({ error: "The suite's native turn is no longer current." }, 403);
      }
      // Streamable HTTP clients probe for a standalone SSE stream. The suite
      // accepts only request-bound traffic and never opens that upstream stream.
      if (c.req.method !== "POST") return c.body(null, 405, { Allow: "POST" });
      if (!message?.method ||
          (typeof message.id !== "string" && typeof message.id !== "number" &&
            (message.method !== "notifications/initialized" || message.id !== undefined))) {
        return c.json({ error: "This operation is outside the suite’s approved native route." }, 403);
      }
    }
    let waitingForInput = () => {};
    const input =
      context.delivery === "bridge"
        ? await forwardingInputHost({
            ...caller,
            serverId,
            capabilities: sealed.profile?.clientCapabilities,
            signal: c.req.raw.signal,
            credential: {
              externalId: caller.externalId,
              organizationId: caller.organizationId,
            },
            onInput: () => waitingForInput(),
          })
        : undefined;
    const authorized = await createAuthorizedManager(
      {
        authMethod: "workos_api_key",
        workosUserId: caller.externalId,
        mcpjamOrganizationId: caller.organizationId,
      },
      "",
      caller.projectId,
      [serverId],
      sealed.profile?.timeout ?? 300_000,
      undefined,
      context.delivery === "bridge"
        ? sealed.profile?.clientCapabilities
        : undefined,
      {
        lazyConnect: true,
        ...(input ? { elicitationCallback: input.host.callback } : {}),
        ...(context.delivery === "bridge" && sealed.profile
          ? { initializePins: sealed.profile }
          : {}),
        rpcLogger:
          context.delivery === "bridge"
            ? createNativeRpcLogger({
                owner: context.owner,
                turnId: caller.turnId,
                projectId: caller.projectId,
                organizationId: caller.organizationId,
              })
            : undefined,
        ...(context.owner.connectionId
          ? { connectionIds: { [serverId]: context.owner.connectionId } }
          : {}),
      },
    );
    return await nativeApprovalResponse({
      rpcId: message?.id,
      signal: c.req.raw.signal,
      onError: reportNativeFailure,
      run: async (waiting, signal) => {
        waitingForInput = waiting;
        try {
          const config = authorized.authorizedServerConfigs?.[serverId];
          if (
            !config ||
            !("url" in config) ||
            config.preferSSE ||
            !config.baseFetch ||
            authorized.authenticatedUserId !== caller.userId
          )
            throw new Error("Native endpoint is unavailable.");
          if (context.delivery === "bridge") {
            if (!sealed.profile)
              throw new Error("Enhanced profile is unavailable.");
            if (input)
              authorized.manager.setMrtrInputCollector(
                serverId,
                input.host.collectMrtrForServer(serverId),
                {
                  aroundLeg: createForwardingMrtrGate({
                    control,
                    approval: forwardingApproval(
                      control,
                      context.owner,
                      caller.projectId,
                    ),
                    policy: sealed.policy,
                    turnId: caller.turnId,
                    policyDigest: context.policyDigest,
                    expiresAt: caller.expiresAt,
                    signal,
                  }),
                },
              );
            await authorized.manager.connectToServer(serverId, config, {
              signal,
            });
          }
          const approval = forwardingApproval(
            control,
            context.owner,
            caller.projectId,
          );
          const readProjectionResource = async ({ uri }: { uri: string }) => {
            const rpcId = randomUUID();
            return executeForwardedOperation({
              control,
              signal,
              approval,
              operation: {
                invocationKey: randomUUID(),
                turnId: caller.turnId,
                policyDigest: context.policyDigest,
                rpcId,
                method: "resources/read",
                params: { uri },
                paramsPresent: true,
                expiresAt: caller.expiresAt,
                policy: sealed.policy,
              },
              dispatch: async (settle) => {
                const result = await authorized.manager.readResource(
                  serverId,
                  { uri },
                  { signal },
                );
                await settle({
                  outcome: "success",
                  resultJson: JSON.stringify({
                    jsonrpc: "2.0",
                    id: rpcId,
                    result,
                  }),
                });
                return result;
              },
            });
          };
          // MCPJam stamped its own correlation key on the request; the server
          // gets it without that key, whichever route carries it.
          const forwarded =
            raw === undefined
              ? { body: raw, message }
              : withoutHostCorrelation(
                  { body: raw, message },
                  context.correlationKey,
                );
          const send = (
            settle?: Parameters<typeof forwardNativeMcp>[0]["settle"],
          ) =>
            context.delivery === "bridge"
              ? enhancedMcpResponse({
                  manager: authorized.manager,
                  serverId,
                  message: forwarded.message,
                  signal,
                  respectVisibility:
                    sealed.profile?.respectToolVisibility !== false,
                  settle,
                  ...(sealed.profile?.taskMode === "expose" ? { tasks: {
                    mode: "expose" as const, surface: "chat" as const, scope: caller.projectId,
                    resolveIdentity: () => ({serverId, connectionId: context.owner.connectionId}),
                    onTaskCreated: async (event) => {
                      const sourceExecutionId = forwardingExecutionContext.getStore()?.executionId;
                      if (!sourceExecutionId) throw new Error("Task execution evidence is unavailable");
                      await recordHostedTask({...event, sourceExecutionId}, {
                        bearer: await getConvexBearerForDelegation(caller.externalId, caller.organizationId),
                        projectId: caller.projectId,
                      });
                    },
                  }} : {}),
                  modelOutput: {
                    modelVisibleMcpToolResults:
                      sealed.profile?.modelVisibleMcpToolResults,
                    readResource: readProjectionResource,
                  },
                })
              : forwardNativeMcp({
                  url: String(config.url),
                  serverId,
                  request: c.req.raw,
                  signal,
                  ...forwarded,
                  trustedHeaders: config.requestInit?.headers,
                  fetch: config.baseFetch!,
                  onUnauthorized: config.onUnauthorized,
                  settle,
                  rpcLogger: createNativeRpcLogger({
                    owner: context.owner,
                    turnId: caller.turnId,
                    projectId: caller.projectId,
                    organizationId: caller.organizationId,
                  }),
                });
          if (
            !message?.method ||
            (typeof message.id !== "string" && typeof message.id !== "number")
          ) {
            // A cancelled request must never run here, even if it is still
            // waiting or has not arrived yet; the server still gets the cancel.
            const cancelled = cancelledRequestId(message);
            if (cancelled !== undefined)
              await control
                .cancel(caller.turnId, cancelled)
                .catch(reportNativeFailure);
            return await send();
          }
          const policy =
            context.delivery === "bridge"
              ? await enhancedToolPolicy(
                  authorized.manager,
                  serverId,
                  message,
                  sealed.policy,
                  sealed.profile?.respectToolVisibility !== false,
                  signal,
                )
              : sealed.policy;
          return await executeForwardedOperation({
            control,
            operation: {
              invocationKey: randomUUID(),
              // A session envelope's requests name their call only where the
              // runtime stamps one (Cursor CLI's name none).
              ...(message.method === "tools/call" &&
              (!context.session || context.correlationKey)
                ? { nativeToolCallId: nativeToolCallId(message.params, context.correlationKey) }
                : {}),
              turnId: caller.turnId,
              policyDigest: context.policyDigest,
              rpcId: message.id,
              method: message.method,
              params: message.params,
              paramsPresent: Object.hasOwn(message, "params"),
              expiresAt: caller.expiresAt,
              policy,
            },
            approval: {
              ...approval,
              ask: (request) => {
                waiting();
                return approval.ask(request);
              },
            },
            signal,
            dispatch: (settle) => send(settle),
          });
        } finally {
          await input?.dispose();
          await authorized.manager.disconnectAllServers();
        }
      },
    });
  } catch (error) {
    reportNativeFailure(error);
    return c.json(
      { error: "The forwarded MCP request could not complete." },
      error instanceof NativeWireError ? 400 : 409,
    );
  }
}

function reportNativeFailure(error: unknown) {
  if (!(error instanceof NativeWireError) && !(error instanceof z.ZodError))
    reportRouteFailure(
      "Native MCP forwarding failed",
      new Error(
        error instanceof ExecutionControlError
          ? [error.code, error.reason].filter(Boolean).join(":") :
        error instanceof Error ? error.name : "Unknown forwarding failure",
      ),
      { source: "web.harness-forwarding", hop: "user_server_hop" },
    );
}

export const harnessForwardingApprovals = new Hono();
harnessForwardingApprovals.post("/approval", async (c) => {
  try {
    const body = z
      .object({
        id: z.string().max(8192),
        approved: z.boolean(),
        cancelled: z.literal(true).optional(),
      })
      .strict()
      .refine((value) => !(value.cancelled && value.approved))
      .parse(JSON.parse(await readNativeBody(c.req.raw, 10_000)));
    const tag = readForwardingApprovalId(body.id);
    if (!tag) return c.json({ error: "Invalid approval." }, 400);
    const owner = forwardingOwnerSchema.parse(tag.owner);
    const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!bearer) return c.json({ error: "Unauthorized" }, 401);
    const user = userSchema.parse(
      await createConvexClient(bearer).query(userQuery, {}),
    );
    if (user._id !== owner.userId)
      return c.json({ error: "Unauthorized" }, 403);
    const control = createExecutionControl({ owner });
    const row = await control.approvalContext(tag.executionId);
    const input = await readExecutionInput(row);
    const params =
      input.value && typeof input.value === "object" ? input.value : {};
    const toolName =
      "name" in params && typeof params.name === "string" ? params.name : "";
    const nonceHash = toolApprovalClaimKey(tag.approvalId);
    if (
      row.approval?.approvalId !== tag.approvalId ||
      !nonceHash ||
      nonceHash !== row.approval.nonceHash ||
      !verifyToolApprovalId({
        approvalId: tag.approvalId,
        call: { toolCallId: tag.executionId, toolName, input },
        binding: {
          subject: `forwarding:${owner.userId}`,
          projectId: row.authority.projectId,
          chatSessionId:
            owner.kind === "chat" ? owner.harnessSessionId : owner.sandboxRowId,
        },
      }).ok
    )
      return c.json({ error: "Invalid approval." }, 403);
    const decision = body.cancelled
      ? "cancelled"
      : body.approved
        ? "approved"
        : "denied";
    const result = await control.answerApproval(
      tag.executionId,
      nonceHash,
      decision,
    );
    if (result.state !== decision)
      return c.json({ error: "This approval is no longer available." }, 409);
    return c.json({ ok: true });
  } catch (error) {
    if (!(error instanceof NativeWireError) && !(error instanceof z.ZodError))
      reportRouteFailure(
        "Forwarding approval failed",
        new Error(
          error instanceof Error ? error.name : "Unknown approval failure",
        ),
        { source: "web.harness-forwarding.approval", hop: "mcpjam_internal" },
      );
    return c.json({ error: "This approval is no longer available." }, 409);
  }
});
