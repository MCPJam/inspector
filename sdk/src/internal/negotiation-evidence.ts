/** Never copy an error class, response text or auth challenge into a log. */
export type NegotiationFailure = {
  cause:
    | "auth_required"
    | "auth_challenge"
    | "auth_rejected"
    | "auth_denied"
    | "cancelled"
    | "timeout"
    | "network"
    | "http"
    | "unknown";
  status?: number;
};

/** A bare 401 cannot tell us whether there was a credential to reject. */
export function negotiationHttpFailure(
  status: number,
  detail?: unknown
): NegotiationFailure {
  if (!Number.isInteger(status) || status < 400 || status > 599)
    return { cause: "unknown" };
  if (status === 401) {
    if (detail === "auth_challenge" || detail === "auth_rejected")
      return { cause: detail, status };
    return { cause: "auth_required", status };
  }
  if (status === 403)
    return {
      cause: detail === "auth_challenge" ? detail : "auth_denied",
      status,
    };
  if (status === 408 || status === 504) return { cause: "timeout", status };
  return { cause: "http", status };
}

/** Recheck cause and status together at the vendor boundary. Never admit either globally. */
export function rebuildNegotiationFailure(
  input: unknown,
  http: boolean
): NegotiationFailure {
  if (input && typeof input === "object") {
    const cause: unknown = Object.getOwnPropertyDescriptor(
      input,
      "cause"
    )?.value;
    const status: unknown = Object.getOwnPropertyDescriptor(
      input,
      "status"
    )?.value;
    if (http && typeof status === "number") {
      const failure = negotiationHttpFailure(status, cause);
      if (cause === failure.cause) return failure;
    }
    if (
      status === undefined &&
      (cause === "timeout" ||
        cause === "cancelled" ||
        cause === "network" ||
        (http && cause === "auth_required"))
    )
      return { cause };
  }
  return { cause: "unknown" };
}
