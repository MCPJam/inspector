/** How the dual-era fixture's Events server refuses a request. */

/** Codes from the spec's Error Handling table, and two of JSON-RPC's own. */
export const FIXTURE_ERROR_CODES = {
  InvalidRequest: -32600,
  InternalError: -32603,
  InvalidParams: -32602,
  NotFound: -32023,
  Forbidden: -32024,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

/** Answer the request with a JSON-RPC error. */
export function failFixtureRequest(
  code: number,
  message: string,
  data?: Record<string, unknown>
): never {
  throw Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
}
