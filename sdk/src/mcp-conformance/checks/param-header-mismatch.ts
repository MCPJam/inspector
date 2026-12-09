/**
 * S123 (`modern-param-header-mismatch`), 2026-07-28
 * basic/transports/streamable-http.mdx, Server Behavior for Custom Headers:
 * "Any server that processes the message body MUST validate that encoded
 * header values, after decoding if Base64-encoded, match the corresponding
 * values in the request body", and "Servers MUST reject requests with a 400
 * Bad Request HTTP status and JSON-RPC error code -32020 (HeaderMismatch) if
 * any validation fails."
 *
 * A tool argument marked `x-mcp-header: "Region"` rides in the body and in an
 * `Mcp-Param-Region` header. Nothing in a tool's metadata says which call is
 * safe to make, so the check sends one of the operator's `toolCalls` fixtures,
 * the first that gives such an argument a value, with every `Mcp-Param-*`
 * header a conforming client builds, except that one carries a different
 * value than the body. A conforming server refuses the call before running
 * the tool. The "after decoding" half is S120's
 * (`modern-param-header-base64-decoded`).
 */

import {
  buildMcpParamHeaders,
  decodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
  type XMcpHeaderDeclaration,
  type XMcpHeaderScan,
} from "../../mcp-client-manager/mcp-header-mirror.js";
import type { MCPCheckResult } from "../types.js";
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

const HEADER_MISMATCH_CODE = -32020;

/** The value a string header carries instead of the body's. */
const MISMATCHED_STRING = "mcpjam-mismatch";

export interface ParamHeaderToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

/** The call the check sends, and the header whose value it changes. */
interface MismatchProbe {
  fixture: ParamHeaderToolCall;
  /** Every `Mcp-Param-*` header the call carries, the changed one included. */
  paramHeaders: Record<string, string>;
  header: string;
  /** The value a client would send in that header. */
  expected: string;
  /** The value the check sends instead. */
  sent: string;
  /** The argument the header mirrors, as a dotted path. */
  argument: string;
}

const NO_TOOL_CALL =
  'No tool call was given, so no Mcp-Param header is sent. To run this check, add a fixtures.toolCalls entry for a tool with an x-mcp-header argument, and give that argument a value, like region: "eu".';

const NO_MIRRORED_VALUE =
  "None of the given tool calls gives a value to an x-mcp-header argument, so no Mcp-Param header would be sent and there is none to change. To run this check, add a fixtures.toolCalls entry that sets such an argument.";

/**
 * A header value of the same kind that does not match the body: the other
 * boolean, the next integer, or a fixed string. Keeping the kind means a
 * server that checks the header's type before comparing still reaches the
 * comparison.
 */
export function mismatchedHeaderValue(value: string, type: string): string {
  if (type === "boolean") return value === "true" ? "false" : "true";
  if (type === "integer") {
    const next = Number(value) + 1;
    return String(Number.isSafeInteger(next) ? next : Number(value) - 1);
  }
  return decodeMcpHeaderValue(value).value === MISMATCHED_STRING
    ? `${MISMATCHED_STRING}-2`
    : MISMATCHED_STRING;
}

/**
 * Whether the tool marks a `number` argument with `x-mcp-header`. 2026-07-28
 * (Streamable HTTP, Schema Extension) says "Parameters with type `number`
 * are not permitted", so the tool definition is invalid and a conforming
 * client drops it from the listing and never calls it. The shared scanner
 * still admits `number` to match the bundled client, so the check skips such
 * a tool here; `tools-x-mcp-header-declarations-valid` already grades it.
 */
export function declaresNumberHeader(
  declarations: readonly XMcpHeaderDeclaration[]
): boolean {
  return declarations.some((declaration) => declaration.type === "number");
}

/**
 * Why a fixture's tool is left out, when it is: its `x-mcp-header`
 * declarations are invalid, so a client never calls it. Undefined for a tool
 * the check can use.
 */
export function leftOutReason(
  toolName: string,
  scan: XMcpHeaderScan
): string | undefined {
  if (!scan.valid) {
    return `${toolName} has an invalid x-mcp-header declaration (${scan.reason})`;
  }
  return declaresNumberHeader(scan.declarations)
    ? `${toolName} marks a number argument with x-mcp-header, which 2026-07-28 does not permit`
    : undefined;
}

/** The not-applicable text for tool calls that were all left out. */
export function leftOutMessage(leftOut: readonly string[]): string {
  return `No Mcp-Param header was sent: ${leftOut.join("; ")}. A client drops such a tool from the listing and never calls it. To run this check, add a fixtures.toolCalls entry for a tool whose x-mcp-header declarations are valid.`;
}

/**
 * The first fixture that sets an argument a client mirrors into a header, the
 * fixtures whose tool the run found no schema for, and why any were left out.
 */
async function findMismatchProbe(
  fixtures: readonly ParamHeaderToolCall[],
  inputSchema: (toolName: string) => Promise<unknown>
): Promise<{ probe?: MismatchProbe; unknown: string[]; leftOut: string[] }> {
  const unknown: string[] = [];
  const leftOut: string[] = [];
  for (const fixture of fixtures) {
    const schema = await inputSchema(fixture.toolName);
    if (schema === undefined) {
      unknown.push(fixture.toolName);
      continue;
    }
    const scan = scanXMcpHeaderDeclarations(schema);
    const reason = leftOutReason(fixture.toolName, scan);
    if (!scan.valid || reason !== undefined) {
      if (reason !== undefined) leftOut.push(reason);
      continue;
    }
    const args = fixture.arguments ?? {};
    for (const declaration of scan.declarations) {
      const [entry] = Object.entries(buildMcpParamHeaders([declaration], args));
      if (!entry) continue;
      const [header, expected] = entry;
      const sent = mismatchedHeaderValue(expected, declaration.type);
      const paramHeaders = {
        ...buildMcpParamHeaders(scan.declarations, args),
        [header]: sent,
      };
      const argument = declaration.path.join(".");
      const probe = { fixture, paramHeaders, header, expected, sent, argument };
      return { probe, unknown, leftOut };
    }
  }
  return { unknown, leftOut };
}

export async function runParamHeaderMismatchCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    fixtures: readonly ParamHeaderToolCall[];
    /** The tool's declared `inputSchema`, or undefined when it is unknown. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /** Whether the run read the whole tools listing. */
    listingComplete: () => Promise<boolean>;
    /** Sends the call with these `Mcp-Param-*` headers. */
    send: (
      fixture: ParamHeaderToolCall,
      paramHeaders: Record<string, string>
    ) => Promise<RawHttpResult>;
  }
): Promise<MCPCheckResult> {
  if (deps.fixtures.length === 0) {
    return notApplicableResult(meta, NO_TOOL_CALL);
  }
  const { probe, unknown, leftOut } = await findMismatchProbe(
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
    const text =
      leftOut.length > 0 ? leftOutMessage(leftOut) : NO_MIRRORED_VALUE;
    return notApplicableResult(meta, text, { toolCalls });
  }

  const result = await deps.send(probe.fixture, probe.paramHeaders);
  const toolName = probe.fixture.toolName;
  const error = jsonRpcError(result);
  const details = {
    probedTool: toolName,
    header: probe.header,
    sent: probe.sent,
    bodyArgument: `arguments.${probe.argument}`,
    expectedHeader: `${probe.header}: ${probe.expected}`,
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
  };
  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, result),
      details
    );
  }
  if (result.status === 400 && error?.code === HEADER_MISMATCH_CODE) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  // A 2xx answer with no JSON-RPC message (an HTML login or gateway page)
  // never reached the MCP layer, so it does not show the tool ran.
  const accepted = result.status >= 200 && result.status < 300;
  if (accepted && !error && jsonRpcResult(result) === undefined) {
    return couldNotRunResult(
      meta,
      `tools/call ${toolName} returned HTTP ${result.status} with no JSON-RPC message, so no MCP-layer answer was observed to judge.`,
      details
    );
  }
  const sent = `${probe.header}: ${probe.sent}, which does not match arguments.${probe.argument} in the body (a client sends ${probe.header}: ${probe.expected})`;
  // Only a 2xx result shows the tool ran; any other has no JSON-RPC error.
  const answer = error
    ? `refused it with HTTP ${result.status} and ${error.code}`
    : accepted
      ? `answered it with HTTP ${result.status} and no error, so the tool ran`
      : `answered it with HTTP ${result.status} and no JSON-RPC error`;
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam sent tools/call ${toolName} with ${sent}. The server ${answer}. A server must refuse a call whose Mcp-Param header does not match the body, with HTTP 400 and -32020.`,
    details
  );
}
