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
 * header at all. That is S123's rule (`modern-param-header-mismatch`: refuse
 * a header that does not match the body with 400 and `-32020`), so this check
 * first runs S123 on the same tool call, with S123's own code. When S123
 * fails, the check does not apply (S123 already grades that, so no point is
 * lost twice); when S123 could not run, neither can this check. S123's call
 * runs the tool on a server that does not compare, as the encoded call would.
 *
 * S123 sends a plain value, so it only shows the server compares plain
 * headers. A server that lets every `=?base64?…?=` value through unchecked
 * would pass it and accept the encoded value too, without decoding anything.
 * So the check next sends an encoded value that decodes to something else
 * than the body. A server that refuses that one with `-32020` and accepts the
 * right one tells the two apart, which it can only do by decoding.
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
  encodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
} from "../../mcp-client-manager/mcp-header-mirror.js";
import type { MCPCheckResult } from "../types.js";
import {
  leftOutMessage,
  leftOutReason,
  runParamHeaderMismatchCheck,
  type ParamHeaderToolCall,
} from "./param-header-mismatch.js";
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
 * The text the wrong encoded header decodes to. The non-ASCII letter makes a
 * client send it in Base64, so the server meets the same encoding as the
 * right value.
 */
const WRONG_VALUE = "mcpjam-mismatch-ñ";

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
 * The first fixture that mirrors a value a client must send in Base64, the
 * fixtures whose tool the run found no schema for, and why any were left out.
 */
async function findEncodedProbe(
  fixtures: readonly ParamHeaderToolCall[],
  inputSchema: (toolName: string) => Promise<unknown>
): Promise<{ probe?: EncodedProbe; unknown: string[]; leftOut: string[] }> {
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
      return { probe, unknown, leftOut };
    }
  }
  return { unknown, leftOut };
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
    /** S123's metadata, for the result it grades first. */
    mismatchCheck: CheckMetadata;
    /**
     * A no-cost setup gap when the fixture's arguments do not fit the tool's
     * own schema, else undefined.
     */
    badArgs: (
      fixture: ParamHeaderToolCall,
      httpStatus: number
    ) => Promise<MCPCheckResult | undefined>;
  }
): Promise<MCPCheckResult> {
  if (deps.fixtures.length === 0) {
    return notApplicableResult(meta, NO_TOOL_CALL);
  }
  const { probe, unknown, leftOut } = await findEncodedProbe(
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
    const text =
      leftOut.length > 0 ? leftOutMessage(leftOut) : NO_ENCODED_VALUE;
    return notApplicableResult(meta, text, {
      toolCalls: deps.fixtures.map((fixture) => fixture.toolName),
    });
  }

  const toolName = probe.fixture.toolName;
  const mismatch = await runParamHeaderMismatchCheck(
    deps.mismatchCheck,
    startedAt,
    { ...deps, fixtures: [probe.fixture] }
  );
  const mismatchDetails = {
    status:
      mismatch.status === "skipped" ? mismatch.skipReason : mismatch.status,
    sent: mismatch.details?.sent,
    httpStatus: mismatch.details?.httpStatus,
    jsonRpcCode: mismatch.details?.jsonRpcCode,
  };
  const mismatchFacts = {
    probedTool: toolName,
    header: probe.header,
    mismatch: mismatchDetails,
  };
  if (mismatch.status === "skipped") {
    // S123 could not send or judge its call (a gateway, a timeout), so the
    // comparison this check needs is unknown too.
    return { ...mismatch, ...meta, details: mismatchFacts };
  }
  if (mismatch.status !== "passed") {
    return notApplicableResult(
      meta,
      `${deps.mismatchCheck.title} did not pass on tools/call ${toolName}: ${mismatch.error?.message ?? "it failed."} This check runs only on a server that refuses a mismatched header with HTTP 400 and -32020, since only then is it clear that the server compares the header with the body, so the encoded value was not sent. ${deps.mismatchCheck.title} grades the refusal.`,
      mismatchFacts
    );
  }

  // An answer that says nothing about the header: something in front of the
  // server, another JSON-RPC error (-32602, -32601, -32603 may come before or
  // apart from the header comparison), or a 200 with no JSON-RPC message.
  const unjudged = async (
    result: RawHttpResult,
    details: Record<string, unknown>
  ): Promise<MCPCheckResult | undefined> => {
    if (answeredInFrontOfServer(result)) {
      return couldNotRunResult(
        meta,
        inFrontOfServerMessage(`tools/call ${toolName}`, result),
        details
      );
    }
    const error = jsonRpcError(result);
    if (error) {
      return (
        (await deps.badArgs(probe.fixture, result.status)) ??
        couldNotRunResult(
          meta,
          `The server answered tools/call ${toolName} with JSON-RPC error ${error.code} (${error.message}) instead of a result, so whether it decoded ${probe.header} is unknown. Pick a tool call that succeeds.`,
          { ...details, jsonRpcCode: error.code }
        )
      );
    }
    if (jsonRpcResult(result) === undefined) {
      return couldNotRunResult(
        meta,
        `tools/call ${toolName} returned HTTP ${result.status} with no JSON-RPC result, so no MCP-layer answer was observed to judge.`,
        details
      );
    }
    return undefined;
  };

  const wrongText =
    probe.decoded === WRONG_VALUE ? `${WRONG_VALUE}-2` : WRONG_VALUE;
  const wrongSent = encodeMcpHeaderValue(wrongText);
  const wrong = await deps.send(probe.fixture, {
    ...probe.paramHeaders,
    [probe.header]: wrongSent,
  });
  const wrongCode = jsonRpcError(wrong)?.code;
  const facts = {
    probedTool: toolName,
    header: probe.header,
    sent: probe.sent,
    decoded: probe.decoded,
    mismatch: mismatchDetails,
    wrongEncoded: {
      sent: wrongSent,
      decoded: wrongText,
      httpStatus: wrong.status,
      jsonRpcCode: wrongCode,
    },
  };
  if (wrongCode !== HEADER_MISMATCH_CODE) {
    const skipped = await unjudged(wrong, facts);
    if (skipped) return skipped;
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The server refuses a plain ${probe.header} that does not match the body, but it accepted tools/call ${toolName} with ${probe.header}: ${wrongSent}, which decodes to ${JSON.stringify(wrongText)} and not to the value of arguments.${probe.argument}. A server must decode a Base64 header value before comparing it with the body.`,
      facts
    );
  }

  const result = await deps.send(probe.fixture, probe.paramHeaders);
  const details = { ...facts, httpStatus: result.status };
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
  // body.
  const skipped = await unjudged(result, details);
  if (skipped) return skipped;
  return passedResult(meta, Date.now() - startedAt, {
    ...details,
    answer: "result",
  });
}
