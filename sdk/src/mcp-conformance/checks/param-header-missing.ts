/**
 * S126 (`modern-param-header-missing-rejected`), 2026-07-28
 * basic/transports/streamable-http.mdx, Server Behavior for Custom Headers:
 * when the "client omits header but value is in body", the "Server MUST reject
 * the request". That row names no status or code, so any JSON-RPC error
 * passes, whatever its code or status. The HTTP 400 and `-32020`
 * (`HeaderMismatch`) a refusal must carry is a separate rule, graded by
 * Mcp-Param Header Mismatch (S123), so a server is not marked down twice.
 *
 * A tool argument marked `x-mcp-header: "Region"` rides in the body and in an
 * `Mcp-Param-Region` header. Nothing in a tool's metadata says which call is
 * safe to make, so the check sends one of the operator's `toolCalls` fixtures,
 * the first that gives such an argument a value, with every `Mcp-Param-*`
 * header a conforming client builds except that one. A conforming server
 * refuses the call before running the tool.
 *
 * The header to leave out comes from the schema the run already has: a raw
 * listing it read, else the client's snapshot. A server that drops the
 * tool's `x-mcp-header` declaration between that listing and this call would
 * accept the call, and that would read as a failure. We accept that edge, as
 * S120 does: a schema that changes mid-run is rare, and reading a fresh raw
 * listing first would add a full tools listing to every run.
 */

import {
  buildMcpParamHeaders,
  scanXMcpHeaderDeclarations,
  type XMcpHeaderDeclaration,
} from "../../mcp-client-manager/mcp-header-mirror.js";
import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  type RawHttpResult,
} from "../raw-http.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

export interface ParamHeaderToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

/** The call the check sends, and the header it leaves out. */
interface MissingHeaderProbe {
  fixture: ParamHeaderToolCall;
  /** The `Mcp-Param-*` headers the call keeps: all but the one left out. */
  paramHeaders: Record<string, string>;
  header: string;
  /** The value a client would have sent in that header. */
  value: string;
  /** The argument the header mirrors, as a dotted path. */
  argument: string;
}

const NO_TOOL_CALL =
  'No tool call was given, so there is no argument to leave out of an Mcp-Param header. To run this check, add a fixtures.toolCalls entry for a tool with an x-mcp-header argument, and give that argument a value, like region: "eu".';

const NO_MIRRORED_VALUE =
  "None of the given tool calls gives a value to an x-mcp-header argument, so no Mcp-Param header would be sent and there is none to leave out. To run this check, add a fixtures.toolCalls entry that sets such an argument.";

/**
 * The run's context with `header` taken out of the operator's custom headers,
 * whatever its letter case, so the probe cannot send the header it leaves out.
 * Every other custom header, and the bearer token, stays.
 */
export function withoutCustomHeader<T extends RawHttpCheckContext>(
  ctx: T,
  header: string
): T {
  const custom = ctx.config.customHeaders;
  if (!custom) return ctx;
  const name = header.toLowerCase();
  const kept = Object.fromEntries(
    Object.entries(custom).filter(([key]) => key.toLowerCase() !== name)
  );
  return { ...ctx, config: { ...ctx.config, customHeaders: kept } };
}

/**
 * Whether the tool marks a `number` argument with `x-mcp-header`. 2026-07-28
 * (Streamable HTTP, Schema Extension) says "Parameters with type `number`
 * are not permitted", so the tool definition is invalid and a conforming
 * client drops it from the listing and never calls it. The shared scanner
 * still admits `number` to match the bundled client, so the check skips such
 * a tool here; `tools-x-mcp-header-declarations-valid` already grades it.
 */
function declaresNumberHeader(
  declarations: readonly XMcpHeaderDeclaration[]
): boolean {
  return declarations.some((declaration) => declaration.type === "number");
}

/**
 * The first fixture that sets an argument a client mirrors into a header, and
 * the fixtures whose tool the run found no schema for.
 */
async function findMissingHeaderProbe(
  fixtures: readonly ParamHeaderToolCall[],
  inputSchema: (toolName: string) => Promise<unknown>
): Promise<{ probe?: MissingHeaderProbe; unknown: string[] }> {
  const unknown: string[] = [];
  for (const fixture of fixtures) {
    const schema = await inputSchema(fixture.toolName);
    if (schema === undefined) {
      unknown.push(fixture.toolName);
      continue;
    }
    const scan = scanXMcpHeaderDeclarations(schema);
    if (!scan.valid || declaresNumberHeader(scan.declarations)) continue;
    const args = fixture.arguments ?? {};
    for (const declaration of scan.declarations) {
      const [entry] = Object.entries(buildMcpParamHeaders([declaration], args));
      if (!entry) continue;
      const [header, value] = entry;
      const paramHeaders = Object.fromEntries(
        Object.entries(buildMcpParamHeaders(scan.declarations, args)).filter(
          ([name]) => name.toLowerCase() !== header.toLowerCase()
        )
      );
      const argument = declaration.path.join(".");
      return { probe: { fixture, paramHeaders, header, value, argument }, unknown };
    }
  }
  return { unknown };
}

export async function runParamHeaderMissingCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    fixtures: readonly ParamHeaderToolCall[];
    /** The tool's declared `inputSchema`, or undefined when it is unknown. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /** Whether the run read the whole tools listing. */
    listingComplete: () => Promise<boolean>;
    /** Sends the call with these `Mcp-Param-*` headers, and never `omitted`. */
    send: (
      fixture: ParamHeaderToolCall,
      paramHeaders: Record<string, string>,
      omitted: string
    ) => Promise<RawHttpResult>;
  }
): Promise<MCPCheckResult> {
  if (deps.fixtures.length === 0) {
    return notApplicableResult(meta, NO_TOOL_CALL);
  }
  const { probe, unknown } = await findMissingHeaderProbe(
    deps.fixtures,
    deps.inputSchema
  );
  const toolCalls = deps.fixtures.map((fixture) => fixture.toolName);
  // A tool missing from a listing that was not read to the end may still
  // mirror an argument, so the rule went unchecked rather than not applying.
  if (!probe && unknown.length > 0 && !(await deps.listingComplete())) {
    return couldNotRunResult(
      meta,
      `The tools listing could not be read to the end, so whether ${unknown.join(", ")} mirrors an argument into an Mcp-Param header is unknown.`,
      { toolCalls }
    );
  }
  if (!probe) {
    return notApplicableResult(meta, NO_MIRRORED_VALUE, { toolCalls });
  }

  const result = await deps.send(
    probe.fixture,
    probe.paramHeaders,
    probe.header
  );
  const toolName = probe.fixture.toolName;
  const error = jsonRpcError(result);
  const details = {
    probedTool: toolName,
    omittedHeader: probe.header,
    bodyArgument: `arguments.${probe.argument}`,
    expectedHeader: `${probe.header}: ${probe.value}`,
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
  };
  // The rule names no status, so no bare status is the server's refusal: a
  // non-2xx with no JSON-RPC body may come from anything in front of it.
  if (answeredInFrontOfServer(result)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, result),
      details
    );
  }
  // A JSON-RPC result means the tool ran, whatever the HTTP status.
  const executed = jsonRpcResult(result) !== undefined;
  // Any JSON-RPC error is a refusal. The exact 400 and -32020 is Mcp-Param
  // Header Mismatch's rule.
  if (error && !executed) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  const without = `arguments.${probe.argument} in the body and no ${probe.header} header (a client sends ${probe.header}: ${probe.value})`;
  // A result payload or a 2xx answer shows the tool ran.
  const ran = executed || (result.status >= 200 && result.status < 300);
  const answer = ran
    ? `answered it with HTTP ${result.status} and no error, so the tool ran`
    : `answered it with HTTP ${result.status} and no JSON-RPC error`;
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam sent tools/call ${toolName} with ${without}. The server ${answer}. A server must refuse a call whose Mcp-Param header is missing while the body has the value.`,
    details
  );
}
