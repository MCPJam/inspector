/**
 * The span fields for one MCP call MCPJam's own client made: how it reached
 * the server, and when the call failed, one cause from a fixed list and the
 * side that produced it. Every producer of an MCP tool span calls this, so the
 * engines, `HostRunner` and eval setup spans record the same answer.
 *
 * `errorSource` names who produced the failure signal, not who is at fault: a
 * timeout is `client` because MCPJam's deadline ended the call.
 */

import type { McpCallSpanFields } from "@mcpjam/evaluators/internal/eval-reporting-types";
import { asSchema } from "ai";
import {
  parseToolResultAuthChallenge,
  type AuthChallengeSource,
} from "./auth-challenge.js";
import { extractAuthChallenge, unwrapEraNegotiationCause } from "./errors.js";
import { invalidArgumentPaths } from "./invalid-arguments.js";
import type { McpCallFacts, McpCallTarget } from "./mcp-call-target.js";
import { TASK_SEAM_META_KEY } from "./tool-task-seam.js";

export type { McpCallSpanFields };

export type DescribeMcpCallInput = {
  /** The tool that ran; its `_mcpCallFacts` is read when present. */
  tool?: unknown;
  /** Identity when no tool carries it, as for an eval's connect span. */
  target?: McpCallTarget;
  toolCallId?: string;
  /** Epoch ms the call began. Without it the wire is not read. */
  startedAt?: number;
  error?: unknown;
  result?: unknown;
  /** The caller's signal, which tells its abort from MCPJam's timeout. */
  signal?: AbortSignal;
  /** A challenge the caller saw that the error or result no longer shows. */
  challenge?: { source: AuthChallengeSource };
  /** The arguments the model sent. Without them no argument check runs. */
  arguments?: unknown;
  /** The input schema the model was given; defaults to the tool's own. */
  inputSchema?: unknown;
};

type Cause = Pick<
  McpCallSpanFields,
  "errorType" | "errorSource" | "authChallenge"
>;

/** Failures MCPJam's side raised, recognised by object, not by message. */
const outputSchemaRaises = new WeakSet<object>();
const clientRefusals = new WeakSet<object>();

/** The manager's rejection of a result that breaks the tool's output schema. */
export function outputSchemaError(message: string): TypeError {
  const error = new TypeError(message);
  outputSchemaRaises.add(error);
  return error;
}

/** A result MCPJam wrote in place of calling the server. */
export function markClientRefusal<T extends object>(result: T): T {
  clientRefusals.add(result);
  return result;
}

const STANDARD_ERROR_NAMES = new Set([
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

const TASK_OUTCOME_CAUSES: Record<string, Cause> = {
  timeout: { errorType: "timeout", errorSource: "client" },
  aborted: { errorType: "cancelled", errorSource: "client" },
  "input-required": { errorType: "_OTHER", errorSource: "client" },
  unreachable: { errorType: "_OTHER", errorSource: "transport" },
};

const TRANSPORT_CODE =
  /^(E[A-Z0-9_]*|UND_ERR_.*|CLIENT_HTTP_.*|SEND_FAILED|NOT_CONNECTED)$/;
const MAX_BODY_CHARS = 64 * 1024;

type Node = {
  name?: unknown;
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  data?: { status?: unknown; text?: unknown };
  cause?: unknown;
};

/** The error and up to five causes. */
function causeChain(error: unknown): Node[] {
  const chain: Node[] = [];
  let current = error;
  while (
    chain.length < 6 &&
    current !== null &&
    typeof current === "object" &&
    !chain.includes(current as Node)
  ) {
    chain.push(current as Node);
    current = (current as Node).cause;
  }
  return chain;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function fromChallenge(source: AuthChallengeSource): Cause {
  if (source === "tool_result_meta") {
    return {
      errorType: "tool_error",
      errorSource: "tool",
      authChallenge: { kind: source },
    };
  }
  const status = source === "http_401" ? 401 : 403;
  return {
    errorType: String(status),
    errorSource: "transport",
    authChallenge: { kind: source, status },
  };
}

function httpStatus(node: Node): number | undefined {
  for (const value of [node.data?.status, node.status, node.statusCode]) {
    if (isInteger(value)) return value;
  }
  return isInteger(node.code) && node.code >= 100 && node.code <= 599
    ? node.code
    : undefined;
}

/** A 2025-revision HTTP error whose body is the server's JSON-RPC error. */
function bodyRpcCode(node: Node): number | undefined {
  const text = node.data?.text;
  if (typeof text !== "string" || text.length > MAX_BODY_CHARS)
    return undefined;
  try {
    const body: unknown = JSON.parse(text);
    const code =
      isRecord(body) && isRecord(body.error) ? body.error.code : undefined;
    return isInteger(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

function resultCause(result: unknown): Cause | undefined {
  if (!isRecord(result)) return undefined;
  if (clientRefusals.has(result)) {
    return { errorType: "_OTHER", errorSource: "client" };
  }
  if (result.isError !== true) return undefined;
  const task = isRecord(result._meta)
    ? result._meta[TASK_SEAM_META_KEY]
    : undefined;
  const outcome = isRecord(task) ? task.outcome : undefined;
  return typeof outcome === "string" &&
    Object.hasOwn(TASK_OUTCOME_CAUSES, outcome)
    ? TASK_OUTCOME_CAUSES[outcome]
    : undefined;
}

function errorCause(
  input: DescribeMcpCallInput,
  facts: McpCallFacts | undefined
): Cause {
  const { signal } = input;
  const timedOut = (value: unknown) =>
    isRecord(value) && value.name === "TimeoutError";
  if (signal?.aborted && timedOut(signal.reason)) {
    return { errorType: "timeout", errorSource: "client" };
  }
  if (
    signal?.aborted ||
    (isRecord(input.error) && input.error.name === "AbortError")
  ) {
    return { errorType: "cancelled", errorSource: "client" };
  }
  const chain = causeChain(unwrapEraNegotiationCause(input.error));
  if (chain.some((node) => outputSchemaRaises.has(node))) {
    return { errorType: "output_schema_error", errorSource: "client" };
  }
  if (chain.some((node) => node.name === "ToolResponseStreamEndedError")) {
    return { errorType: "connection_closed", errorSource: "transport" };
  }
  const codes = chain.map((node) => node.code).filter(isInteger);
  const answered =
    facts && codes.find((code) => facts.wire.errorCodes.has(code));
  if (answered !== undefined) {
    return { errorType: String(answered), errorSource: "server" };
  }
  const unexplained = codes.find((code) => code < 0);
  if (unexplained !== undefined) {
    if (!facts)
      return { errorType: String(unexplained), errorSource: "server" };
    const { wire, outputSchemaDeclared } = facts;
    return outputSchemaDeclared &&
      (wire.toolResultArrived || !wire.toolRequestSent)
      ? { errorType: "output_schema_error", errorSource: "client" }
      : { errorType: "_OTHER", errorSource: "client" };
  }
  const challenge =
    extractAuthChallenge(input.error) ?? extractAuthChallenge(chain[0]);
  if (challenge) return fromChallenge(challenge.source);
  const bodyCode = chain.map(bodyRpcCode).find(isInteger);
  if (bodyCode !== undefined) {
    return { errorType: String(bodyCode), errorSource: "server" };
  }
  if (chain.some((node) => node.code === "REQUEST_TIMEOUT" || timedOut(node))) {
    return { errorType: "timeout", errorSource: "client" };
  }
  if (chain.some((node) => node.code === "CONNECTION_CLOSED")) {
    return { errorType: "connection_closed", errorSource: "transport" };
  }
  const status = chain.map(httpStatus).find(isInteger);
  if (status !== undefined) {
    return { errorType: String(status), errorSource: "transport" };
  }
  const code = chain
    .map((node) => node.code)
    .find(
      (value): value is string =>
        typeof value === "string" && /^[A-Z][A-Z0-9_]*$/.test(value)
    );
  if (code !== undefined) {
    return {
      errorType: code.slice(0, 64),
      errorSource: TRANSPORT_CODE.test(code) ? "transport" : "client",
    };
  }
  const name = chain[0]?.name;
  return {
    errorType:
      typeof name === "string" && STANDARD_ERROR_NAMES.has(name)
        ? name
        : "_OTHER",
    errorSource: "client",
  };
}

function classify(
  input: DescribeMcpCallInput,
  facts: McpCallFacts | undefined
): Cause {
  const failed = isRecord(input.result) && input.result.isError === true;
  if (input.error === undefined) {
    if (!input.challenge && !failed) return {};
    const fromResult = resultCause(input.result);
    if (fromResult) return fromResult;
    if (input.challenge) return fromChallenge(input.challenge.source);
    const meta = parseToolResultAuthChallenge(input.result);
    return {
      errorType: "tool_error",
      errorSource: "tool",
      ...(meta ? { authChallenge: { kind: meta.source } } : {}),
    };
  }
  if (input.challenge) return fromChallenge(input.challenge.source);
  return errorCause(input, facts);
}

/**
 * Only a tool error result with no sign-in challenge, or the server's
 * `-32602`, may come from bad arguments; any other failure gets no check.
 */
function checksArguments(cause: Cause): boolean {
  return (
    (cause.errorType === "tool_error" &&
      cause.errorSource === "tool" &&
      !cause.authChallenge) ||
    (cause.errorType === "-32602" && cause.errorSource === "server")
  );
}

function argumentCheck(
  input: DescribeMcpCallInput
): Pick<McpCallSpanFields, "invalidArguments"> {
  if (input.arguments === undefined) return {};
  const tool = isRecord(input.tool) ? input.tool : undefined;
  try {
    const own =
      tool?.inputSchema === undefined
        ? undefined
        : asSchema(tool.inputSchema as never).jsonSchema;
    // A schema still being resolved cannot be checked here.
    const settled = isRecord(own) && typeof own.then !== "function";
    const inputSchema = input.inputSchema ?? (settled ? own : undefined);
    const paths = invalidArgumentPaths({
      arguments: input.arguments,
      inputSchema,
      // A tool shared by several accounts carries the list of them; with no
      // tool at hand nobody knows, and the schema decides.
      linkIdAdded: tool ? Array.isArray(tool._connectionIds) : undefined,
    });
    return paths ? { invalidArguments: paths } : {};
  } catch {
    return {};
  }
}

function readFacts(input: DescribeMcpCallInput): McpCallFacts | undefined {
  const reader = isRecord(input.tool) ? input.tool._mcpCallFacts : undefined;
  if (typeof reader !== "function") return undefined;
  return reader(input.toolCallId, input.startedAt ?? Number.POSITIVE_INFINITY);
}

/**
 * Never throws: when working the fields out fails, it returns `{}` and the
 * span is written as before.
 */
export function describeMcpCall(
  input: DescribeMcpCallInput
): McpCallSpanFields {
  try {
    const facts = readFacts(input);
    const target = facts?.target ?? input.target ?? {};
    const wireFacts = input.startedAt === undefined ? undefined : facts;
    const cause = classify(input, wireFacts);
    return {
      ...target,
      ...cause,
      ...(checksArguments(cause) ? argumentCheck(input) : {}),
    };
  } catch {
    return {};
  }
}
