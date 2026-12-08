import type { MCPClientCheckDefinition } from "../types.js";
import {
  caughtErrorResult,
  couldNotRunResult,
  errorMessage,
  declaredListRefusal,
  failedResult,
  passedResult,
  listErrorResult,
  notApplicableResult,
} from "./helpers.js";
import { checkToolInputSchema } from "./tool-input-schema.js";

export const TOOL_CHECKS: MCPClientCheckDefinition[] = [
  {
    id: "tools-list",
    category: "tools",
    capability: "tools",
    title: "Tools List",
    description: "Server lists tools with name, description, and input schema.",
    async run(ctx) {
      const startedAt = Date.now();
      try {
        const refusal = declaredListRefusal(
          ctx.initializationInfo?.serverCapabilities?.tools !== undefined,
        );
        const result = await ctx.manager.listTools(ctx.serverId, undefined, {
          cacheMode: "bypass",
          signal: ctx.config.signal,
          onMethodUnavailable: refusal.onMethodUnavailable,
        });
        refusal.rethrow();
        const invalidTools = (result.tools ?? [])
          .map((tool, index) => ({ tool, index }))
          .filter(({ tool }) => !tool.name || !tool.inputSchema)
          .map(({ index }) => index);

        if (invalidTools.length > 0) {
          return failedResult(
            this,
            Date.now() - startedAt,
            `Invalid tool definitions at indexes: ${invalidTools.join(", ")}`,
            {
              toolCount: result.tools?.length ?? 0,
            },
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          toolCount: result.tools?.length ?? 0,
          toolNames: (result.tools ?? []).map((tool) => tool.name),
        });
      } catch (error) {
        return listErrorResult(this, startedAt, error, {
          era: ctx.config.era,
          method: "tools/list",
          timeoutMs: ctx.config.checkTimeout,
        });
      }
    },
  },
  {
    id: "tools-input-schemas-valid",
    category: "tools",
    capability: "tools",
    title: "Tool Input Schemas Valid",
    description:
      "Checks tool input schema shape and, from MCP 2025-11-25, validity in its JSON Schema dialect.",
    async run(ctx) {
      const startedAt = Date.now();
      const { protocolVersion } = ctx.config;
      const checkDialect =
        protocolVersion !== undefined && protocolVersion >= "2025-11-25";
      try {
        // The manager turns a refused tools/list (-32601, "not implemented")
        // into an empty list; kept here so it is not read as "no tools".
        let refused: unknown;
        const result = await ctx.manager.listTools(ctx.serverId, undefined, {
          cacheMode: "bypass",
          signal: ctx.config.signal,
          onMethodUnavailable: (error) => {
            refused = error;
          },
        });
        const tools = result.tools ?? [];

        if (refused !== undefined) {
          // The schemas went unchecked; Tools List grades the refusal itself.
          return couldNotRunResult(
            this,
            `The server refused tools/list (${errorMessage(refused)}), so there was no input schema to check`,
            { toolCount: 0 },
          );
        }

        // An empty list is allowed, and with no tool there is no schema to
        // check: a pass here would certify nothing (catalog 7.S1).
        if (tools.length === 0) {
          return notApplicableResult(
            this,
            "The server lists no tools, so there is no input schema to check",
            { toolCount: 0 },
          );
        }

        const violations: Array<{ tool: string; reason: string }> = [];
        const unsupported: typeof violations = [];

        for (const tool of tools) {
          const schema = tool.inputSchema as Record<string, unknown> | undefined;
          if (!schema) {
            violations.push({ tool: tool.name, reason: "missing inputSchema" });
            continue;
          }

          const violationCount = violations.length;
          if (
            schema.type !== undefined &&
            schema.type !== "object"
          ) {
            violations.push({
              tool: tool.name,
              reason: `inputSchema.type is "${String(schema.type)}", expected "object"`,
            });
          }

          if (
            schema.properties !== undefined &&
            (typeof schema.properties !== "object" ||
              schema.properties === null ||
              Array.isArray(schema.properties))
          ) {
            violations.push({
              tool: tool.name,
              reason: "inputSchema.properties is not a plain object",
            });
          }

          if (
            schema.required !== undefined &&
            !Array.isArray(schema.required)
          ) {
            violations.push({
              tool: tool.name,
              reason: "inputSchema.required is not an array",
            });
          }

          if (checkDialect && violations.length === violationCount) {
            const issue = checkToolInputSchema(schema);
            if (issue) {
              const findings =
                issue.status === "invalid" ? violations : unsupported;
              findings.push({ tool: tool.name, reason: issue.reason });
            }
          }
        }

        if (violations.length > 0) {
          return failedResult(
            this,
            Date.now() - startedAt,
            `${violations.length} tool(s) have invalid inputSchema: ${violations.map((v) => `${v.tool} (${v.reason})`).join(", ")}`,
            { violations, ...(unsupported.length > 0 ? { unsupported } : {}) },
          );
        }

        if (unsupported.length > 0) {
          return couldNotRunResult(
            this,
            `Could not validate inputSchema for ${unsupported.map(({ tool, reason }) => `${tool} (${reason})`).join(", ")}`,
            { unsupported },
          );
        }

        return passedResult(this, Date.now() - startedAt, {
          toolCount: tools.length,
        });
      } catch (error) {
        return caughtErrorResult(
          this,
          startedAt,
          error,
          ctx.config.checkTimeout
        );
      }
    },
  },
];
