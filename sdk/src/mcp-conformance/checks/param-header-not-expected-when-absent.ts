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
  jsonRpcMessages,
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
const REQUEST_ID = 8488;

function property(object: unknown, key: string): unknown {
  return object !== null &&
    typeof object === "object" &&
    Object.hasOwn(object, key)
    ? Reflect.get(object, key)
    : undefined;
}

function matchingReply(response: RawHttpResult) {
  for (const message of jsonRpcMessages(response)) {
    if (property(message, "jsonrpc") !== "2.0" || property(message, "id") !== REQUEST_ID) {
      continue;
    }
    const error = property(message, "error");
    const result = property(message, "result");
    if (error !== undefined && result !== undefined) continue;
    const code = property(error, "code");
    const errorMessage = property(error, "message");
    if (typeof code === "number" && typeof errorMessage === "string") {
      return { error: { code, message: errorMessage } };
    }
    if (result !== null && typeof result === "object" && !Array.isArray(result)) {
      return { hasResult: true };
    }
  }
  return undefined;
}

function mayBeAbsent(schema: unknown, path: readonly string[]): boolean {
  for (const key of path) {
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
      id: number,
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
      const paramHeaders = buildMcpParamHeaders(scan.declarations, args);
      // A missing header for a supplied value can itself trigger -32020.
      if (Object.keys(paramHeaders).length + omitted.length !== scan.declarations.length) {
        continue;
      }
      const result = await deps.send(
        REQUEST_ID,
        fixture,
        paramHeaders,
        absentHeaders,
      );
      const reply = matchingReply(result);
      const error = reply?.error;
      const details = {
        probedTool: name,
        omittedHeaders: absentHeaders,
        sentHeaders: Object.keys(paramHeaders),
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
      if (reply?.hasResult) {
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
