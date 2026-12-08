/**
 * S488, 2026-07-28, Streamable HTTP / Server Behavior for Custom Headers:
 * "Parameter value is `null`" / "Parameter not in arguments" →
 * "Client MUST omit the header" and "Server MUST NOT expect the header".
 */
import { needsSetupDetails } from "../../conformance-input.js";
import { checkToolArgs } from "../../conformance-tool-args.js";
import {
  buildMcpParamHeaders,
  scanXMcpHeaderDeclarations,
} from "../../mcp-client-manager/mcp-header-mirror.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  type RawHttpResult,
} from "../raw-http.js";
import type { MCPCheckResult } from "../types.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import type { ParamHeaderToolCall } from "./param-header-missing.js";

const INPUT_HINT =
  "Select a tool with an optional x-mcp-header argument and leave that argument out or set it to null if its schema allows null.";

function property(object: unknown, key: string): unknown {
  return object !== null &&
    typeof object === "object" &&
    Object.hasOwn(object, key)
    ? Reflect.get(object, key)
    : undefined;
}

function mayBeAbsent(schema: unknown, path: readonly string[]): boolean {
  const dialect = property(schema, "$schema");
  for (const key of path) {
    const type = property(schema, "type");
    if (type === "null" || (Array.isArray(type) && type.includes("null"))) {
      const nullParent = checkToolArgs(
        { $schema: dialect, type: "object", properties: { parent: schema } },
        { parent: null },
      );
      if (nullParent.verdict === "valid") return true;
    }
    const required = property(schema, "required");
    if (!Array.isArray(required) || !required.includes(key)) return true;
    schema = property(property(schema, "properties"), key);
  }
  return false;
}

export async function runParamHeaderNotExpectedWhenAbsentCheck(
  meta: Parameters<typeof passedResult>[0],
  startedAt: number,
  deps: {
    fixtures: readonly ParamHeaderToolCall[];
    listing: {
      tools: readonly { name?: unknown; inputSchema?: unknown }[];
      complete: boolean;
    };
    send: (
      fixture: ParamHeaderToolCall,
      headers: Record<string, string>,
      omitted: string[],
    ) => Promise<RawHttpResult>;
  },
): Promise<MCPCheckResult> {
  let available = false;
  for (const { name, inputSchema } of deps.listing.tools) {
    if (typeof name !== "string") continue;
    const scan = scanXMcpHeaderDeclarations(inputSchema);
    if (!scan.valid || scan.declarations.some(({ type }) => type === "number")) continue;
    const optional = scan.declarations.filter(({ path }) =>
      mayBeAbsent(inputSchema, path)
    );
    if (optional.length === 0) continue;
    available = true;
    for (const fixture of deps.fixtures) {
      if (fixture.toolName !== name) continue;
      const args = fixture.arguments ?? {};
      const omitted = optional.filter(({ path }) => {
        const value = path.reduce<unknown>(property, args);
        return value === undefined || value === null;
      });
      if (omitted.length === 0 || checkToolArgs(inputSchema, args).verdict !== "valid") {
        continue;
      }
      const absentHeaders = omitted.map(({ headerName }) => `Mcp-Param-${headerName}`);
      const result = await deps.send(
        fixture,
        buildMcpParamHeaders(scan.declarations, args),
        absentHeaders,
      );
      const error = jsonRpcError(result);
      const details = {
        probedTool: name,
        omittedHeaders: absentHeaders,
        httpStatus: result.status,
        jsonRpcCode: error?.code,
        jsonRpcMessage: error?.message,
      };
      if (answeredInFrontOfServer(result)) {
        return couldNotRunResult(
          meta,
          inFrontOfServerMessage(`tools/call ${name}`, result),
          details,
        );
      }
      if (jsonRpcResult(result) !== undefined) {
        return passedResult(meta, Date.now() - startedAt, details);
      }
      const headers = absentHeaders.join(", ");
      if (error?.code === -32020) {
        return failedResult(
          meta,
          Date.now() - startedAt,
          `MCPJam sent tools/call ${name} with no ${headers} header for the absent parameter(s). The server returned JSON-RPC -32020 (HTTP ${result.status}). A server must not expect the header for an omitted or null parameter.`,
          details,
        );
      }
      return couldNotRunResult(
        meta,
        `tools/call ${name} returned HTTP ${result.status}${error ? ` with JSON-RPC ${error.code}` : ""}. No tool result or header validation error was observed.`,
        details,
      );
    }
  }
  if (!deps.listing.complete) {
    return couldNotRunResult(
      meta,
      "The tools listing could not be read to the end, so whether an eligible tool call can run is unknown.",
    );
  }
  if (!available) {
    return notApplicableResult(meta, "No listed tool declares an optional x-mcp-header argument.");
  }
  return couldNotRunResult(meta, INPUT_HINT, needsSetupDetails("absentParamHeaderProbe", INPUT_HINT));
}
