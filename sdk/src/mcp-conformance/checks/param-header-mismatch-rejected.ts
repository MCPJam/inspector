/**
 * S124 (`modern-param-header-mismatch-rejected`), 2026-07-28
 * basic/transports/streamable-http.mdx, Server Behavior for Custom Headers:
 * "Any server that processes the message body **MUST** validate that encoded
 * header values, after decoding if Base64-encoded, match the corresponding
 * values in the request body." The table under it says the same for a value
 * the client provides: "Server MUST validate header matches body". Server
 * Validation gives the outcome: servers "**MUST** reject requests where the
 * values specified in the headers do not match the corresponding values in
 * the request body."
 *
 * A tool argument marked `x-mcp-header: "Region"` rides in the body and in an
 * `Mcp-Param-Region` header. The only way to see from outside that a server
 * compares the two is to make them differ: a server that compares refuses the
 * call, and one that does not runs the tool. So this check grades one thing,
 * whether the call was refused. How it is refused (HTTP 400 and `-32020`) is
 * S123's rule, and a missing header is S126's.
 *
 * Nothing in a tool's metadata says which call is safe to make, so the check
 * sends the operator's tool call: its own `paramHeaderMismatchRejectedProbe`,
 * else the first `fixtures.toolCalls` entry that gives an `x-mcp-header`
 * argument a value. The call carries every `Mcp-Param-*` header a conforming
 * client builds, and one of them holds another value than the body.
 */

import {
  buildMcpParamHeaders,
  decodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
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
import type { ParamHeaderToolCall } from "./param-header-missing.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The value a string header carries instead of the body's. */
const OTHER_STRING = "mcpjam-mismatch";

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
  'No tool call was given, so no Mcp-Param header is sent. To run this check, pick a tool with an x-mcp-header argument and give that argument a value, like region: "eu". In the SDK and CLI, that is a fixtures.toolCalls entry.';

const NO_MIRRORED_VALUE =
  "None of the given tool calls gives a value to an x-mcp-header argument, so no Mcp-Param header would be sent and there is none to change. To run this check, pick a tool with such an argument and give it a value.";

/**
 * A header value of the same kind as the body's that does not match it: the
 * other boolean, the next integer, or a fixed string. Keeping the kind means
 * a server that checks the header's type first still reaches the comparison.
 */
export function mismatchedParamHeaderValue(value: string, type: string): string {
  if (type === "boolean") return value === "true" ? "false" : "true";
  if (type === "integer") {
    const next = Number(value) + 1;
    return String(Number.isSafeInteger(next) ? next : Number(value) - 1);
  }
  return decodeMcpHeaderValue(value).value === OTHER_STRING
    ? `${OTHER_STRING}-2`
    : OTHER_STRING;
}

/**
 * The first tool call that sets an argument a client mirrors into a header,
 * and the tool calls whose tool the run found no schema for.
 *
 * A tool that marks a `number` argument is left out: 2026-07-28 (Streamable
 * HTTP, Schema Extension) says "Parameters with type `number` are not
 * permitted", so a conforming client drops that tool and never calls it.
 * `tools-x-mcp-header-declarations-valid` already grades it.
 */
async function findMismatchProbe(
  fixtures: readonly ParamHeaderToolCall[],
  inputSchema: (toolName: string) => Promise<unknown>
): Promise<{ probe?: MismatchProbe; unknown: string[] }> {
  const unknown: string[] = [];
  for (const fixture of fixtures) {
    const schema = await inputSchema(fixture.toolName);
    if (schema === undefined) {
      unknown.push(fixture.toolName);
      continue;
    }
    const scan = scanXMcpHeaderDeclarations(schema);
    if (
      !scan.valid ||
      scan.declarations.some((declaration) => declaration.type === "number")
    )
      continue;
    const args = fixture.arguments ?? {};
    for (const declaration of scan.declarations) {
      const [entry] = Object.entries(buildMcpParamHeaders([declaration], args));
      if (!entry) continue;
      const [header, expected] = entry;
      const sent = mismatchedParamHeaderValue(expected, declaration.type);
      const paramHeaders = {
        ...buildMcpParamHeaders(scan.declarations, args),
        [header]: sent,
      };
      const argument = declaration.path.join(".");
      const probe = { fixture, paramHeaders, header, expected, sent, argument };
      return { probe, unknown };
    }
  }
  return { unknown };
}

export async function runParamHeaderMismatchRejectedCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    fixtures: readonly ParamHeaderToolCall[];
    /** The tool's declared `inputSchema`, or undefined when it is unknown. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /** Whether the run read the whole tools listing. */
    listingComplete: () => Promise<boolean>;
    /**
     * A could-not-run when the arguments do not fit the tool's schema. Such a
     * call is refused for its arguments, which says nothing about the header.
     */
    badArgs: (
      toolName: string,
      args: Record<string, unknown> | undefined
    ) => Promise<MCPCheckResult | undefined>;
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
  const { probe, unknown } = await findMismatchProbe(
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
  const toolName = probe.fixture.toolName;
  const badArgs = await deps.badArgs(toolName, probe.fixture.arguments);
  if (badArgs) return badArgs;

  const result = await deps.send(probe.fixture, probe.paramHeaders);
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
  // A bare 400 is the status the spec names for this refusal, so the server
  // refused the call itself. Any other bare non-2xx came from in front of it.
  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, result),
      details
    );
  }
  // A JSON-RPC result means the tool ran, whatever the HTTP status.
  const executed = jsonRpcResult(result) !== undefined;
  const accepted = !error && result.status >= 200 && result.status < 300;
  if (!executed && !accepted) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  // An answer stream that broke before any reply shows neither a refusal nor
  // a result: the server may have been about to send either.
  if (!executed && result.bodyError !== undefined) {
    return couldNotRunResult(
      meta,
      `tools/call ${toolName} was answered with HTTP ${result.status}, but the answer ended before a JSON-RPC reply, so whether the server refused the call is unknown.`,
      details
    );
  }
  const sent = `${probe.header}: ${probe.sent}, which does not match arguments.${probe.argument} in the body (a client sends ${probe.header}: ${probe.expected})`;
  const answer = executed
    ? `answered it with HTTP ${result.status} and a result, so the tool ran`
    : `answered it with HTTP ${result.status} and no error`;
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam sent tools/call ${toolName} with ${sent}. The server ${answer}. A server must compare each Mcp-Param header with the body and refuse a call where they differ.`,
    details
  );
}
