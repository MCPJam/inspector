/**
 * Stable error codes the driver puts on JSON-RPC errors. Clients (the Python
 * SDK) key their exception classes on these numbers, so they never change
 * meaning; add new codes instead.
 */
export const DriverErrorCode = {
  /** A method threw. `data.name` and `data.message` carry the engine error. */
  EngineError: -32000,
  /** `driver.hello` named a protocol version this driver doesn't speak. */
  ProtocolMismatch: -32010,
  /** A `$handle` was unknown, released, or of the wrong kind. */
  HandleNotFound: -32011,
  /** A client callback failed or the client answered with an error. */
  CallbackFailed: -32012,
  /** A request outlived its timeout. */
  Timeout: -32013,
  /** The connection closed with the request still pending. */
  ConnectionClosed: -32014,
  /** A method was called before `driver.hello`. */
  NotInitialized: -32015,
  /** JSON-RPC: the method doesn't exist. */
  MethodNotFound: -32601,
  /** JSON-RPC: the params failed the method's schema. */
  InvalidParams: -32602,
  /** JSON-RPC: the message wasn't valid JSON-RPC. */
  InvalidRequest: -32600,
  /** JSON-RPC: the line wasn't valid JSON. */
  ParseError: -32700,
} as const;

export type DriverErrorCode =
  (typeof DriverErrorCode)[keyof typeof DriverErrorCode];

export class DriverError extends Error {
  constructor(
    readonly code: DriverErrorCode,
    message: string,
    readonly data?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DriverError";
  }
}

/** The JSON-RPC error object for any thrown value. */
export function toRpcError(error: unknown): {
  code: number;
  message: string;
  data?: Record<string, unknown>;
} {
  if (error instanceof DriverError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.data ? { data: error.data } : {}),
    };
  }
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: unknown }).code;
  const fields = scalarFields(err);
  return {
    code: DriverErrorCode.EngineError,
    message: err.message,
    data: {
      name: err.name,
      ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
    },
  };
}

/**
 * An engine error's own scalar fields (`EvalReportingError.statusCode`,
 * `isBillingLimitReached` and the like), so the client can expose them.
 */
function scalarFields(err: Error): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(err)) {
    if (key === "code" || key === "cause") continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      fields[key] = value;
    }
  }
  return fields;
}
