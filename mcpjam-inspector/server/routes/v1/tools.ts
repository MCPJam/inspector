import { type Context, Hono } from "hono";
import { z } from "zod";
import { getManagerConnections } from "../../utils/mcp-connections.js";
import { accountAnswer, accountScope, callAccountsBackend } from "./server-account-backend.js";
import { toolsExecuteSchema, toolsListSchema } from "../web/auth.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { operationKeyMeta } from "@mcpjam/sdk/mocks";
import { listTools } from "../../utils/route-handlers.js";
import { runV1ServerOp } from "./adapter.js";
import { v1PageJson, v1Resource } from "./envelope.js";
import {
  connectionEffectiveAuth,
  toolResultAuthChallengeEnvelope,
} from "../../utils/connection-effective-auth.js";
import { projectAuthChallenge } from "../../utils/hosted-upstream-projection.js";

const tools = new Hono();

// POST /v1/projects/:projectId/servers/:serverId/tools
// List the server's tools. Wraps the same listTools core as /api/web/tools/list,
// projecting the MCP result into the canonical { items, nextCursor? } page.
// (The inspector-only toolsMetadata/tokenCount enrichments are intentionally
// dropped at the public boundary.)
tools.post("/projects/:projectId/servers/:serverId/tools", async (c) =>
  runV1ServerOp(
    c,
    toolsListSchema,
    (manager, body) => listTools(manager, body),
    (ctx, result: { tools?: unknown[]; nextCursor?: string }) =>
      v1PageJson(ctx, result.tools ?? [], result.nextCursor)
  )
);

const accountRef = z.string().trim().min(1);
const toolCallSchema = toolsExecuteSchema.safeExtend({ account: accountRef.optional() });
const selectedToolCallSchema = toolsExecuteSchema.safeExtend({ account: accountRef });
const accountUnavailable =
  "The tool didn't run. Reconnect the selected account or choose another account for this server.";

// POST /v1/projects/:projectId/servers/:serverId/tools/call
// Execute a tool and return the MCP CallToolResult plus additive durationMs.
// Tool-level failures (result.isError === true) are successful calls — the
// server answered; only transport/auth errors flow through the v1 error
// envelope. Mirrors /api/web/tools/execute, including the hosted task
// restriction.
tools.post("/projects/:projectId/servers/:serverId/tools/call", (c) =>
  callTool(c, toolCallSchema),
);
tools.post("/projects/:projectId/servers/:serverId/tools/call-with-account", (c) =>
  callTool(c, selectedToolCallSchema),
);

function callTool(c: Context, schema: typeof toolCallSchema | typeof selectedToolCallSchema) {
  let selectedId: string | undefined;
  return runV1ServerOp(
    c,
    schema,
    async (manager, body) => {
      // Both task opt-ins are refused here: the public API contract is a
      // separate decision from the hosted UI's, so /api/v1 stays task-free
      // even though hosted /web now allows them.
      if (body.taskOptions || body.allowTaskResult) {
        throw new WebRouteError(
          400,
          ErrorCode.FEATURE_NOT_SUPPORTED,
          "Task-augmented tool execution is not supported on /api/v1"
        );
      }
      if (body.account !== undefined) {
        // A server using another auth method can ignore the requested set.
        const method = connectionEffectiveAuth(manager, body.serverId);
        if (method !== "oauth" && method !== "discover") {
          throw new WebRouteError(
            409,
            ErrorCode.CONFLICT,
            "This server doesn't use OAuth accounts. Leave out account or choose a different server.",
          );
        }
        const group = getManagerConnections(manager)?.[body.serverId];
        if (
          !selectedId ||
          group?.length !== 1 ||
          group[0].key !== body.serverId ||
          group[0].connectionId !== selectedId
        ) {
          throw new WebRouteError(409, ErrorCode.CONFLICT, accountUnavailable);
        }
      }
      const startedAt = Date.now();
      // A mock reads the key from the request's `_meta`; any other server ignores it.
      const result = body.operationKey
        ? await manager.executeTool(body.serverId, body.toolName, body.parameters, {
            metadata: operationKeyMeta(body.operationKey),
          })
        : await manager.executeTool(body.serverId, body.toolName, body.parameters);
      const durationMs = Math.max(0, Date.now() - startedAt);
      // Additive sibling on the MCP CallToolResult. `v1Resource` returns the
      // object verbatim, so agents can read latency without a second hop.
      if (result && typeof result === "object" && !Array.isArray(result)) {
        const record = result as Record<string, unknown>;
        // A ChatGPT-style sign-in challenge (`_meta["mcp/www_authenticate"]`
        // on an `isError` result), parsed and stamped with the connection's
        // effective auth method, reduced like every relayed answer. Additive,
        // and never shadowing a server field of the same name.
        const authChallenge = projectAuthChallenge(
          toolResultAuthChallengeEnvelope(
            result,
            connectionEffectiveAuth(manager, body.serverId)
          )
        );
        // Never shadow the server's own field. `CallToolResult` allows extra
        // keys, so a server may already report a `durationMs` of its own —
        // overwriting it would destroy upstream data to report our copy of
        // roughly the same number.
        return {
          ...record,
          ...("durationMs" in record ? {} : { durationMs }),
          ...(authChallenge && !("authChallenge" in record)
            ? { authChallenge }
            : {}),
        };
      }
      return result;
    },
    (ctx, result) => v1Resource(ctx, result),
    {
      accountSetRefusal: accountUnavailable,
      connectionIdSetsForBody: async ({ account }) => {
        if (typeof account !== "string") return undefined;
        const scope = accountScope(c);
        const { account: selected } = await callAccountsBackend(
          c,
          "/web/oauth/connections/get",
          { ...scope, account: { ref: account.trim() }, view: "api" },
          accountAnswer,
        ).catch((error: unknown) => {
          if (error instanceof WebRouteError && error.details?.code === "account_name_ambiguous") {
            throw new WebRouteError(
              409,
              ErrorCode.CONFLICT,
              "More than one account has that name. Use the account ID instead.",
              error.details,
            );
          }
          throw error;
        });
        if (selected.needsReconnect) {
          throw new WebRouteError(409, ErrorCode.CONFLICT, accountUnavailable);
        }
        selectedId = selected.id;
        return { [scope.serverId]: [selected.id] };
      },
    },
  );
}

export default tools;
