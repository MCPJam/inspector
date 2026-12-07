/**
 * S120 (`modern-param-header-base64-decoded`), 2026-07-28
 * basic/transports/streamable-http.mdx, Value Encoding: "servers **MUST**
 * decode an encoded `Mcp-Name` or `Mcp-Param-{Name}` value before comparing it
 * to the corresponding request body value".
 *
 * A client sends the `=?base64?…?=` form only for a value that cannot ride as
 * plain ASCII: a non-ASCII letter, a control character, leading or trailing
 * spaces, or text that looks like the marker. Nothing in a tool's metadata
 * says which call is safe to make, so the check sends one of the operator's
 * `toolCalls` fixtures, the first whose `x-mcp-header` argument holds such a
 * value, with the headers a conforming client builds. A server that compares
 * the header text without decoding it refuses the call with `-32020`.
 *
 * Accepting the encoded value only shows decoding if the server compares the
 * header at all, so the check first sends a control: the same call with a
 * plain header value that does not match the body. Comparing and answering a
 * mismatch with 400 and `-32020` are two separate rules, and this check grades
 * neither: `modern-param-header-mismatch` does. So any refusal of the control
 * (a JSON-RPC error with any code, or a bare 400) is enough to send the
 * encoded value. A server that accepts the control does not compare, so there
 * is no decoding to judge and the check does not apply. The control runs the
 * tool on a server that does not compare, as the encoded call would.
 *
 * The body is the same in both calls, so a refusal of the encoded call only
 * shows a decoding failure when the server names the header: `-32020`. Any
 * other error may come from the body (the tool's own `-32602`), so it can't be
 * judged.
 *
 * The headers come from the schema the run listed once. A server that adds a
 * parameter header to that tool between the listing and this call would
 * refuse the missing header with `-32020` too, and that would read as a
 * decoding failure. We accept that edge: a schema that changes mid-run is
 * rare, and relisting would add a second listing to every run.
 */

import {
  buildMcpParamHeaders,
  decodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
  type XMcpHeaderDeclaration,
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

/**
 * The control's header value: plain ASCII, so it never needs Base64, and so
 * never equal to a value that does.
 */
export const MISMATCHED_VALUE = "mcpjam-mismatch";

export interface ParamHeaderToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

/** The call the check sends, and the encoded header it is about. */
interface EncodedProbe {
  fixture: ParamHeaderToolCall;
  /** Every `Mcp-Param-*` header a client sends with this call. */
  paramHeaders: Record<string, string>;
  header: string;
  sent: string;
  decoded: string;
  /** The argument the header mirrors, as a dotted path. */
  argument: string;
}

const NO_TOOL_CALL =
  'No tool call was given, so no Mcp-Param header is sent. To run this check, add a fixtures.toolCalls entry for a tool with an x-mcp-header argument, and give that argument a value with a non-ASCII letter, like region: "ñ".';

const NO_ENCODED_VALUE =
  'None of the given tool calls sends an Mcp-Param value that needs Base64 (a non-ASCII letter, a control character, leading or trailing spaces, or text that looks like =?base64?…?=), so there is no encoded header to send. To run this check, give an x-mcp-header argument a value like "ñ".';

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
 * The first fixture that mirrors a value a client must send in Base64, and
 * the fixtures whose tool the run found no schema for.
 */
async function findEncodedProbe(
  fixtures: readonly ParamHeaderToolCall[],
  inputSchema: (toolName: string) => Promise<unknown>
): Promise<{ probe?: EncodedProbe; unknown: string[] }> {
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
      const decoded = decodeMcpHeaderValue(entry[1]);
      if (!decoded.encoded) continue;
      const probe = {
        fixture,
        paramHeaders: buildMcpParamHeaders(scan.declarations, args),
        header: entry[0],
        sent: entry[1],
        decoded: decoded.value,
        argument: declaration.path.join("."),
      };
      return { probe, unknown };
    }
  }
  return { unknown };
}

export async function runParamHeaderBase64Check(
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
  const { probe, unknown } = await findEncodedProbe(
    deps.fixtures,
    deps.inputSchema
  );
  // A tool missing from a listing that was not read to the end may still
  // mirror an argument, so the rule went unchecked rather than not applying.
  if (!probe && unknown.length > 0 && !(await deps.listingComplete())) {
    return couldNotRunResult(
      meta,
      `The tools listing could not be read to the end, so whether ${unknown.join(", ")} mirrors an argument into an Mcp-Param header is unknown.`,
      { toolCalls: deps.fixtures.map((fixture) => fixture.toolName) }
    );
  }
  if (!probe) {
    return notApplicableResult(meta, NO_ENCODED_VALUE, {
      toolCalls: deps.fixtures.map((fixture) => fixture.toolName),
    });
  }

  const toolName = probe.fixture.toolName;
  const control = await deps.send(probe.fixture, {
    ...probe.paramHeaders,
    [probe.header]: MISMATCHED_VALUE,
  });
  const controlError = jsonRpcError(control);
  const controlDetails = {
    sent: MISMATCHED_VALUE,
    httpStatus: control.status,
    jsonRpcCode: controlError?.code,
  };
  const controlFacts = {
    probedTool: toolName,
    header: probe.header,
    control: controlDetails,
  };
  // A bare 400 is the status a mismatch gets, so the server refused the
  // control itself and only left out the error object.
  if (answeredInFrontOfServer(control, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, control),
      controlFacts
    );
  }
  const sentControl = `MCPJam first sent tools/call ${toolName} with ${probe.header}: ${MISMATCHED_VALUE}, which does not match arguments.${probe.argument}`;
  if (!controlError && jsonRpcResult(control) !== undefined) {
    return notApplicableResult(
      meta,
      `${sentControl}, and the server accepted it, so it does not compare this header with the body. With no comparison there is no Base64 decoding to check, so the encoded value was not sent. Mcp-Param Header Mismatch grades the comparison.`,
      controlFacts
    );
  }
  if (!controlError && control.status !== 400) {
    return couldNotRunResult(
      meta,
      `${sentControl}, and the server answered HTTP ${control.status} with no JSON-RPC result or error, so whether it compares the header is unknown.`,
      controlFacts
    );
  }

  const result = await deps.send(probe.fixture, probe.paramHeaders);
  const details = {
    probedTool: toolName,
    header: probe.header,
    sent: probe.sent,
    decoded: probe.decoded,
    httpStatus: result.status,
    control: controlDetails,
  };
  if (answeredInFrontOfServer(result)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, result),
      details
    );
  }
  const error = jsonRpcError(result);
  if (error?.code === HEADER_MISMATCH_CODE) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The server refused tools/call ${toolName} with HTTP ${result.status} and -32020 (${error.message}), although ${probe.header}: ${probe.sent} decodes to ${JSON.stringify(probe.decoded)}, the value of arguments.${probe.argument}. A server must decode a Base64 header value before comparing it with the body.`,
      { ...details, jsonRpcCode: error.code }
    );
  }
  // Only a result shows the server took the decoded header as matching the
  // body. Another JSON-RPC error (-32602, -32601, -32603) may come before or
  // apart from the header comparison, and a 200 with no JSON-RPC message (an
  // HTML login or gateway page) never reached the MCP layer.
  if (error) {
    return couldNotRunResult(
      meta,
      `The server answered tools/call ${toolName} with JSON-RPC error ${error.code} (${error.message}) instead of a result, so whether it decoded ${probe.header} is unknown. Pick a tool call that succeeds.`,
      { ...details, jsonRpcCode: error.code }
    );
  }
  if (jsonRpcResult(result) === undefined) {
    return couldNotRunResult(
      meta,
      `tools/call ${toolName} returned HTTP ${result.status} with no JSON-RPC result, so no MCP-layer answer was observed to judge.`,
      details
    );
  }
  return passedResult(meta, Date.now() - startedAt, {
    ...details,
    answer: "result",
  });
}
